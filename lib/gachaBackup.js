// 抽卡记录写前备份：fill / offFill / 回滚共用一个实现，并只保留最近 keep 份，避免 .bak 无限堆积。
import fs from 'node:fs'
import path from 'node:path'

/** 列出某 UID 的备份文件，最新在前。只返回该 UID 的 {uid}.json.bak.* 普通文件。 */
export function listGachaBackups(dataPath, uid) {
  const dir = path.join(dataPath, 'gacha')
  const prefix = String(uid) + '.json.bak.'
  const rows = []
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(prefix)) continue
    try { const st = fs.statSync(path.join(dir, name)); if (st.isFile()) rows.push({ file: path.join(dir, name), ms: st.mtimeMs, name }) } catch { /* ignore */ }
  }
  rows.sort((a, b) => (b.ms - a.ms) || (b.name.length - a.name.length) || (a.name < b.name ? 1 : -1))
  return rows
}

export function backupGacha(m, uid, { keep = 10 } = {}) {
  try {
    const dir = path.join(m.dataPath, 'gacha')
    const file = path.join(dir, String(uid) + '.json')
    if (!fs.existsSync(file)) return null
    const ts = new Date().toISOString().replace(/[:.]/g, '-')
    let bak = file + '.bak.' + ts
    let n = 1
    while (fs.existsSync(bak)) bak = file + '.bak.' + ts + '-' + (n++)
    fs.copyFileSync(file, bak)
    const limit = Math.max(0, Number.isFinite(Number(keep)) ? Number(keep) : 10)
    const rows = listGachaBackups(m.dataPath, uid)
    for (let i = limit; i < rows.length; i++) { try { fs.rmSync(rows[i].file, { force: true }) } catch { /* ignore */ } }
    return bak
  } catch { return null /* 备份失败不阻断 */ }
}
