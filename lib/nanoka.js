// Nanoka 图鉴数据层：只读当前不可变资源快照；网络由 nanokaAssets 的后台任务负责。
import fs from 'node:fs'
import path from 'node:path'
import dns from 'node:dns'
import { CHAR_ALIASES } from './charAliases.js'
import {
  currentSnapshot, ensureAssets, autoCheckAssets,
  readAsset, readAssetText, listAsset, getUiFile, getPresentationFile,
  getActiveSnapshot, withPinnedSnapshot, currentPinnedSnapshot,
} from './nanokaAssets.js'

try { dns.setDefaultResultOrder?.('ipv4first') } catch { /* 旧 Node 忽略 */ }

function codeError(code, message) {
  const e = new Error(message || code)
  e.code = code
  return e
}
const NOT_READY = '图鉴资源首次准备中，请稍后再试（无需重启；也可发送 %更新图鉴资源 查看进度）'

/** 每个快照的 JSON 只解析一次；换版后以新快照 id 为键，自动隔离。 */
const _jsonCache = new Map()
const JSON_CACHE_MAX = 48
function cacheKey(snap, rel) { return snap.id + '|' + rel }

export async function getVersion() { return getCurrentVersion() }
export function getCurrentVersion() { return currentSnapshot()?.revision || currentSnapshot()?.version || '' }
export function getCurrentRevision() { return currentSnapshot()?.revision || '' }
function dataRel(snap, rel) { return snap.layout === 'v2' ? rel : (snap.version + '/' + rel) }

/** 解析快照内 JSON；不联网、不写盘。资料缺失时明确抛错。 */
export async function getJson(rel) {
  let snap = currentPinnedSnapshot()
  if (!snap) {
    await ensureAssets()
    snap = getActiveSnapshot()
  }
  if (!snap) throw codeError('ASSET_NOT_READY', NOT_READY)
  const key = cacheKey(snap, rel)
  if (_jsonCache.has(key)) return _jsonCache.get(key)
  const text = readAssetText(dataRel(snap, rel))
  if (text == null) throw codeError('ASSET_MISSING', `图鉴资源缺少 ${rel}`)
  let data
  try { data = JSON.parse(text) } catch { throw codeError('ASSET_INVALID_JSON', `图鉴数据格式异常：${rel}`) }
  if (!data || typeof data !== 'object') throw codeError('ASSET_MISSING', `图鉴数据不可用：${rel}`)
  _jsonCache.set(key, data)
  if (_jsonCache.size > JSON_CACHE_MAX) _jsonCache.delete(_jsonCache.keys().next().value)
  return data
}

function uiPath(name) {
  const base = String(name || '').split('/').pop().split('?')[0].replace(/\.(png|webp)$/i, '')
  if (!base || /[\\/:]|\.\./.test(base)) return ''
  return getUiFile(base)
}

/** 取本地 UI 图标路径；不发起网络请求。兼容旧调用，异步签名保留。 */
export async function getUi(name) {
  if (uiPath(name)) return uiPath(name)
  if (!getActiveSnapshot()) await ensureAssets()
  return uiPath(name)
}

/** 纯本地同步版本，供视图组装使用。 */
export function localUi(name) { return uiPath(name) }

/** 展示图：新包用预生成缩略图；旧资源包才回退到已安装的原图或立绘。 */
export function artPathFor({ icon, id, kind = 'character', roleId = '' } = {}) {
  const candidates = []
  if (kind === 'character') {
    if (roleId) candidates.push([roleId, 'character'].map(String))
    if (icon) candidates.push([icon, 'character'].map(String))
  } else if (kind === 'weapon') {
    if (icon) candidates.push([icon, 'weapon'].map(String))
  } else if (kind === 'element' && icon) candidates.push([icon, 'element'].map(String))
  for (const [name, k] of candidates) {
    const special = getPresentationFile(name, k)
    if (special && fs.existsSync(special)) return special
  }
  // 回退原图；角色无头像时尝试 ZZZ 已安装的本地立绘（不再由查询触发下载）。
  return uiPath(icon) || (kind === 'character' && roleId ? zzzArt(roleId) : '')
}

/** 只读 ZZZ-Plugin 已安装的本地立绘路径，不调用可能下载的 getRoleImage。 */
function zzzArt(id) {
  if (!/^[A-Za-z0-9_-]+$/.test(String(id || ''))) return ''
  const root = path.join(process.cwd(), 'plugins', 'ZZZ-Plugin', 'resources')
  for (const rel of ['image/role', 'images/role', 'role', 'images/character']) {
    for (const ext of ['png', 'webp']) {
      const p = path.join(root, rel, `${id}.${ext}`)
      try { if (fs.statSync(p).size > 0) return p } catch { /* 尝试下一位置 */ }
    }
  }
  return ''
}

/** 只有新包的预生成预览才带宽画幅；旧包 UI 图仍是方形比例。 */
export function isPresentationArt(file) {
  const snap = currentSnapshot()
  if (!file || !snap?.manifest) return false
  const root = path.resolve(snap.root)
  const target = path.resolve(file)
  if (!target.startsWith(root + path.sep)) return false
  const rel = path.relative(root, target).replace(/\\/g, '/')
  return snap.manifest.presentation.includes(rel)
}

/** 元素图标也可用预生成的小展示图；旧包返回空串。 */
export function presentationPath(kind, name) { return getPresentationFile(name, kind) }

export function uiFromField(field) {
  if (!field) return ''
  return getUiFile(String(field).split('/').pop().replace(/\.(png|webp)$/i, ''))
}

const _uriCache = new Map()
const URI_CACHE_MAX = 300
export function clearDataUriCache() { _uriCache.clear() }
/** 测试隔离：删除按快照 id 缓存的已解析 JSON，不涉及当前快照查找。 */
export function clearJsonCache() { _jsonCache.clear() }

/** 本地图片转 data URI；仅 png/jpeg/webp。按快照或旧目录文件的 stat 签名缓存。 */
export function toDataUri(file) {
  if (!file || typeof file !== 'string') return ''
  let st
  try { st = fs.statSync(file); if (!st.isFile()) return '' } catch { return '' }
  const key = file + '|' + st.size + '|' + st.mtimeMs
  const hit = _uriCache.get(key)
  if (hit !== undefined) return hit
  const ext = (file.split('.').pop() || 'png').toLowerCase()
  if (!/^(png|jpe?g|webp)$/.test(ext)) return ''
  let out = ''
  try {
    const mime = ext === 'webp' ? 'image/webp' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/png'
    out = `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`
  } catch { return '' }
  if (_uriCache.size >= URI_CACHE_MAX) _uriCache.delete(_uriCache.keys().next().value)
  _uriCache.set(key, out)
  return out
}

/** 旧版 Boss 素材是多帧图集；新包已裁好首帧时不需要 CSS 裁切。 */
export function isBossSheet(field) {
  const base = String(field || '').split('/').pop().replace(/\.(png|webp)$/i, '')
  if (!/^Ex(Small|Big)Boss\d+/.test(base)) return false
  return !uiPath(base + '__f1')
}

export { NOT_READY as ASSET_NOT_READY_MESSAGE, withPinnedSnapshot, getActiveSnapshot }

function normName(s) {
  return String(s || '').trim().toLowerCase().replace(/[「」『』【】\s·\-_]/g, '')
}

const _zhIndex = { snapId: '', map: null }
/** 从本地 zh/character/*.json 建中文名索引；每个快照只读一次。 */
function zhNameIndex() {
  const snap = currentSnapshot()
  if (!snap) return null
  if (_zhIndex.snapId === snap.id && _zhIndex.map) return _zhIndex.map
  const files = listAsset(dataRel(snap, 'zh/character')).filter((f) => f.endsWith('.json'))
  if (!files.length) return null
  const map = new Map()
  for (const f of files) {
    const id = f.replace(/\.json$/, '')
    let d
    try { d = JSON.parse(readAssetText(dataRel(snap, 'zh/character/' + f))) } catch { continue }
    for (const raw of [d?.name, d?.partner_info?.full_name, d?.code_name]) {
      const k = normName(raw)
      if (k && !map.has(k)) map.set(k, id)
    }
  }
  _zhIndex.snapId = snap.id
  _zhIndex.map = map
  return map
}

function matchZhName(name) {
  const key = normName(name)
  if (!key) return null
  return zhNameIndex()?.get(key) || null
}

async function lookupCharId(raw) {
  const key = raw.toLowerCase()
  const canonical = CHAR_ALIASES[key]
  try {
    const { mods } = await import('./mods.js')
    const m = await mods('aliases')
    const id = (canonical && (m.charNameToId(canonical) || m.charAliasToId(canonical)))
      || m.charAliasToId(raw) || m.charNameToId(raw)
    if (id) return String(id)
  } catch { /* 无 ZZZ 环境时用资源包本地索引 */ }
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
  } catch { /* 调用方先保证资源就绪；缺失时由上层报错 */ }
  return null
}

/** 角色名解析只读本地快照。错字只安排一次后台版本检查，不阻塞等待下载。 */
export async function resolveCharId(name) {
  const raw = String(name || '').trim()
  if (!raw) return null
  const hit = (await lookupCharId(raw)) || matchZhName(raw)
  if (hit) return hit
  autoCheckAssets()
  return null
}

export { getPresentationFile }
