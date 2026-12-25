// 图鉴资源包：不可变快照 + 原子切换。查询只读当前完整快照，下载/解压/校验全部在后台临时目录完成。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { AsyncLocalStorage } from 'node:async_hooks'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { getConfig } from './config.js'
import { logPerf, perfNow } from './perf.js'

const execFileAsync = promisify(execFile)
const gunzipAsync = promisify(zlib.gunzip)
const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// Test installations can redirect only the data store; production uses the plugin data dir.
const DATA_DIR = process.env.ZZZ_GACHA_DATA_DIR ? path.resolve(process.env.ZZZ_GACHA_DATA_DIR) : path.join(PLUGIN_DIR, 'data', 'nanoka')
const STORE_DIR = path.join(DATA_DIR, '.store')
const CURRENT_FILE = path.join(DATA_DIR, '.current')
const LEGACY_FILE = path.join(DATA_DIR, '.version')
const RAW_BASE = 'https://raw.githubusercontent.com/wangdefa1001/zzz-gacha-full/assets'
const CHECK_TTL = 30 * 60 * 1000
const RETRY_BASE = 30 * 1000
const RETRY_MAX = 30 * 60 * 1000
const QUERY_WAIT = 1000
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,80}$/
const SNAPSHOT_DIR_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,160}$/
const PACKAGE_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,120}\.tar\.gz$/
const MIN_PACKAGE_BYTES = 1024
const MAX_PACKAGE_BYTES = 160 * 1024 * 1024
const MAX_UNPACKED_BYTES = 320 * 1024 * 1024

let _syncPromise = null
let _lastAttempt = 0
let _lastSuccess = 0
let _failures = 0
let _nextRetryAt = 0
let _activeRenders = 0
let _checkAfterRender = false
let _lastError = ''
let _retryTimer = null
const _pins = new Map()
const _als = new AsyncLocalStorage()

function warn(msg) {
  try { globalThis.logger?.warn?.(`[zzz-gacha-full] ${msg}`) } catch { /* 本地测试无 logger */ }
}
function info(msg) {
  try { globalThis.logger?.info?.(`[zzz-gacha-full] ${msg}`) } catch { /* 本地测试无 logger */ }
}
function codeError(code, message) {
  const e = new Error(message || code)
  e.code = code
  return e
}
function redact(text) {
  return String(text || '').replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1***@')
}
function safeUnlink(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 2 }) } catch { /* 后台清理失败不影响当前快照 */ } }

/** 兼容旧配置：代理前缀或完整 raw 地址；末尾始终回退 GitHub 直连。 */
export function getAssetBases() {
  const raw = getConfig().guide?.assetProxy
  const proxies = String(raw == null ? '' : raw).split(/[,，\n]/).map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean)
  const bases = []
  for (const p of proxies) {
    const u = /^https?:\/\//i.test(p) ? p : `https://${p}`
    bases.push(u.includes('raw.githubusercontent.com') ? u : `${u}/${RAW_BASE}`)
  }
  bases.push(RAW_BASE)
  return [...new Set(bases)]
}

/** 单次 HTTP 取文本/文件：原实现优先 curl，再回退原生 fetch；网络等待只在后台同步里发生。 */
async function httpGet(url, { file = '', timeout = 90000 } = {}) {
  const curlArgs = ['-fsSL', '--connect-timeout', '8', '--max-time', String(Math.ceil(timeout / 1000)), '-A', 'Mozilla/5.0']
  if (file) curlArgs.push('-o', file)
  curlArgs.push(url)
  let curlErr
  try {
    const { stdout } = await execFileAsync('curl', curlArgs, { encoding: file ? 'buffer' : 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: timeout + 5000 })
    return file ? file : stdout
  } catch (e) {
    curlErr = e
    // curl 可能不存在、TLS 不可用或代理中断；这些情况都交给原生 fetch 再试一次。
    if (file) { try { fs.rmSync(file, { force: true }) } catch { /* ignore */ } }
  }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeout)
  if (typeof timer.unref === 'function') timer.unref()
  try {
    const res = await globalThis.fetch(url, { signal: ac.signal, headers: { 'User-Agent': 'Mozilla/5.0' } })
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
    if (!file) {
      const text = await res.text()
      if (Buffer.byteLength(text) > 4 * 1024 * 1024) throw new Error('version metadata too large')
      return text
    }
    if (!res.body) throw new Error('empty response body')
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file, { flags: 'w' }))
    return file
  } catch (e) {
    if (file) { try { fs.rmSync(file, { force: true }) } catch { /* ignore */ } }
    const ce = curlErr?.code || curlErr?.killed ? 'curl ' + (curlErr.code || 'timeout') : 'curl unavailable'
    throw new Error(`下载失败（${ce}；fetch: ${e.message || e}）`)
  } finally { clearTimeout(timer) }
}

function isSafeRel(rel) {
  return typeof rel === 'string' && rel.length > 0 && rel.length <= 600 && !rel.startsWith('/') && !rel.includes('\\') && !rel.includes(':') && !rel.includes('\0') && !rel.split('/').includes('..')
}

export function validateManifest(manifest, expectedVersion) {
  if (!manifest || manifest.schema !== 1) throw codeError('ASSET_BAD_MANIFEST', '资源清单格式不受支持')
  if (typeof manifest.version !== 'string' || !VERSION_RE.test(manifest.version)) throw codeError('ASSET_BAD_MANIFEST', '资源版本号无效')
  if (expectedVersion && manifest.version !== expectedVersion) throw codeError('ASSET_BAD_MANIFEST', '资源清单与远端版本不一致')
  const lists = ['requiredJson', 'requiredUi', 'presentation']
  for (const key of lists) {
    if (!Array.isArray(manifest[key])) throw codeError('ASSET_BAD_MANIFEST', `资源清单缺少 ${key}`)
    for (const rel of manifest[key]) {
      if (typeof rel !== 'string' || !rel || rel.startsWith('/') || rel.includes('\\') || rel.split('/').includes('..') || rel.includes(':')) throw codeError('ASSET_BAD_MANIFEST', '资源清单包含非法路径')
    }
  }
  if (!manifest.requiredUi.length) throw codeError('ASSET_BAD_MANIFEST', '资源清单缺少必要图片')
  for (const rel of [...manifest.requiredJson, ...manifest.requiredUi, ...manifest.presentation]) {
    if (!isSafeRel(rel)) throw codeError('ASSET_BAD_MANIFEST', '资源清单包含非法路径')
  }
  return manifest
}

/** 检查给定快照根目录，找不到清单或缺任意必要文件则失败。 */
export function inspectSnapshot(root, expectedVersion = '') {
  let manifest
  try { manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')) } catch { return null }
  try { validateManifest(manifest, expectedVersion) } catch { return null }
  // 构建器产出的清单使用快照内真实相对路径（JSON 带版本前缀，UI/展示图带目录前缀）。
  for (const rel of [...manifest.requiredJson, ...manifest.requiredUi, ...manifest.presentation]) {
    if (typeof rel !== 'string' || !isSafeRel(rel)) return null
    try { if (fs.statSync(path.join(root, rel)).size <= 0) return null } catch { return null }
  }
  const required = ['character.json', 'weapon.json', 'equipment.json', 'zh/item.json'].map((x) => manifest.version + '/' + x)
  for (const rel of required) if (!manifest.requiredJson.includes(rel)) return null
  return manifest
}

function legacySnapshot() {
  try {
    const j = JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8'))
    const version = j?.version
    if (!VERSION_RE.test(version || '')) return null
    if (!fs.existsSync(path.join(DATA_DIR, version, 'character.json')) || !fs.statSync(path.join(DATA_DIR, 'ui')).isDirectory()) return null
    return { id: 'legacy:' + version, root: DATA_DIR, version, legacy: true, manifest: null }
  } catch { return null }
}

function readPointer() {
  try {
    const j = JSON.parse(fs.readFileSync(CURRENT_FILE, 'utf8'))
    if (!SNAPSHOT_DIR_RE.test(j?.dir || '') || !VERSION_RE.test(j?.version || '')) return null
    const root = path.join(STORE_DIR, j.dir)
    if (!root.startsWith(STORE_DIR + path.sep)) return null
    return { j, root }
  } catch { return null }
}

/** 当前可用快照：优先不可变 store，其次只读兼容旧 data/nanoka 布局。 */
function legacyRootValid(root, version) {
  for (const rel of ['character.json', 'weapon.json', 'equipment.json', 'zh/item.json']) {
    try { if (fs.statSync(path.join(root, version, rel)).size <= 0) return false } catch { return false }
  }
  try { return fs.statSync(path.join(root, 'ui')).isDirectory() } catch { return false }
}

let _activeCache = { key: '', snap: null }
export function getActiveSnapshot() {
  const ptr = readPointer()
  if (ptr) {
    const key = ptr.j.dir + '|' + ptr.j.version + '|' + (ptr.j.time || '') + '|' + (ptr.j.sha256 || '')
    if (_activeCache.key === key) return _activeCache.snap
    _activeCache = { key: '', snap: null }
    const manifest = inspectSnapshot(ptr.root, ptr.j.version)
    if (manifest) {
      const snap = { id: ptr.j.dir, root: ptr.root, version: manifest.version, legacy: false, manifest, sha256: ptr.j.sha256 || '' }
      _activeCache = { key, snap }
      return snap
    }
    // 迁移期：官方已发布的旧包没有 manifest，但数据/UI 完整。只读挂载它，不原地改写。
    if (legacyRootValid(ptr.root, ptr.j.version)) {
      const snap = { id: ptr.j.dir, root: ptr.root, version: ptr.j.version, legacy: true, manifest: null, sha256: ptr.j.sha256 || '' }
      _activeCache = { key, snap }
      return snap
    }
  }
  // 新 store 指针失效时不能悄悄切回更旧的 legacy 缓存。
  if (ptr) return null
  return legacySnapshot()
}

export function isAssetsReady() { return !!getActiveSnapshot() }

export function getCurrentVersion() { return getActiveSnapshot()?.version || '' }

/** 供测试/诊断读取运行状态，不包含代理地址或下载内容。 */
export function getAssetStatus() {
  const snap = getActiveSnapshot()
  return { ready: !!snap, version: snap?.version || '', legacy: !!snap?.legacy, preparing: !!_syncPromise, retryAt: _nextRetryAt, failures: _failures, lastError: _lastError, activeRenders: _activeRenders }
}

function activeSnap() { return _als.getStore() || getActiveSnapshot() }

/** 取当前快照里的本地文件；固定快照内读取时不会混入刚切换的新版本。 */
export function readAsset(rel) {
  const snap = activeSnap()
  if (!snap) return null
  const root = path.resolve(snap.root)
  const target = path.resolve(root, rel)
  if (!target.startsWith(root + path.sep)) return null
  try { return fs.readFileSync(target) } catch { return null }
}

export function listAsset(rel) {
  const snap = activeSnap()
  if (!snap) return []
  const root = path.resolve(snap.root)
  const dir = path.resolve(root, rel)
  if (!dir.startsWith(root + path.sep)) return []
  try { return fs.readdirSync(dir) } catch { return [] }
}

export function readAssetText(rel) {
  const buf = readAsset(rel)
  return buf ? buf.toString('utf8') : null
}

export function getUiFile(name) {
  const base = String(name || '').split('/').pop().split('?')[0].replace(/\.(png|webp)$/i, '')
  if (!base || /[\\/:]|\.\./.test(base)) return ''
  const snap = activeSnap()
  if (!snap) return ''
  const root = path.resolve(snap.root)
  const candidates = ['ui/' + base + '__f1.webp', 'ui/' + base + '.webp']
  for (const rel of candidates) {
    if (snap.manifest && !snap.manifest.requiredUi.includes(rel)) continue
    const target = path.resolve(root, rel)
    if (!target.startsWith(root + path.sep)) continue
    try { if (fs.statSync(target).size > 0) return target } catch { /* try next */ }
  }
  return ''
}

/** presentation 清单保存相对快照根的路径，例如 presentation/character/IconRole1191.webp。 */
export function getPresentationFile(name, kind) {
  const snap = activeSnap()
  if (!snap?.manifest || !SNAPSHOT_DIR_RE.test(String(name || ''))) return ''
  if (!['character', 'weapon', 'element'].includes(kind)) return ''
  for (const ext of ['webp', 'png']) {
    const rel = 'presentation/' + kind + '/' + name + '.' + ext
    if (snap.manifest.presentation.includes(rel)) return path.join(snap.root, rel)
  }
  return ''
}

function pin(snap) {
  _pins.set(snap.id, (_pins.get(snap.id) || 0) + 1)
  return snap
}
function unpin(snap) {
  const n = (_pins.get(snap.id) || 0) - 1
  if (n > 0) _pins.set(snap.id, n)
  else { _pins.delete(snap.id); collectOldSnapshots() }
}

/** 一次构建从解析角色到读完图标都固定同一快照。 */
export async function withPinnedSnapshot(fn) {
  const current = getActiveSnapshot()
  if (!current) return fn(null)
  const snap = pin(current)
  try { return await _als.run(snap, () => fn(snap)) } finally { unpin(snap) }
}

export function currentPinnedSnapshot() { return _als.getStore() || null }
/** 固定快照优先；没有活动 pin 时回退到当前有效快照。 */
export function currentSnapshot() { return activeSnap() }

function collectOldSnapshots() {
  let dirs = []
  try { dirs = fs.readdirSync(STORE_DIR, { withFileTypes: true }).filter((e) => e.isDirectory() && SNAPSHOT_DIR_RE.test(e.name)).map((e) => e.name) } catch { return }
  const ptr = readPointer()
  const old = dirs.filter((d) => d !== ptr?.j.dir).sort()
  const unpinned = old.filter((d) => !_pins.has(d))
  // 保留两份最近的旧快照，给已经开始的异步文件读取留余地；固定中的快照绝不删除。
  for (const d of unpinned.slice(0, Math.max(0, unpinned.length - 2))) safeUnlink(path.join(STORE_DIR, d))
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(file)
    stream.on('error', reject)
    stream.on('data', (d) => hash.update(d))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function tarCString(buf, start, length) {
  const part = buf.subarray(start, start + length)
  const nul = part.indexOf(0)
  return part.subarray(0, nul < 0 ? part.length : nul).toString('utf8')
}

function parseTarOctal(buf, start, length) {
  const raw = tarCString(buf, start, length).replace(/\0/g, '').trim()
  if (!/^[0-7]+$/.test(raw)) throw codeError('ASSET_BAD_PACKAGE', '资源包包含无效条目')
  const n = parseInt(raw, 8)
  if (!Number.isSafeInteger(n) || n < 0) throw codeError('ASSET_BAD_PACKAGE', '资源包包含无效条目')
  return n
}

function safeTarName(raw) {
  if (!raw || raw.includes('\\') || raw.includes('\0') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return false
  const clean = raw.replace(/^\.\//, '')
  if (!clean) return false
  return !clean.split('/').includes('..')
}

function paxPath(data) {
  const text = data.toString('utf8')
  let off = 0
  let result = null
  while (off < text.length) {
    const sp = text.indexOf(' ', off)
    if (sp < 0) throw codeError('ASSET_BAD_PACKAGE', '资源包扩展头无效')
    const len = Number(text.slice(off, sp))
    if (!Number.isInteger(len) || len <= 0 || off + len > text.length) throw codeError('ASSET_BAD_PACKAGE', '资源包扩展头无效')
    const rec = text.slice(sp + 1, off + len - 1)
    const eq = rec.indexOf('=')
    if (eq < 1) throw codeError('ASSET_BAD_PACKAGE', '资源包扩展头无效')
    if (rec.slice(0, eq) === 'path') result = rec.slice(eq + 1)
    off += len
  }
  return result
}

/** 解压前逐条检查 tar：只允许普通文件和目录；拒绝链接、设备、重复条目和路径穿越。 */
export function inspectTarGzFile(file) {
  let buf
  try { buf = zlib.gunzipSync(fs.readFileSync(file), { maxOutputLength: MAX_UNPACKED_BYTES }) }
  catch { throw codeError('ASSET_BAD_PACKAGE', '资源包不是有效的 tar.gz') }
  let off = 0
  let count = 0
  let nextName = null
  const seen = new Set()
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512)
    if (header.every((b) => b === 0)) break
    const info = tarCString(header, 257, 6)
    if (info && !info.startsWith('ustar')) throw codeError('ASSET_BAD_PACKAGE', '资源包格式不受支持')
    const type = header[156] === 0 ? '0' : String.fromCharCode(header[156])
    const size = parseTarOctal(header, 124, 12)
    const dataStart = off + 512
    const dataEnd = dataStart + size
    if (dataEnd > buf.length) throw codeError('ASSET_BAD_PACKAGE', '资源包条目被截断')
    const data = buf.subarray(dataStart, dataEnd)
    if (type === 'L') {
      if (size > 1024 * 1024) throw codeError('ASSET_BAD_PACKAGE', '资源包扩展头不受支持')
      nextName = tarCString(data, 0, data.length)
    } else if (type === 'x' || type === 'X') {
      if (size > 1024 * 1024) throw codeError('ASSET_BAD_PACKAGE', '资源包扩展头不受支持')
      nextName = paxPath(data) || nextName
    } else if (type === 'g') {
      throw codeError('ASSET_BAD_PACKAGE', '资源包包含不支持的全局扩展头')
    } else {
      if (type !== '0' && type !== '5') throw codeError('ASSET_BAD_PACKAGE', '资源包包含链接或特殊文件')
      let name = tarCString(header, 0, 100)
      const prefix = info ? tarCString(header, 345, 155) : ''
      if (prefix) name = prefix + '/' + name
      if (nextName !== null) name = nextName
      nextName = null
      if (!safeTarName(name)) throw codeError('ASSET_BAD_PACKAGE', '资源包路径越界')
      if (seen.has(name)) throw codeError('ASSET_BAD_PACKAGE', '资源包包含重复条目')
      seen.add(name)
      count++
    }
    off = dataStart + Math.ceil(size / 512) * 512
  }
  if (!count) throw codeError('ASSET_BAD_PACKAGE', '资源包为空')
  return count
}

/** 解压到全新 staging，只写普通文件。先全量校验，随后才创建任何文件。 */
export async function extractPackage(tarFile, dest) {
  let buf
  try { buf = await gunzipAsync(await fs.promises.readFile(tarFile), { maxOutputLength: MAX_UNPACKED_BYTES }) }
  catch { throw codeError('ASSET_BAD_PACKAGE', '资源包不是有效的 tar.gz') }
  fs.mkdirSync(dest, { recursive: true })
  const root = path.resolve(dest)
  let off = 0
  let nextName = null
  let written = 0
  const seen = new Set()
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512)
    if (header.every((b) => b === 0)) break
    const info = tarCString(header, 257, 6)
    if (info && !info.startsWith('ustar')) throw codeError('ASSET_BAD_PACKAGE', '资源包格式不受支持')
    const type = header[156] === 0 ? '0' : String.fromCharCode(header[156])
    const size = parseTarOctal(header, 124, 12)
    const start = off + 512
    const end = start + size
    const data = buf.subarray(start, end)
    off = start + Math.ceil(size / 512) * 512
    if (type === 'L') { nextName = tarCString(data, 0, data.length); continue }
    if (type === 'x' || type === 'X') { nextName = paxPath(data) || nextName; continue }
    if (type === 'g') throw codeError('ASSET_BAD_PACKAGE', '资源包包含不支持的全局扩展头')
    if (type !== '0' && type !== '5') throw codeError('ASSET_BAD_PACKAGE', '资源包包含链接或特殊文件')
    let name = tarCString(header, 0, 100)
    const prefix = info ? tarCString(header, 345, 155) : ''
    if (prefix) name = prefix + '/' + name
    if (nextName !== null) { name = nextName; nextName = null }
    if (!safeTarName(name)) throw codeError('ASSET_BAD_PACKAGE', '资源包路径越界')
    name = name.replace(/^\.\//, '').replace(/\/+$/, '')
    if (!name) continue
    if (seen.has(name)) throw codeError('ASSET_BAD_PACKAGE', '资源包包含重复条目')
    seen.add(name)
    const target = path.resolve(root, name)
    if (!target.startsWith(root + path.sep)) throw codeError('ASSET_BAD_PACKAGE', '资源包路径越界')
    if (type === '5') {
      if (size !== 0) throw codeError('ASSET_BAD_PACKAGE', '资源包目录条目异常')
      fs.mkdirSync(target, { recursive: true })
    } else {
      written += size
      if (written > MAX_UNPACKED_BYTES) throw codeError('ASSET_BAD_PACKAGE', '资源包解压后过大')
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, data, { flag: 'wx', mode: 0o644 })
    }
  }
  if (!seen.size) throw codeError('ASSET_BAD_PACKAGE', '资源包为空')
}

/** 下载后先验大小/哈希，再解包到隔离目录、验清单；任一步失败都不会切指针。 */
export async function validateDownloadedPackage({ staging, tarFile, meta }) {
  const stat = fs.statSync(tarFile)
  if (stat.size < MIN_PACKAGE_BYTES || stat.size > MAX_PACKAGE_BYTES) throw codeError('ASSET_BAD_SIZE', '资源包大小异常')
  if (Number(meta.size) > 0 && stat.size !== Number(meta.size)) throw codeError('ASSET_BAD_SIZE', '资源包大小与声明不一致')
  const actual = await sha256File(tarFile)
  if (meta.sha256) {
    if (!/^[0-9a-f]{64}$/i.test(String(meta.sha256)) || String(meta.sha256).toLowerCase() !== actual) throw codeError('ASSET_BAD_HASH', '资源包 SHA-256 校验失败')
  }
  const payload = path.join(staging, 'payload')
  await extractPackage(tarFile, payload)
  const manifest = inspectSnapshot(payload, meta.version)
  if (!manifest && !legacyRootValid(payload, meta.version)) throw codeError('ASSET_BAD_MANIFEST', '资源包内容不完整或校验失败')
  return { payload, manifest, sha256: actual, bytes: stat.size }
}

function clearRetry() {
  if (_retryTimer) clearTimeout(_retryTimer)
  _retryTimer = null
}

function scheduleRetry() {
  if (_retryTimer || getConfig().guide?.autoUpdateAssets === false) return
  const delay = Math.max(1000, _nextRetryAt - Date.now())
  _retryTimer = setTimeout(() => {
    _retryTimer = null
    if (getConfig().guide?.autoUpdateAssets !== false) void startBackground(false)
  }, delay)
  if (typeof _retryTimer.unref === 'function') _retryTimer.unref()
}

function writePointer(pointer) {
  const tmp = CURRENT_FILE + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(pointer, null, 2), 'utf8')
  try { fs.renameSync(tmp, CURRENT_FILE) } catch (e) { safeUnlink(tmp); throw e }
}

async function remoteMeta(bases, transport) {
  let lastErr
  for (const base of bases) {
    try {
      const text = await transport(base + '/version.json', { timeout: 10000 })
      const j = JSON.parse(text)
      if (!j?.version || !j?.file) throw codeError('ASSET_BAD_META', '资源版本信息无效')
      if (!VERSION_RE.test(j.version)) throw codeError('ASSET_BAD_META', '资源版本号无效')
      if (typeof j.file !== 'string' || path.basename(j.file) !== j.file || !PACKAGE_RE.test(j.file)) throw codeError('ASSET_BAD_META', '资源包文件名无效')
      return { ...j, base }
    } catch (e) { lastErr = e }
  }
  throw lastErr || codeError('ASSET_META_FAILED', '无法获取资源版本')
}

async function downloadAndCommit(meta, bases, transport) {
  const nonce = process.pid + '-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex')
  const staging = path.join(DATA_DIR, '.stage-' + nonce)
  const tarFile = path.join(staging, 'package.tar.gz')
  fs.mkdirSync(staging, { recursive: true })
  const ordered = [...new Set([meta.base, ...bases].filter(Boolean))]
  let lastErr
  try {
    for (const base of ordered) {
      try {
        await transport(base + '/' + meta.file, { file: tarFile, timeout: 90000 })
        const result = await validateDownloadedPackage({ staging, tarFile, meta })
        const dirName = (meta.version + '-' + result.sha256.slice(0, 12)).replace(/[^A-Za-z0-9._+-]/g, '_')
        const finalDir = path.join(STORE_DIR, dirName)
        fs.mkdirSync(STORE_DIR, { recursive: true })
        const reusable = inspectSnapshot(finalDir, meta.version) || legacyRootValid(finalDir, meta.version)
        if (!reusable) {
          const replacing = path.join(STORE_DIR, '.retire-' + nonce)
          if (fs.existsSync(finalDir)) fs.renameSync(finalDir, replacing)
          fs.renameSync(result.payload, finalDir)
          safeUnlink(replacing)
        }
        // 所有校验都成功后，最后一步才原子替换指针；旧版本始终可读。
        _activeCache = { key: '', snap: null }
        writePointer({ dir: dirName, version: meta.version, sha256: result.sha256, verified: !!meta.sha256, time: Date.now(), bytes: result.bytes })
        collectOldSnapshots()
        return { version: meta.version, bytes: result.bytes }
      } catch (e) {
        lastErr = e
        safeUnlink(tarFile)
        if (/^ASSET_(BAD_MANIFEST|BAD_PACKAGE|EXTRACT_FAILED)$/.test(e.code || '')) break
        // 哈希/大小不符可能只是某条线路返回了截断文件；继续尝试其余线路。
      }
    }
    throw lastErr || codeError('ASSET_DOWNLOAD_FAILED', '资源包下载失败')
  } finally { safeUnlink(staging) }
}

async function runSync(force, transport) {
  const started = perfNow()
  const bases = getAssetBases()
  const local = getActiveSnapshot()
  _lastAttempt = Date.now()
  try {
    clearRetry()
    const meta = await remoteMeta(bases, transport)
    if (!force && local && local.version === meta.version && (local.manifest || !meta.sha256 || local.sha256 === String(meta.sha256).toLowerCase())) {
      _failures = 0; _nextRetryAt = 0; _lastError = ''; _lastSuccess = Date.now()
      logPerf('asset_sync', { outcome: 'current', version: local.version, ms: perfNow() - started })
      return { updated: false, version: local.version }
    }
    const result = await downloadAndCommit(meta, bases, transport)
    _failures = 0; _nextRetryAt = 0; _lastError = ''; _lastSuccess = Date.now()
    logPerf('asset_sync', { outcome: 'updated', version: result.version, bytes: result.bytes, ms: perfNow() - started })
    info('图鉴资源已就绪：' + result.version)
    return { updated: true, version: result.version }
  } catch (e) {
    _failures++
    _nextRetryAt = Date.now() + Math.min(RETRY_BASE * 2 ** (_failures - 1), RETRY_MAX)
    _lastError = e.code || 'ASSET_SYNC_FAILED'
    scheduleRetry()
    logPerf('asset_sync', { outcome: 'error', errorCode: _lastError, failures: _failures, ms: perfNow() - started })
    warn(('图鉴资源同步失败（保留当前快照）：' + _lastError + ' ' + redact(e.message || '')).trim())
    throw e
  }
}

/** 同步资源；同一时刻只有一个同步任务。force=true 供手动更新，绕过 TTL/退避。 */
export async function syncAssets({ force = false, transport = httpGet } = {}) {
  if (_syncPromise) return _syncPromise
  const snap = getActiveSnapshot()
  if (!force) {
    if (Date.now() < _nextRetryAt) return { updated: false, skipped: 'backoff', version: snap?.version || '' }
    // 失败退避期结束后必须允许重试；成功后的常规检查才受 30 分钟 TTL 限制。
    if (_lastAttempt && !_lastError && Date.now() - _lastAttempt < CHECK_TTL && snap) return { updated: false, version: snap.version }
  }
  let task
  task = (async () => runSync(force, transport))()
  _syncPromise = task
  try { return await task } finally { if (_syncPromise === task) _syncPromise = null }
}

function startBackground(force, transport) {
  if (_syncPromise) return _syncPromise
  const task = syncAssets({ force, transport }).catch(() => null)
  task.finally(() => { if (_syncPromise === task) _syncPromise = null })
  return task
}

/** 读查询路径：就绪立即返回；首次缺资源只启动后台准备，最多等 waitMs。 */
export async function ensureAssets({ waitMs = QUERY_WAIT, transport = httpGet, force = false } = {}) {
  if (isAssetsReady()) { autoCheckAssets(); return true }
  if (!_syncPromise && (force || Date.now() >= _nextRetryAt)) startBackground(force, transport)
  if (_syncPromise) await Promise.race([_syncPromise.catch(() => null), new Promise((resolve) => { const t = setTimeout(resolve, waitMs); t.unref?.() })])
  return isAssetsReady()
}

/** TTL 到期后在后台探测；渲染进行中不切换，结束后若曾错过再探测一次。 */
export function autoCheckAssets({ fresh = false, transport = httpGet } = {}) {
  if (process.env.NO_NANOKA_AUTO_SYNC || getConfig().guide?.autoUpdateAssets === false) return
  if (_syncPromise) return
  if (!fresh && _lastAttempt && Date.now() - _lastAttempt < CHECK_TTL) return
  if (Date.now() < _nextRetryAt) return
  if (_activeRenders > 0) { _checkAfterRender = true; return }
  void startBackground(false, transport)
}

export function beginGuideRender() { _activeRenders++ }
export function endGuideRender() {
  if (_activeRenders > 0) _activeRenders--
  if (_activeRenders === 0 && _checkAfterRender) { _checkAfterRender = false; autoCheckAssets({ fresh: true }) }
}

/** 诊断/测试只读同步状态，不包含代理地址或下载内容。 */
export function _getSyncState() { return { timestamp: _lastAttempt, next: _nextRetryAt, failures: _failures, error: _lastError } }

export { DATA_DIR, STORE_DIR }

// 启动后后台检查更新；查询不等待它。失败由 runSync 自己退避并保留旧快照。
if (!process.env.NO_NANOKA_AUTO_SYNC) {
  const timer = setTimeout(() => autoCheckAssets(), 2000)
  if (typeof timer.unref === 'function') timer.unref()
}