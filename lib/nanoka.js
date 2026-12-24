// Nanoka 图鉴数据层：静态 JSON + UI 图标的按需拉取与本地缓存。
// 数据源：https://static.nanoka.cc（与 ZZZ-Plugin 的 Nanoka 链路一致，但缓存放在本插件 data/nanoka，
// 避免依赖 ZZZ-Plugin 内部目录结构；有网络时自动跟随 manifest 的版本，断网时仍可用已缓存数据）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHAR_ALIASES } from './charAliases.js'

const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATA_DIR = path.join(PLUGIN_DIR, 'data', 'nanoka')
const HOST = 'https://static.nanoka.cc'
const FALLBACK_VERSION = '3.5.3+21449960'
const VERSION_TTL = 12 * 3600 * 1000
const OFFLINE_TTL = 3 * 60 * 1000

/** 已落盘的版本目录（按版本号倒序），用于离线优先 */
function cachedVersions() {
  try {
    return fs.readdirSync(DATA_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^\d/.test(e.name))
      .map((e) => e.name)
      .filter((v) => fs.existsSync(path.join(DATA_DIR, v, 'character.json')))
      .sort((a, b) => b.localeCompare(a))
  } catch { return [] }
}

let _version = { value: cachedVersions()[0] || FALLBACK_VERSION, time: 0 }
let _offlineUntil = 0
const _uiMissing = new Set()

function warn(msg) {
  try { globalThis.logger?.warn?.(`[zzz-gacha-full] ${msg}`) } catch { /* 本地测试无 logger */ }
}

// 限制同时向 Cloudflare 建立的 TLS 连接数，手机网络下并发过多容易 UND_ERR_CONNECT_TIMEOUT
let _active = 0
const MAX_CONCURRENT = 2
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

async function requestOnce(url, timeout) {
  // 用 Node 原生 fetch（不依赖 Yunzai 的 node-fetch v3，后者在部分环境会 UND_ERR_CONNECT_TIMEOUT）
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeout)
  try {
    const res = await globalThis.fetch(url, {
      signal: ac.signal,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    })
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} ${url}`)
    return res
  } catch (e) {
    const cause = e?.cause?.code || e?.cause?.message || ''
    throw new Error(`请求 ${url} 失败：${e.message || e}${cause ? ` (${cause})` : ''}`)
  } finally {
    clearTimeout(timer)
  }
}

async function request(url, timeout = 15000, retries = 1) {
  if (_offlineUntil > Date.now()) {
    throw new Error(`离线缓存模式，跳过网络请求：${url}`)
  }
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
    if (i < retries) await new Promise((r) => setTimeout(r, 300))
  }
  throw lastErr
}

/** 当前数据版本（manifest.json -> zzz.latest），12 小时刷新一次；离线时直接用已缓存版本 */
export async function getVersion() {
  if (_offlineUntil > Date.now()) return _version.value
  if (Date.now() - _version.time < VERSION_TTL) return _version.value
  try {
    const res = await request(`${HOST}/manifest.json`, 4000, 0)
    const j = await res.json()
    if (j?.zzz?.latest) {
      _version.value = j.zzz.latest
      _version.time = Date.now()
    }
  } catch (e) {
    // 有本地缓存就不再反复等待网络，避免每条命令卡几十秒
    _offlineUntil = Date.now() + OFFLINE_TTL
    _version.time = Date.now()
    const cached = cachedVersions()[0]
    if (cached) _version.value = cached
    warn(`Nanoka 离线缓存模式（缓存版本 ${_version.value}，目录 ${DATA_DIR}）：${e.message || e}`)
  }
  return _version.value
}

/** 取版本化 JSON（character.json / weapon.json / zh/character/{id}.json 等） */
export async function getJson(rel) {
  const ver = await getVersion()
  const file = path.join(DATA_DIR, ver, rel)
  if (fs.existsSync(file) && fs.statSync(file).size > 0) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { fs.rmSync(file, { force: true }) }
  }
  if (_offlineUntil > Date.now()) {
    throw new Error(`本地缓存缺少 ${rel}（缓存目录 ${DATA_DIR}），请重新解压离线缓存包`)
  }
  const text = await (await request(`${HOST}/zzz/${ver}/${rel}`, 12000, 1)).text()
  const data = JSON.parse(text)
  if (!data || text.includes('(Test')) throw new Error('Nanoka 返回测试数据或空数据')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
  return data
}

/** 取 UI 图标（assets/zzz/<name>.webp），返回本地缓存路径，失败返回空串 */
export async function getUi(name) {
  if (!name || typeof name !== 'string') return ''
  const base = name.split('/').pop().split('?')[0].replace(/\.(png|webp)$/i, '')
  if (!base) return ''
  const file = path.join(DATA_DIR, 'ui', `${base}.webp`)
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return file
  if (_uiMissing.has(base) || _offlineUntil > Date.now()) return ''
  try {
    const res = await request(`${HOST}/assets/zzz/${encodeURIComponent(base)}.webp`, 6000, 0)
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length) { _uiMissing.add(base); return '' }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, buf)
    return file
  } catch (e) {
    _uiMissing.add(base)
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

/** Boss 掉落材料的 UI 图是 2048×2048 的 156×156 帧序列拼图，需按首帧裁切 */
export function isBossSheet(field) {
  const base = String(field || '').split('/').pop()
  return /^Ex(Small|Big)Boss\d+/.test(base)
}

/** 角色名/外号 -> Nanoka ID：内置别名表 → ZZZ-Plugin 别名表 → Nanoka 英文名匹配 */
export async function resolveCharId(name) {
  const raw = String(name || '').trim()
  const key = raw.toLowerCase()
  if (!key) return null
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

export { PLUGIN_DIR, DATA_DIR }
