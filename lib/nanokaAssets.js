// 图鉴资源：普通目录 manifest，文件级增量同步到不可变快照。查询只读当前完整快照。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { AsyncLocalStorage } from 'node:async_hooks'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { getConfig } from './config.js'
import { logPerf, perfNow } from './perf.js'

const execFileAsync = promisify(execFile)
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
const REVISION_RE = /^[0-9a-f]{64}$/
const SNAPSHOT_DIR_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,160}$/
const LEGACY_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,80}$/
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024
const MAX_FILE_BYTES = 64 * 1024 * 1024
const MAX_TOTAL_BYTES = 320 * 1024 * 1024
const FILE_CONCURRENCY = 6

let _syncPromise = null
let _curlUnavailable = false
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

function warn(msg) { try { globalThis.logger?.warn?.('[zzz-gacha-full] ' + msg) } catch { /* local */ } }
function info(msg) { try { globalThis.logger?.info?.('[zzz-gacha-full] ' + msg) } catch { /* local */ } }
function codeError(code, message) { const e = new Error(message || code); e.code = code; return e }
function redact(text) { return String(text || '').replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1***@') }
function safeUnlink(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 2 }) } catch { /* 后台清理失败不影响当前快照 */ } }

/** 兼容旧配置：代理前缀或完整 raw 地址；末尾始终回退 GitHub 直连。 */
export function getAssetBases() {
  const raw = getConfig().guide?.assetProxy
  const proxies = String(raw == null ? '' : raw).split(/[,，\n]/).map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean)
  const bases = []
  for (const p of proxies) {
    const u = /^https?:\/\//i.test(p) ? p : 'https://' + p
    bases.push(u.includes('raw.githubusercontent.com') ? u : u + '/' + RAW_BASE)
  }
  bases.push(RAW_BASE)
  return [...new Set(bases)]
}

/** 单次 HTTP 取文本/文件；网络等待只在后台同步里发生。 */
async function httpGet(url, { file = '', timeout = 30000 } = {}) {
  const curlArgs = ['-fsSL', '--connect-timeout', '8', '--max-time', String(Math.ceil(timeout / 1000)), '-A', 'Mozilla/5.0']
  if (file) curlArgs.push('-o', file)
  curlArgs.push(url)
  let curlErr
  if (!_curlUnavailable) {
    try {
      const { stdout } = await execFileAsync('curl', curlArgs, { encoding: file ? 'buffer' : 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: timeout + 5000 })
      return file ? file : stdout
    } catch (e) {
      curlErr = e
      if (e && e.code === 'ENOENT') _curlUnavailable = true // 没有 curl 的环境：记住后直接走原生 fetch，不再每次白等
      if (file) { try { fs.rmSync(file, { force: true }) } catch { /* ignore */ } }
    }
  }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeout)
  if (typeof timer.unref === 'function') timer.unref()
  try {
    const res = await globalThis.fetch(url, { signal: ac.signal, headers: { 'User-Agent': 'Mozilla/5.0' } })
    if (!res.ok) throw new Error(res.status + ' ' + res.statusText)
    if (!file) {
      const text = await res.text()
      if (Buffer.byteLength(text) > MAX_MANIFEST_BYTES) throw new Error('manifest too large')
      return text
    }
    if (!res.body) throw new Error('empty response body')
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file, { flags: 'w' }))
    return file
  } catch (e) {
    if (file) { try { fs.rmSync(file, { force: true }) } catch { /* ignore */ } }
    const ce = curlErr?.code || curlErr?.killed ? 'curl ' + (curlErr.code || 'timeout') : 'curl unavailable'
    throw new Error('下载失败（' + ce + '；fetch: ' + (e.message || e) + '）')
  } finally { clearTimeout(timer) }
}

function isPlainObject(x) { return !!x && typeof x === 'object' && !Array.isArray(x) }
function isSafeRel(rel) {
  return typeof rel === 'string' && rel.length > 0 && rel.length <= 600 && !rel.startsWith('/') && !rel.includes('\\') && !rel.includes(':') && !rel.includes('\0') && !rel.split('/').includes('..')
}

/** revision = sha256(排序后的 "path\\0size\\0sha256" 行，换行连接)。构建器必须使用同一算法。 */
export function computeAssetRevision(files) {
  const text = Object.keys(files).sort().map((p) => p + '\0' + files[p].size + '\0' + files[p].sha256).join('\n')
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

export function validateManifest(manifest, expectedRevision = '') {
  if (!isPlainObject(manifest) || manifest.schema !== 2) throw codeError('ASSET_BAD_MANIFEST', '资源清单格式不受支持')
  if (typeof manifest.revision !== 'string' || !REVISION_RE.test(manifest.revision)) throw codeError('ASSET_BAD_MANIFEST', '资源摘要无效')
  if (!isPlainObject(manifest.files)) throw codeError('ASSET_BAD_MANIFEST', '资源清单缺少 files')
  const names = Object.keys(manifest.files)
  if (!names.length) throw codeError('ASSET_BAD_MANIFEST', '资源清单为空')
  let total = 0
  for (const rel of names) {
    if (!isSafeRel(rel) || rel === 'manifest.json') throw codeError('ASSET_BAD_MANIFEST', '资源清单包含非法路径')
    const e = manifest.files[rel]
    if (!isPlainObject(e) || !Number.isSafeInteger(e.size) || e.size <= 0 || e.size > MAX_FILE_BYTES) throw codeError('ASSET_BAD_MANIFEST', '资源大小无效: ' + rel)
    if (typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256)) throw codeError('ASSET_BAD_MANIFEST', '资源哈希无效: ' + rel)
    total += e.size
  }
  if (total > MAX_TOTAL_BYTES) throw codeError('ASSET_BAD_MANIFEST', '资源清单总大小过大')
  for (const key of ['requiredJson', 'requiredUi', 'presentation']) {
    if (!Array.isArray(manifest[key])) throw codeError('ASSET_BAD_MANIFEST', '资源清单缺少 ' + key)
    for (const rel of manifest[key]) {
      if (typeof rel !== 'string' || !isSafeRel(rel) || !manifest.files[rel]) throw codeError('ASSET_BAD_MANIFEST', '资源清单包含无效条目')
    }
  }
  if (!manifest.requiredUi.length) throw codeError('ASSET_BAD_MANIFEST', '资源清单缺少必要图片')
  for (const rel of ['character.json', 'weapon.json', 'equipment.json', 'zh/item.json']) {
    if (!manifest.requiredJson.includes(rel)) throw codeError('ASSET_BAD_MANIFEST', '资源清单缺少 ' + rel)
  }
  const actual = computeAssetRevision(manifest.files)
  if (actual !== manifest.revision) throw codeError('ASSET_BAD_MANIFEST', '资源摘要不匹配')
  if (expectedRevision && manifest.revision !== expectedRevision) throw codeError('ASSET_BAD_MANIFEST', '资源清单与期望摘要不一致')
  return manifest
}

/** 检查给定快照根目录：manifest 存在且每个列出的文件非空、size 精确一致。 */
export function inspectSnapshot(root, expectedRevision = '') {
  let manifest
  try { manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')) } catch { return null }
  try { validateManifest(manifest, expectedRevision) } catch { return null }
  for (const rel of Object.keys(manifest.files)) {
    try { const st = fs.statSync(path.join(root, rel)); if (!st.isFile() || st.size !== manifest.files[rel].size || st.size <= 0) return null } catch { return null }
  }
  return manifest
}

function legacySnapshot() {
  try {
    const j = JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8'))
    const version = j?.version
    if (!LEGACY_VERSION_RE.test(version || '')) return null
    if (!fs.existsSync(path.join(DATA_DIR, version, 'character.json')) || !fs.statSync(path.join(DATA_DIR, 'ui')).isDirectory()) return null
    return { id: 'legacy:' + version, root: DATA_DIR, version, legacy: true, manifest: null, layout: 'v1' }
  } catch { return null }
}

function readPointer() {
  try {
    const j = JSON.parse(fs.readFileSync(CURRENT_FILE, 'utf8'))
    if (typeof j.revision === 'string' && REVISION_RE.test(j.revision)) {
      const root = path.join(STORE_DIR, j.revision)
      if (root.startsWith(STORE_DIR + path.sep)) return { kind: 'v2', id: j.revision, revision: j.revision, root, j }
    }
    // v1 (旧版 tar 快照) 指针：只读兼容，不重新写入。新目录快照用 revision 作为 id。
    if (SNAPSHOT_DIR_RE.test(j.dir || '') && LEGACY_VERSION_RE.test(j.version || '')) {
      const root = path.join(STORE_DIR, j.dir)
      if (root.startsWith(STORE_DIR + path.sep)) return { kind: 'v1', id: j.dir, root, j }
    }
  } catch { /* no pointer */ }
  return null
}

function legacyRootValid(root, version) {
  for (const rel of ['character.json', 'weapon.json', 'equipment.json', 'zh/item.json']) {
    try { if (fs.statSync(path.join(root, version, rel)).size <= 0) return false } catch { return false }
  }
  try { return fs.statSync(path.join(root, 'ui')).isDirectory() } catch { return false }
}

function oldManifest(root) {
  try { const m = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')); return m?.schema === 1 ? m : null } catch { return null }
}

let _activeCache = { key: '', snap: null }
export function getActiveSnapshot() {
  const ptr = readPointer()
  if (ptr) {
    const key = ptr.kind + '|' + ptr.id + '|' + (ptr.j.time || '')
    if (_activeCache.key === key) return _activeCache.snap
    _activeCache = { key: '', snap: null }
    if (ptr.kind === 'v2') {
      const manifest = inspectSnapshot(ptr.root, ptr.revision)
      if (manifest) {
        const snap = { id: ptr.revision, root: ptr.root, revision: ptr.revision, legacy: false, manifest, layout: 'v2' }
        _activeCache = { key, snap }
        return snap
      }
      return null
    }
    const manifest = oldManifest(ptr.root)
    if (manifest) {
      const snap = { id: ptr.j.dir, root: ptr.root, version: ptr.j.version, legacy: false, manifest, layout: 'v1', sha256: ptr.j.sha256 || '' }
      _activeCache = { key, snap }
      return snap
    }
    if (legacyRootValid(ptr.root, ptr.j.version)) {
      const snap = { id: ptr.j.dir, root: ptr.root, version: ptr.j.version, legacy: true, manifest: null, layout: 'v1', sha256: ptr.j.sha256 || '' }
      _activeCache = { key, snap }
      return snap
    }
    return null
  }
  return legacySnapshot()
}

export function isAssetsReady() { return !!getActiveSnapshot() }
export function getCurrentRevision() { const s = getActiveSnapshot(); return s?.revision || s?.version || '' }
export function getCurrentVersion() { return getCurrentRevision() }
export function getAssetStatus() {
  const snap = getActiveSnapshot()
  return { ready: !!snap, revision: snap?.revision || '', legacy: !!snap?.legacy, preparing: !!_syncPromise, retryAt: _nextRetryAt, failures: _failures, lastError: _lastError, activeRenders: _activeRenders }
}

function activeSnap() { return _als.getStore() || getActiveSnapshot() }
export function readAsset(rel) {
  const snap = activeSnap()
  if (!snap) return null
  const root = path.resolve(snap.root), target = path.resolve(root, rel)
  if (!target.startsWith(root + path.sep)) return null
  try { return fs.readFileSync(target) } catch { return null }
}
export function listAsset(rel) {
  const snap = activeSnap()
  if (!snap) return []
  const root = path.resolve(snap.root), dir = path.resolve(root, rel)
  if (!dir.startsWith(root + path.sep)) return []
  try { return fs.readdirSync(dir) } catch { return [] }
}
export function readAssetText(rel) { const b = readAsset(rel); return b ? b.toString('utf8') : null }

export function getUiFile(name) {
  const base = String(name || '').split('/').pop().split('?')[0].replace(/\.(png|webp)$/i, '')
  if (!base || /[\\/:]|\.\./.test(base)) return ''
  const snap = activeSnap()
  if (!snap) return ''
  const root = path.resolve(snap.root)
  for (const rel of ['ui/' + base + '__f1.webp', 'ui/' + base + '.webp']) {
    if (snap.manifest && !snap.manifest.requiredUi.includes(rel)) continue
    const target = path.resolve(root, rel)
    if (!target.startsWith(root + path.sep)) continue
    try { if (fs.statSync(target).size > 0) return target } catch { /* try next */ }
  }
  return ''
}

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

function pin(snap) { _pins.set(snap.id, (_pins.get(snap.id) || 0) + 1); return snap }
function unpin(snap) { const n = (_pins.get(snap.id) || 0) - 1; if (n > 0) _pins.set(snap.id, n); else { _pins.delete(snap.id); collectOldSnapshots() } }
export async function withPinnedSnapshot(fn) {
  const current = getActiveSnapshot()
  if (!current) return fn(null)
  const snap = pin(current)
  try { return await _als.run(snap, () => fn(snap)) } finally { unpin(snap) }
}
export function currentPinnedSnapshot() { return _als.getStore() || null }
export function currentSnapshot() { return activeSnap() }

function collectOldSnapshots() {
  let dirs = []
  try { dirs = fs.readdirSync(STORE_DIR, { withFileTypes: true }).filter((e) => e.isDirectory() && SNAPSHOT_DIR_RE.test(e.name)).map((e) => e.name) } catch { return }
  const ptr = readPointer(); const cur = ptr?.id
  const old = dirs.filter((d) => d !== cur).sort()
  const unpinned = old.filter((d) => !_pins.has(d))
  for (const d of unpinned.slice(0, Math.max(0, unpinned.length - 2))) safeUnlink(path.join(STORE_DIR, d))
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256'), stream = fs.createReadStream(file)
    stream.on('error', reject); stream.on('data', (d) => hash.update(d)); stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function clearRetry() { if (_retryTimer) clearTimeout(_retryTimer); _retryTimer = null }
function scheduleRetry() {
  if (_retryTimer || getConfig().guide?.autoUpdateAssets === false || getConfig().guide?.enable === false) return
  const delay = Math.max(1000, _nextRetryAt - Date.now())
  _retryTimer = setTimeout(() => { _retryTimer = null; if (getConfig().guide?.autoUpdateAssets !== false && getConfig().guide?.enable !== false) void startBackground(false) }, delay)
  if (typeof _retryTimer.unref === 'function') _retryTimer.unref()
}
function writePointer(pointer) {
  const tmp = CURRENT_FILE + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(pointer, null, 2), 'utf8')
  try { fs.renameSync(tmp, CURRENT_FILE) } catch (e) { safeUnlink(tmp); throw e }
}

function fileUrl(base, rel, revision) {
  return base + '/' + rel.split('/').map(encodeURIComponent).join('/') + '?v=' + revision
}

async function remoteManifest(bases, transport) {
  let lastErr
  for (const base of bases) {
    try {
      const text = await transport(base + '/manifest.json?t=' + Date.now(), { timeout: 10000 })
      if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_MANIFEST_BYTES) throw codeError('ASSET_BAD_MANIFEST', '资源清单过大或为空')
      let j
      try { j = JSON.parse(text) } catch { throw codeError('ASSET_BAD_MANIFEST', '资源清单 JSON 无效') }
      validateManifest(j)
      return { manifest: j, base }
    } catch (e) { lastErr = e }
  }
  throw lastErr || codeError('ASSET_META_FAILED', '无法获取资源清单')
}

function priorCandidates(snap, rel) {
  if (!snap) return []
  const arr = [path.join(snap.root, rel)]
  if (snap.layout !== 'v2' && snap.version) arr.push(path.join(snap.root, snap.version, rel))
  return arr
}

async function reuseFile(snap, rel, entry, target) {
  if (!snap) return false
  for (const src of priorCandidates(snap, rel)) {
    try {
      const st = fs.statSync(src)
      if (!st.isFile() || st.size !== entry.size) continue
      if (await sha256File(src) !== entry.sha256) continue
      fs.mkdirSync(path.dirname(target), { recursive: true })
      try { fs.linkSync(src, target) } catch { fs.copyFileSync(src, target) }
      return true
    } catch { /* try another candidate */ }
  }
  return false
}

async function pool(items, limit, worker) {
  let next = 0, firstErr = null
  const n = Math.min(limit, items.length)
  const runners = Array.from({ length: n }, async () => {
    while (true) {
      if (firstErr) return
      const i = next++
      if (i >= items.length) return
      try { await worker(items[i]) } catch (e) { if (!firstErr) firstErr = e; return }
    }
  })
  await Promise.all(runners)
  if (firstErr) throw firstErr
}

async function downloadFile(meta, rel, entry, bases, staging, target, transport) {
  const tries = [...new Set([meta.base, ...bases].filter(Boolean))]
  const tmp = path.join(staging, 'part-' + crypto.randomBytes(5).toString('hex'))
  let lastErr
  for (const base of tries) {
    try {
      await transport(fileUrl(base, rel, meta.manifest.revision), { file: tmp, timeout: 30000 })
      let st; try { st = fs.statSync(tmp) } catch { throw codeError('ASSET_BAD_SIZE', '文件未写入: ' + rel) }
      if (st.size !== entry.size) throw codeError('ASSET_BAD_SIZE', '文件大小不符: ' + rel)
      if (await sha256File(tmp) !== entry.sha256) throw codeError('ASSET_BAD_HASH', '文件 SHA-256 校验失败: ' + rel)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.renameSync(tmp, target)
      return
    } catch (e) { lastErr = e; try { fs.rmSync(tmp, { force: true }) } catch { /* ignore */ } }
  }
  throw codeError(lastErr?.code || 'ASSET_DOWNLOAD_FAILED', lastErr?.message || ('资源文件下载失败: ' + rel))
}
async function syncFolderSnapshot(meta, bases, transport) {
  const manifest = meta.manifest, revision = manifest.revision
  const nonce = process.pid + '-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex')
  const staging = path.join(DATA_DIR, '.stage-' + nonce)
  const root = path.join(staging, 'snapshot')
  fs.mkdirSync(root, { recursive: true })
  let reused = 0, downloaded = 0, bytes = 0
  try {
    const prev = getActiveSnapshot()
    const missing = []
    for (const [rel, entry] of Object.entries(manifest.files)) {
      const target = path.join(root, rel)
      if (prev && await reuseFile(prev, rel, entry, target)) { reused++; continue }
      missing.push(rel)
    }
    await pool(missing, FILE_CONCURRENCY, async (rel) => { await downloadFile(meta, rel, manifest.files[rel], bases, staging, path.join(root, rel), transport); downloaded++; bytes += manifest.files[rel].size })
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest), 'utf8')
    const verified = inspectSnapshot(root, revision)
    if (!verified) throw codeError('ASSET_BAD_MANIFEST', '新快照验证失败')
    fs.mkdirSync(STORE_DIR, { recursive: true })
    const finalDir = path.join(STORE_DIR, revision)
    if (fs.existsSync(finalDir) && !inspectSnapshot(finalDir, revision)) { const bad = path.join(STORE_DIR, '.bad-' + nonce); fs.renameSync(finalDir, bad); safeUnlink(bad) }
    if (!fs.existsSync(finalDir)) fs.renameSync(root, finalDir)
    _activeCache = { key: '', snap: null }
    writePointer({ revision, time: Date.now() })
    collectOldSnapshots()
    return { revision, bytes, reused, downloaded }
  } finally { safeUnlink(staging) }
}

async function runSync(force, transport) {
  const started = perfNow()
  const bases = getAssetBases()
  const local = getActiveSnapshot()
  _lastAttempt = Date.now()
  try {
    clearRetry()
    const meta = await remoteManifest(bases, transport)
    if (local && local.layout === 'v2' && local.revision === meta.manifest.revision) {
      _failures = 0; _nextRetryAt = 0; _lastError = ''; _lastSuccess = Date.now()
      logPerf('asset_sync', { outcome: 'current', revision: local.revision, ms: perfNow() - started })
      return { updated: false, revision: local.revision }
    }
    const result = await syncFolderSnapshot(meta, bases, transport)
    _failures = 0; _nextRetryAt = 0; _lastError = ''; _lastSuccess = Date.now()
    logPerf('asset_sync', { outcome: 'updated', revision: result.revision, files: Object.keys(meta.manifest.files).length, bytes: result.bytes, downloaded: result.downloaded, reused: result.reused, ms: perfNow() - started })
    info('图鉴资源已就绪：' + result.revision.slice(0, 12))
    return { updated: true, revision: result.revision, files: result.downloaded, reused: result.reused, bytes: result.bytes }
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

export async function syncAssets({ force = false, transport = httpGet } = {}) {
  if (_syncPromise) return _syncPromise
  const snap = getActiveSnapshot()
  if (!force) {
    if (Date.now() < _nextRetryAt) return { updated: false, skipped: 'backoff', revision: snap?.revision || '' }
    if (_lastAttempt && !_lastError && Date.now() - _lastAttempt < CHECK_TTL && snap) return { updated: false, revision: snap?.revision || '' }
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

export async function ensureAssets({ waitMs = QUERY_WAIT, transport = httpGet, force = false } = {}) {
  if (isAssetsReady()) { autoCheckAssets(); return true }
  if (!_syncPromise && (force || Date.now() >= _nextRetryAt)) startBackground(force, transport)
  if (_syncPromise) {
    // 这个等待是调用方 await 的；定时器不能 unref，否则 Node 20 在没有其它 handle 时会提前退出事件循环，让调用永远悬空。
    await new Promise((resolve) => {
      const t = setTimeout(resolve, waitMs)
      const done = () => { clearTimeout(t); resolve() }
      _syncPromise.then(done, done)
    })
  }
  return isAssetsReady()
}

export function autoCheckAssets({ fresh = false, transport = httpGet } = {}) {
  if (process.env.NO_NANOKA_AUTO_SYNC || getConfig().guide?.autoUpdateAssets === false || getConfig().guide?.enable === false) return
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
export function _getSyncState() { return { timestamp: _lastAttempt, next: _nextRetryAt, failures: _failures, error: _lastError } }
/** 测试隔离：清空内存状态；正式运行不调用。 */
export function _resetForTests() { clearRetry(); _activeCache = { key: '', snap: null }; _pins.clear(); _syncPromise = null; _lastAttempt = 0; _lastSuccess = 0; _failures = 0; _nextRetryAt = 0; _lastError = ''; _activeRenders = 0; _checkAfterRender = false }

export { DATA_DIR, STORE_DIR }

if (!process.env.NO_NANOKA_AUTO_SYNC) {
  const timer = setTimeout(() => autoCheckAssets(), 2000)
  if (typeof timer.unref === 'function') timer.unref()
}
