// 图鉴资源包同步：从本仓库 assets 分支（经锅巴可配置的国内代理加速）一次下载精简 tar.gz，
// 解压到 data/nanoka/ 后全程本地读盘，不依赖手机到 Cloudflare 的逐文件连接。
// 版本更新只需更新 assets 分支，插件代码无需改动。
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { getConfig } from './config.js'

const execFileAsync = promisify(execFile)
const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATA_DIR = path.join(PLUGIN_DIR, 'data', 'nanoka')
const RAW_BASE = 'https://raw.githubusercontent.com/wangdefa1001/zzz-gacha-full/assets'
const VERSION_FILE = path.join(DATA_DIR, '.version')
const CHECK_TTL = 30 * 60 * 1000

let _syncPromise = null
let _lastCheck = 0
let _lastBases = ''

function log(msg) {
  try { globalThis.logger?.info?.(`[zzz-gacha-full] ${msg}`) } catch { /* 本地测试无 logger */ }
}
function warn(msg) {
  try { globalThis.logger?.warn?.(`[zzz-gacha-full] ${msg}`) } catch { /* 本地测试无 logger */ }
}

/** 读取锅巴配置的代理前缀，按顺序尝试，末尾始终回退 GitHub 直连 */
export function getAssetBases() {
  const cfg = getConfig()
  const raw = cfg.guide?.assetProxy
  const proxies = String(raw == null ? '' : raw)
    .split(/[,，\n]/)
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean)
  const bases = []
  for (const p of proxies) {
    const u = /^https?:\/\//i.test(p) ? p : `https://${p}`
    // 兼容直接填完整 raw 地址的情况
    bases.push(u.includes('raw.githubusercontent.com') ? u : `${u}/${RAW_BASE}`)
  }
  bases.push(RAW_BASE)
  return [...new Set(bases)]
}

/** 单次 HTTP 取文本/文件，优先 curl（国内网络更稳），失败回退原生 fetch */
async function httpGet(url, { file = '', timeout = 90000 } = {}) {
  const curlArgs = ['-fsSL', '--connect-timeout', '8', '--max-time', String(Math.ceil(timeout / 1000)), '-A', 'Mozilla/5.0']
  if (file) curlArgs.push('-o', file)
  curlArgs.push(url)
  try {
    const { stdout } = await execFileAsync('curl', curlArgs, {
      encoding: file ? 'buffer' : 'utf8',
      maxBuffer: 4 * 1024 * 1024,
      timeout: timeout + 5000,
    })
    return file ? file : stdout
  } catch (e) {
    if (e.code === 'ENOENT') {
      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), timeout)
      try {
        const res = await globalThis.fetch(url, { signal: ac.signal })
        if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
        const buf = Buffer.from(await res.arrayBuffer())
        if (file) { fs.writeFileSync(file, buf); return file }
        return buf.toString('utf8')
      } finally { clearTimeout(timer) }
    }
    throw e
  }
}

function localVersion() {
  try {
    const j = JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8'))
    return j?.version || ''
  } catch { return '' }
}

export function isAssetsReady() {
  const ver = localVersion()
  return Boolean(ver && fs.existsSync(path.join(DATA_DIR, ver, 'character.json')) && fs.existsSync(path.join(DATA_DIR, 'ui')))
}

async function remoteMeta(bases) {
  let lastErr
  for (const base of bases) {
    try {
      const text = await httpGet(`${base}/version.json`, { timeout: 10000 })
      const j = JSON.parse(text)
      if (j?.version && j?.file) return { ...j, base }
    } catch (e) { lastErr = e }
  }
  throw lastErr || new Error('无法获取资源版本')
}

async function downloadAndExtract(meta, bases) {
  const tmpDir = path.join(DATA_DIR, '.tmp')
  fs.mkdirSync(tmpDir, { recursive: true })
  const tar = path.join(tmpDir, path.basename(meta.file))
  // 优先使用刚成功取到 version.json 的线路，再依次尝试其余代理/直连
  const ordered = [meta.base, ...bases].filter(Boolean)
  let lastErr
  for (const base of [...new Set(ordered)]) {
    try {
      await httpGet(`${base}/${meta.file}`, { file: tar, timeout: 90000 })
      if (fs.statSync(tar).size < 1024 * 1024) throw new Error('资源包过小')
      // 用相对路径避免 Windows tar 把 C:\ 当成远程主机，Linux chroot 同样兼容
      await execFileAsync('tar', ['-xzf', path.join('.tmp', path.basename(meta.file)), '-C', '.'], { cwd: DATA_DIR, timeout: 120000 })
      fs.writeFileSync(VERSION_FILE, JSON.stringify({
        version: meta.version, file: meta.file, size: meta.size || 0, time: Date.now(),
      }, null, 2), 'utf8')
      fs.rmSync(tar, { force: true })
      log(`图鉴资源已就绪：${meta.version}（${base}）`)
      return meta.version
    } catch (e) {
      lastErr = e
      warn(`图鉴资源下载失败（${base}）：${e.message || e}`)
    }
  }
  fs.rmSync(tar, { force: true })
  throw lastErr || new Error('资源包下载失败')
}

/** 同步资源包；force=true 时强制检查远端版本（忽略 TTL） */
export async function syncAssets({ force = false } = {}) {
  if (_syncPromise) return _syncPromise
  _syncPromise = (async () => {
    const bases = getAssetBases()
    const baseSig = bases.join('|')
    const proxyChanged = Boolean(_lastBases && _lastBases !== baseSig)
    const auto = getConfig().guide?.autoUpdateAssets !== false
    const local = localVersion()
    const ready = isAssetsReady()
    if (!force && !proxyChanged && ready && Date.now() - _lastCheck < CHECK_TTL) {
      return { updated: false, version: local }
    }
    // 关闭自动更新且本地资源就绪时，只响应手动 force 或代理配置变更
    if (!force && !proxyChanged && !auto && ready) {
      return { updated: false, version: local }
    }
    _lastCheck = Date.now()
    _lastBases = baseSig
    const meta = await remoteMeta(bases)
    if (meta.version === local && ready) {
      return { updated: false, version: local, message: '已是最新版本' }
    }
    const version = await downloadAndExtract(meta, bases)
    return { updated: true, version }
  })()
  try { return await _syncPromise } finally { _syncPromise = null }
}

/** 查询时兜底：资源未就绪则等待一次同步；已就绪则后台非阻塞检查新版本 */
export async function ensureAssets() {
  if (!isAssetsReady()) {
    await syncAssets()
    return
  }
  autoCheckAssets()
}

/** 非阻塞后台检查：有新版本就静默下载，不拖慢当前查询 */
export function autoCheckAssets() {
  if (getConfig().guide?.autoUpdateAssets === false) return
  if (Date.now() - _lastCheck < CHECK_TTL && isAssetsReady()) return
  syncAssets().catch((e) => warn(`图鉴资源自动同步失败：${e.message || e}`))
}
