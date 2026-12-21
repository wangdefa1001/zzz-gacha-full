import fs from 'node:fs'
import path from 'node:path'
import { mods } from './mods.js'
import { fetchOfficialStats } from './official.js'
import { reconstructPool, analyzePool } from './reconstruct.js'

export const POOL_ORDER = ['独家频段', '独家重映', '音擎频段', '音擎回响', '常驻频段', '邦布频段']

function backupGacha(m, uid) {
  try {
    const file = path.join(m.dataPath, 'gacha', `${uid}.json`)
    if (fs.existsSync(file)) {
      const ts = new Date().toISOString().replace(/[:.]/g, '-')
      fs.copyFileSync(file, `${file}.bak.${ts}`)
    }
  } catch { /* 备份失败不阻断 */ }
}

/**
 * 用官方「调配统计」重建某账号全部卡池，使其 pity/总数与官方一致。
 * @param ctx { uid, ck, region }
 * @param opts { dry }
 */
export async function offFillOne(ctx, opts = {}) {
  const m = await mods()
  const { uid, ck } = ctx
  if (!ck) throw new Error('该账号无 Cookie，无法使用官方调配统计接口')
  const stats = await fetchOfficialStats(ck, uid, ctx.region || 'prod_gf_cn')
  const saved = m.getGachaLog(uid) || {}
  const out = {}
  const stat = {}

  for (const name of POOL_ORDER) {
    const op = stats.pools[name]
    const existing = (saved[name] || []).map((i) => new m.SingleGachaLog(i))
    if (!op) {
      out[name] = existing
      stat[name] = { existing: existing.length, officialTotal: 0, rebuilt: existing.length, added: 0, note: 'no-official' }
      continue
    }
    if (opts.dry) {
      const a = analyzePool(name, existing, op, uid)
      stat[name] = {
        existing: a.existingCount,
        officialTotal: a.officialTotal,
        rebuilt: a.rebuiltCount,
        added: a.added,
        earliestOld: a.earliestOld,
        earliestNew: a.earliestNew,
        ordinalsMatch: a.ordinalsMatch,
        pityMatch: a.pityMatch,
        sCount: a.sCount,
        officialSCount: a.officialSCount,
        firstS: a.firstS,
        firstS_ordinal: a.firstS_ordinal,
        officialFirst: a.officialFirst,
        sCountOfficial: a.sCountOfficial,
        ladderCount: a.ladderCount,
        note: a.note === 'incomplete' ? 'incomplete' : 'dry',
      }
    } else {
      const r = reconstructPool(name, existing, op, uid)
      out[name] = r.records.map((x) => new m.SingleGachaLog(x))
      stat[name] = { existing: existing.length, officialTotal: r.officialTotal, rebuilt: r.records.length,
        added: r.added, note: r.note, sCountOfficial: r.sCount, ladderCount: r.ladderCount }
    }
  }
  // 保留原 json 里存在但不在标准 6 池的键
  for (const k of Object.keys(saved)) {
    if (!out[k] && !stat[k]) {
      const arr = (saved[k] || []).map((i) => new m.SingleGachaLog(i))
      out[k] = arr
      stat[k] = { existing: arr.length, officialTotal: arr.length, rebuilt: arr.length, added: 0, note: 'kept' }
    }
  }

  if (!opts.dry) {
    backupGacha(m, uid)
    m.saveGachaLog(uid, out)
  }
  return stat
}
