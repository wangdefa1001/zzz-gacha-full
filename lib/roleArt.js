// 立绘随机：从 images/roles 里按编号加权随机选一张。
// 编号越大，被抽到的概率越高（权重 = 编号），与预览口径一致。
import fs from 'node:fs'
import path from 'node:path'

const ROLES_DIR = path.join(process.cwd(), 'plugins', 'zzz-gacha-full', 'resources', 'resources', 'images', 'roles')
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

/**
 * 按编号加权随机抽一张立绘。
 * @returns { file, n, url } —— url 为模板可用的相对路径；无素材返回 null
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
  return { file: pick.file, n: pick.n, url: `images/roles/${pick.file}` }
}
