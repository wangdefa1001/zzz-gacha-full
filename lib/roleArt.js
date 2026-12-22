// 立绘随机：从 images/roles 里按编号加权随机选一张。
// 编号越大，被抽到的概率越高（权重 = 编号），与预览口径一致。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 基于本模块自身位置定位立绘目录，不依赖 process.cwd() 或插件目录名
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROLES_DIR = path.join(MODULE_DIR, '..', 'resources', 'resources', 'images', 'roles')
let _cache = null

/** 读取可用立绘列表（带编号），结果缓存 */
function listRoles() {
  if (_cache) return _cache
  let files = []
  try { files = fs.readdirSync(ROLES_DIR) } catch { return (_cache = []) }
  const roles = []
  for (const f of files) {
    const m = /^IconRole(\d+)\.webp$/i.exec(f)
    if (m) roles.push({ n: Number(m[1]), file: f })
  }
  roles.sort((a, b) => a.n - b.n)
  _cache = roles
  return roles
}

/** 把一张立绘读成内联 data URI（不依赖渲染 HTML 的 base 目录，实机最稳） */
function toArt(role) {
  if (!role) return null
  try {
    const buf = fs.readFileSync(path.join(ROLES_DIR, role.file))
    return { file: role.file, n: role.n, url: `data:image/webp;base64,${buf.toString('base64')}` }
  } catch {
    return null
  }
}

/** 按编号取指定立绘（关闭随机时用，默认 58） */
export function getRoleArt(n = 58) {
  const roles = listRoles()
  const pick = roles.find((r) => r.n === Number(n)) || roles[0]
  return toArt(pick)
}

/**
 * 按编号加权随机抽一张立绘。
 * url 用内联 data URI：渲染 HTML 的 base 目录不固定，相对路径/绝对 file 路径都可能失效，
 * data URI 不依赖 HTML 位置，实机最稳。
 * @returns { file, n, url } —— 无素材返回 null
 */
export function pickRoleArt() {
  const roles = listRoles()
  if (!roles.length) return null
  // 权重 = 编号（编号越大概率越高）
  const weights = roles.map((r) => r.n)
  const total = weights.reduce((a, b) => a + b, 0)
  let x = Math.random() * total
  let pick = roles[roles.length - 1]
  for (let i = 0; i < roles.length; i++) {
    x -= weights[i]
    if (x <= 0) { pick = roles[i]; break }
  }
  return toArt(pick)
}
