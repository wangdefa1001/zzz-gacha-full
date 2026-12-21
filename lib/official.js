import fetch from 'node-fetch'

const BASE = 'https://act-api-takumi.mihoyo.com/event/nap_gacha_record'
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36'
const REFERER = 'https://act.mihoyo.com/zzz/event/gacha-record/index.html'

export const POOL_TO_GACHA = {
  '独家频段': 'GACHA_TYPE_CHARACTER_UP',
  '独家重映': 'GACHA_TYPE_CHARACTER_RETURN',
  '音擎频段': 'GACHA_TYPE_WEAPON_UP',
  '音擎回响': 'GACHA_TYPE_WEAPON_RETURN',
  '常驻频段': 'GACHA_TYPE_PERMANENT',
  '邦布频段': 'GACHA_TYPE_BANGBOO',
}

// cur_pool_stat 接口的 gacha_type 用数字 id；hist/index 用枚举名。
// 与官方活动页实际请求一致（独家频段=2 / 独家重映=102 / 音擎频段=3 / 音擎回响=103 / 常驻=1 / 邦布=5）。
export const GACHA_TO_ID = {
  GACHA_TYPE_CHARACTER_UP: '2',
  GACHA_TYPE_CHARACTER_RETURN: '102',
  GACHA_TYPE_WEAPON_UP: '3',
  GACHA_TYPE_WEAPON_RETURN: '103',
  GACHA_TYPE_PERMANENT: '1',
  GACHA_TYPE_BANGBOO: '5',
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tsToBj = (sec) => new Date(Number(sec) * 1000 + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')

async function httpGetJson(ck, pathq, retries = 2) {
  let lastErr
  for (let a = 0; a <= retries; a++) {
    try {
      const r = await fetch(BASE + pathq, {
        headers: { 'User-Agent': UA, Cookie: ck, Referer: REFERER, Accept: 'application/json' },
      })
      const j = await r.json()
      if (j && j.retcode === 0 && j.data) return j.data
      lastErr = new Error('retcode=' + (j && j.retcode) + ' ' + (j && (j.message || j.msg)))
    } catch (e) { lastErr = e }
    await sleep(400)
  }
  throw lastErr || new Error('官方接口请求失败')
}

// 把一条官方 cur_records 记录规范成内部 sLadder 项。
function normRecord(v, rr) {
  return {
    version: v.version,
    name: rr.name,
    item_id: String(rr.item_id),
    item_type: rr.item_type || null,
    rarity: rr.rarity,
    is_up: !!rr.is_up,
    pity: Number(rr.count) || 0,
    ordinal: Number(rr.sort) || 0,
    time: tsToBj(rr.record_time),
    recordTime: Number(rr.record_time),
    icon: rr.icon || '',
  }
}

/**
 * 拉取官方「调配统计」全量聚合数据。
 *
 * 关键：官方把 S 记录拆在两个接口里——
 *   - hist_pool_stat：has_data_vers 里的历史版本（不含进行中的当期版本）
 *   - cur_pool_stat ：进行中的当期卡池（当前 UP 的 S 全在这里）
 * 只取 hist 会漏掉当期 S（如挽昼），导致 reconstructPool 把它们当成
 * 「官方缺失的 S」追加到末尾，中间塞入大量占位，pity 被撑大（80→84 之类）。
 * 因此两个接口都要取，并按 sort 合并去重。
 *
 * @returns { totalGachaCount, totalSCount, pools: { [poolName]: { gachaType, totalCount, sLadder[] } } }
 *   sLadder: [{ version, name, item_id, item_type, rarity, is_up, pity, ordinal, time, recordTime, icon }]
 */
export async function fetchOfficialStats(ck, uid, region = 'prod_gf_cn') {
  if (!ck) throw new Error('该账号无 Cookie，无法使用官方调配统计接口')
  const qs = (o) => new URLSearchParams(Object.assign({ game_biz: 'nap_cn', uid: String(uid), region, lang: 'zh-cn', t: String(Date.now()) }, o || {})).toString()

  const idx = await httpGetJson(ck, '/api/zzz/index?' + qs({}))
  const typeStats = idx.type_stats || []
  const pools = {}

  for (const name of Object.keys(POOL_TO_GACHA)) {
    const gt = POOL_TO_GACHA[name]
    const gtid = GACHA_TO_ID[gt]
    const ts = typeStats.find((t) => t.gacha_type === gt)
    if (!ts) continue
    const totalCount = Number(ts.total_count) || 0
    const vers = ts.has_data_vers || []
    const ladderMap = new Map() // ordinal(sort) -> 记录，天然去重（hist 分片重叠 / cur 重复）

    // 1) 历史版本：单次最多 10 个版本（官方上限，超限报 -400005）
    for (let i = 0; i < vers.length; i += 10) {
      const chunk = vers.slice(i, i + 10)
      let data = null
      try { data = await httpGetJson(ck, '/api/zzz/hist_pool_stat?' + qs({ gacha_type: gt, vers: chunk.join(',') })) } catch { data = null }
      const list = (data && data.list) || []
      for (const v of list) {
        for (const rr of v.cur_records || []) {
          const rec = normRecord(v, rr)
          if (rec.ordinal >= 1) ladderMap.set(rec.ordinal, rec)
        }
      }
      await sleep(300)
    }

    // 2) 当期卡池：当前 UP 的 S 只在这里。失败/空列表都容错（如音擎回响可能无数据）。
    try {
      const cur = await httpGetJson(ck, '/api/zzz/cur_pool_stat?' + qs({ gacha_type: gtid }))
      for (const v of (cur && cur.list) || []) {
        for (const rr of v.cur_records || []) {
          const rec = normRecord(v, rr)
          if (rec.ordinal >= 1) ladderMap.set(rec.ordinal, rec)
        }
      }
    } catch { /* cur 失败不致命：仅用历史阶梯也能工作，只是当期 S 无法重建 */ }
    await sleep(300)

    const sLadder = [...ladderMap.values()].sort((a, b) => a.ordinal - b.ordinal)
    // 带 s_count 供重建侧做完整性校验：若拿到的 S 阶梯明显少于官方总数，
    // 说明 cur/hist 有缺口，重建会撑大 pity，此时应保守跳过而不是写坏数据。
    const sCount = Number(ts.s_count) || 0
    pools[name] = { gachaType: gt, totalCount, sCount, sLadder }
  }
  return {
    totalGachaCount: Number(idx.total_gacha_count) || null,
    totalSCount: Number(idx.total_s_count) || null,
    pools,
  }
}
