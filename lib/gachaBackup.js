// 抽卡记录写前备份：fill / offFill 共用一个实现，并只保留最近 keep 份，避免 .bak 无限堆积。
import fs from 'node:fs'
import path from 'node:path'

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
    const prefix = String(uid) + '.json.bak.'
    const rows = []
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(prefix)) continue
      try { const st = fs.statSync(path.join(dir, name)); if (st.isFile()) rows.push({ file: path.join(dir, name), ms: st.mtimeMs, name }) } catch { /* ignore */ }
    }
    rows.sort((a, b) => (b.ms - a.ms) || (a.name < b.name ? 1 : -1))
    for (let i = limit; i < rows.length; i++) { try { fs.rmSync(rows[i].file, { force: true }) } catch { /* ignore */ } }
    return bak
  } catch { return null /* 备份失败不阻断 */ }
}
