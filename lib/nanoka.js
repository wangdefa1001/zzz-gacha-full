// Nanoka 图鉴数据层：静态 JSON + UI 图标的按需拉取与本地缓存。
// 数据源：https://static.nanoka.cc（与 ZZZ-Plugin 的 Nanoka 链路一致，但缓存放在本插件 data/nanoka，
// 避免依赖 ZZZ-Plugin 内部目录结构；有网络时自动跟随 manifest 的版本，断网时仍可用已缓存数据）。
import fs from 'node:fs'
import path from 'node:path'
import dns from 'node:dns'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { CHAR_ALIASES } from './charAliases.js'
import { getConfig } from './config.js'
import { ensureAssets, syncAssets, autoCheckAssets } from './nanokaAssets.js'

const execFileAsync = promisify(execFile)
// IPv4 优先：部分手机 chroot 容器 IPv6 出口不通，undici 默认先试 AAAA 容易 UND_ERR_CONNECT_TIMEOUT
try { dns.setDefaultResultOrder?.('ipv4first') } catch { /* 旧 Node 忽略 */ }

const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATA_DIR = path.join(PLUGIN_DIR, 'data', 'nanoka')
const HOST = 'https://static.nanoka.cc'
const FALLBACK_VERSION = '3.5.3+21449960'

/** 已落盘的版本目录（按版本号倒序） */
function cachedVersions() {
  try {
    return fs.readdirSync(DATA_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^\d/.test(e.name))
      .map((e) => e.name)
      .filter((v) => fs.existsSync(path.join(DATA_DIR, v, 'character.json')))
      .sort((a, b) => b.localeCompare(a))
  } catch { return [] }
}

function assetsVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, '.version'), 'utf8'))?.version || '' } catch { return '' }
}

let _version = { value: assetsVersion() || cachedVersions()[0] || FALLBACK_VERSION, time: 0 }
let _curlEnabled = true
let _fetchFailStreak = 0
let _fetchBypassUntil = 0
const _uiMissing = new Map()

function warn(msg) {
  try { globalThis.logger?.warn?.(`[zzz-gacha-full] ${msg}`) } catch { /* 本地测试无 logger */ }
}

// 限制同时向 Cloudflare 建立的 TLS 连接数，手机网络下并发过多容易 UND_ERR_CONNECT_TIMEOUT
let _active = 0
const MAX_CONCURRENT = 4
const _waiters = []
async function acquire() {
  if (_active < MAX_CONCURRENT) { _active++; return }
  await new Promise((r) => _waiters.push(r))
  _active++
}
function release() {
  _active--
  const next = _waiters.shift()
  if (next) next()
}

/** curl 兜底：独立 TCP/TLS 栈 + Happy Eyeballs，绕开 undici 在手机容器里的连接超时 */
async function curlOnce(url, timeout) {
  if (!_curlEnabled) throw new Error('curl 不可用')
  const sec = Math.ceil(timeout / 1000)
  const args = [
    '-fsSL', '--connect-timeout', '6', '--max-time', String(sec + 6),
    '--retry', '1', '--retry-delay', '1', '-A', 'Mozilla/5.0', url,
  ]
  try {
    const { stdout } = await execFileAsync('curl', args, {
      encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, timeout: (sec + 12) * 1000,
    })
    const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout)
    return {
      ok: true, status: 200, statusText: 'OK',
      text: async () => buf.toString('utf8'),
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    }
  } catch (e) {
    if (e.code === 'ENOENT') {
      _curlEnabled = false
      throw new Error('curl 不可用')
    }
    throw new Error(`curl 请求 ${url} 失败：${e.stderr?.toString?.().trim() || e.message || e}`)
  }
}

async function requestOnce(url, timeout) {
  // 主路径用 Node 原生 fetch（不依赖 Yunzai 的 node-fetch v3）
  let fetchErr
  if (Date.now() < _fetchBypassUntil) {
    fetchErr = new Error('原生 fetch 连续超时，暂直连 curl')
  } else {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeout)
    try {
      const res = await globalThis.fetch(url, {
        signal: ac.signal,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      if (!res.ok) throw new Error(`${res.status} ${res.statusText} ${url}`)
      _fetchFailStreak = 0
      return res
    } catch (e) {
      const cause = e?.cause?.code || e?.cause?.message || ''
      fetchErr = new Error(`请求 ${url} 失败：${e.message || e}${cause ? ` (${cause})` : ''}`)
      // 连接层超时（非大文件下载慢）一次就切 curl，避免每个请求白等一次 fetch 超时
      if (++_fetchFailStreak >= 2 || /UND_ERR_CONNECT|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN/.test(cause)) {
        _fetchBypassUntil = Date.now() + 5 * 60 * 1000
        warn(`原生 fetch 连接异常，5 分钟内直连 curl 兜底`)
      }
    } finally {
      clearTimeout(timer)
    }
  }
  // 原生 fetch 连接超时时切 curl 兜底，两条独立实现互补
  try {
    return await curlOnce(url, timeout)
  } catch (e) {
    if (!_curlEnabled) throw fetchErr
    throw new Error(`${fetchErr.message}；${e.message}`)
  }
}

async function request(url, timeout = 20000, retries = 2) {
  let lastErr
  for (let i = 0; i <= retries; i++) {
    await acquire()
    try {
      return await requestOnce(url, timeout)
    } catch (e) {
      lastErr = e
      warn(`Nanoka 请求失败（第 ${i + 1}/${retries + 1} 次）：${e.message || e}`)
    } finally {
      release()
    }
    if (i < retries) await new Promise((r) => setTimeout(r, 400 * (i + 1)))
  }
  throw lastErr
}

/** 当前数据版本：优先 resources 包同步下来的 .version，不请求 Cloudflare manifest */
export async function getVersion() {
  const av = assetsVersion()
  if (av) _version.value = av
  const cached = cachedVersions()[0]
  if (cached && !av) _version.value = cached
  return _version.value
}

/** 取版本化 JSON（character.json / weapon.json / zh/character/{id}.json 等），优先读资源包 */
export async function getJson(rel) {
  const ver = await getVersion()
  const file = path.join(DATA_DIR, ver, rel)
  const cached = () => {
    if (fs.existsSync(file) && fs.statSync(file).size > 0) {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { fs.rmSync(file, { force: true }) }
    }
    return null
  }
  let data = cached()
  if (data) return data
  // 资源包尚未就绪时等待一次同步（与后台同步复用同一个 Promise）
  await ensureAssets()
  _version.value = assetsVersion() || cachedVersions()[0] || _version.value
  const file2 = path.join(DATA_DIR, _version.value, rel)
  if (fs.existsSync(file2) && fs.statSync(file2).size > 0) {
    try { return JSON.parse(fs.readFileSync(file2, 'utf8')) } catch { fs.rmSync(file2, { force: true }) }
  }
  // 资源包里也没有时，才逐个联网兜底
  const text = await (await request(`${HOST}/zzz/${_version.value}/${rel}`, 20000, 2)).text()
  data = JSON.parse(text)
  if (!data || text.includes('(Test')) throw new Error('Nanoka 返回测试数据或空数据')
  fs.mkdirSync(path.dirname(file2), { recursive: true })
  fs.writeFileSync(file2, text, 'utf8')
  return data
}

/** 取 UI 图标（assets/zzz/<name>.webp），返回本地缓存路径，失败返回空串 */
export async function getUi(name) {
  if (!name || typeof name !== 'string') return ''
  const base = name.split('/').pop().split('?')[0].replace(/\.(png|webp)$/i, '')
  if (!base) return ''
  const compact = path.join(DATA_DIR, 'ui', `${base}__f1.webp`)
  const file = path.join(DATA_DIR, 'ui', `${base}.webp`)
  if (fs.existsSync(compact) && fs.statSync(compact).size > 0) return compact
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return file
  await ensureAssets()
  if (fs.existsSync(compact) && fs.statSync(compact).size > 0) return compact
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return file
  const lastFail = _uiMissing.get(base) || 0
  if (Date.now() - lastFail < 60 * 1000) return ''
  try {
    const res = await request(`${HOST}/assets/zzz/${encodeURIComponent(base)}.webp`, 5000, 0)
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length) { _uiMissing.set(base, Date.now()); return '' }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, buf)
    _uiMissing.delete(base)
    return file
  } catch (e) {
    _uiMissing.set(base, Date.now())
    warn(`图标下载失败 ${base}：${e.message || e}`)
    return ''
  }
}

/** 从 icon 字段（可能是完整 Assets 路径或纯文件名）解析出本地图标文件 */
export async function uiFromField(field) {
  if (!field) return ''
  return getUi(String(field).split('/').pop().replace(/\.(png|webp)$/i, ''))
}

/** 本地图片转内联 data URI（runtime.render 的 HTML base 不稳定，必须内联） */
export function toDataUri(file) {
  if (!file || typeof file !== 'string') return ''
  try {
    if (!fs.existsSync(file)) return ''
    const ext = (file.split('.').pop() || 'png').toLowerCase()
    const mime = ext === 'webp' ? 'image/webp' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/png'
    return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`
  } catch { return '' }
}

/** Boss 掉落材料的 UI 图是 2048×2048 帧序列；资源包已裁好首帧则不需要 CSS 裁切 */
export function isBossSheet(field) {
  const base = String(field || '').split('/').pop()
  if (!/^Ex(Small|Big)Boss\d+/.test(base)) return false
  return !fs.existsSync(path.join(DATA_DIR, 'ui', `${base.replace(/\.(png|webp)$/i, '')}__f1.webp`))
}

// 插件加载后后台静默同步资源包；首次查询若未就绪会等待同一次同步
if (!process.env.NO_NANOKA_AUTO_SYNC) {
  const timer = setTimeout(() => autoCheckAssets(), 2000)
  if (typeof timer.unref === 'function') timer.unref()
}

function normName(s) {
  return String(s || '').trim().toLowerCase().replace(/[「」『』【】\s·\-_]/g, '')
}

const _zhIndex = { ver: '', map: null }
let _lastNewCharSync = 0
const NEW_CHAR_SYNC_COOLDOWN = 3 * 60 * 1000

/** 从本地 zh/character/*.json 建立「中文名/全名/代号 -> ID」索引，新角色无需等 ZZZ 别名表更新 */
function zhNameIndex() {
  const ver = assetsVersion() || cachedVersions()[0] || ''
  if (!ver) return null
  if (_zhIndex.ver === ver && _zhIndex.map) return _zhIndex.map
  const dir = path.join(DATA_DIR, ver, 'zh', 'character')
  let files = []
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')) } catch { return null }
  const map = new Map()
  for (const f of files) {
    const id = f.replace(/\.json$/, '')
    let d
    try { d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) } catch { continue }
    for (const raw of [d?.name, d?.partner_info?.full_name, d?.code_name]) {
      const k = normName(raw)
      if (k && !map.has(k)) map.set(k, id)
    }
  }
  _zhIndex.ver = ver
  _zhIndex.map = map
  return map
}

function matchZhName(name) {
  const key = normName(name)
  if (!key) return null
  return zhNameIndex()?.get(key) || null
}

/** 本地查不到新角色时，强制检查一次 assets 分支（带冷却，避免错字指令反复拉包） */
async function trySyncForNewChar() {
  if (getConfig().guide?.autoUpdateAssets === false) return false
  if (Date.now() - _lastNewCharSync < NEW_CHAR_SYNC_COOLDOWN) return false
  _lastNewCharSync = Date.now()
  try {
    const r = await syncAssets({ force: true })
    if (r?.updated) {
      _zhIndex.ver = ''
      _zhIndex.map = null
      return true
    }
  } catch (e) {
    warn(`新角色资源检查失败：${e.message || e}`)
  }
  return false
}

/** 角色名/外号 -> Nanoka ID：内置别名表 → ZZZ-Plugin 别名表 → Nanoka 英文名匹配 */
async function lookupCharId(raw) {
  const key = raw.toLowerCase()
  const canonical = CHAR_ALIASES[key]
  try {
    const { mods } = await import('./mods.js')
    const m = await mods()
    const id = (canonical && (m.charNameToId(canonical) || m.charAliasToId(canonical)))
      || m.charAliasToId(raw) || m.charNameToId(raw)
    if (id) return String(id)
  } catch { /* 无 ZZZ 环境时继续按英文匹配 */ }
  try {
    const chars = await getJson('character.json')
    const cands = canonical ? [canonical.toLowerCase(), key] : [key]
    for (const c of cands) {
      for (const [id, v] of Object.entries(chars || {})) {
        const cand = [v?.code, v?.en, v?.name, v?.zh].filter(Boolean)
        if (cand.some((x) => String(x).toLowerCase() === c)) return id
      }
    }
    for (const [id, v] of Object.entries(chars || {})) {
      const cand = [v?.code, v?.en, v?.name, v?.zh].filter(Boolean)
      if (cand.some((x) => String(x).toLowerCase().includes(key))) return id
    }
  } catch { /* 忽略 */ }
  return null
}

/** 统一解析入口：别名 → 中文名索引 → 新版本自动同步后重试 */
export async function resolveCharId(name) {
  const raw = String(name || '').trim()
  if (!raw) return null
  const hit = (await lookupCharId(raw)) || matchZhName(raw)
  if (hit) return hit
  if (await trySyncForNewChar()) {
    return (await lookupCharId(raw)) || matchZhName(raw)
  }
  return null
}

export { PLUGIN_DIR, DATA_DIR }
