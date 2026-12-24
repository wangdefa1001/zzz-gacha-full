// 图鉴资源包同步：从本仓库 assets 分支（经国内 ghproxy 加速）一次下载精简 tar.gz，
// 解压到 data/nanoka/ 后全程本地读盘，不依赖手机到 Cloudflare 的逐文件连接。
// 版本更新只需更新 assets 分支，插件代码无需改动。
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATA_DIR = path.join(PLUGIN_DIR, 'data', 'nanoka')
const BASES = [
  'https://ghproxy.mihomo.me/https://raw.githubusercontent.com/wangdefa1001/zzz-gacha-full/assets',
  'https://raw.githubusercontent.com/wangdefa1001/zzz-gacha-full/assets',
]
const VERSION_FILE = path.join(DATA_DIR, '.version')
const CHECK_TTL = 30 * 60 * 1000

let _syncPromise = null
let _lastCheck = 0

function log(msg) {
  try { globalThis.logger?.info?.(`[zzz-gacha-full] ${msg}`) } catch { /* 本地测试无 logger */ }
}
function warn(msg) {
  try { globalThis.logger?.warn?.(`[zzz-gacha-full] ${msg}`) } catch { /* 本地测试无 logger */ }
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

async function remoteMeta() {
  let lastErr
  for (const base of BASES) {
    try {
      const text = await httpGet(`${base}/version.json`, { timeout: 10000 })
      const j = JSON.parse(text)
      if (j?.version && j?.file) return { ...j, base }
    } catch (e) { lastErr = e }
  }
  throw lastErr || new Error('无法获取资源版本')
}

async function downloadAndExtract(meta) {
  const tmpDir = path.join(DATA_DIR, '.tmp')
  fs.mkdirSync(tmpDir, { recursive: true })
  const tar = path.join(tmpDir, path.basename(meta.file))
  let lastErr
  for (const base of BASES) {
    try {
      await httpGet(`${base}/${meta.file}`, { file: tar, timeout: 90000 })
      if (fs.statSync(tar).size < 1024 * 1024) throw new Error('资源包过小')
      // 用相对路径避免 Windows tar 把 C:\ 当成远程主机，Linux chroot 同样兼容
      await execFileAsync('tar', ['-xzf', path.join('.tmp', path.basename(meta.file)), '-C', '.'], { cwd: DATA_DIR, timeout: 120000 })
      fs.writeFileSync(VERSION_FILE, JSON.stringify({
        version: meta.version, file: meta.file, size: meta.size || 0, time: Date.now(),
      }, null, 2), 'utf8')
      fs.rmSync(tar, { force: true })
      log(`图鉴资源已就绪：${meta.version}`)
      return meta.version
    } catch (e) {
      lastErr = e
      warn(`图鉴资源下载失败（${base}）：${e.message || e}`)
    }
  }
  fs.rmSync(tar, { force: true })
  throw lastErr || new Error('资源包下载失败')
}

/** 同步资源包；force=true 时强制检查远端版本 */
export async function syncAssets({ force = false } = {}) {
  if (_syncPromise) return _syncPromise
  _syncPromise = (async () => {
    const local = localVersion()
    if (!force && isAssetsReady() && Date.now() - _lastCheck < CHECK_TTL) {
      return { updated: false, version: local }
    }
    _lastCheck = Date.now()
    const meta = await remoteMeta()
    if (!force && meta.version === local && isAssetsReady()) {
      return { updated: false, version: local }
    }
    if (force && meta.version === local && isAssetsReady()) {
      return { updated: false, version: local, message: '已是最新版本' }
    }
    const version = await downloadAndExtract(meta)
    return { updated: true, version }
  })()
  try { return await _syncPromise } finally { _syncPromise = null }
}

/** 查询时兜底：资源未就绪则等待一次同步（与后台同步复用同一个 Promise） */
export async function ensureAssets() {
  if (isAssetsReady()) return
  await syncAssets()
}
