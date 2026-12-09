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

/**
 * 拉取官方「调配统计」全量聚合数据。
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
    const ts = typeStats.find((t) => t.gacha_type === gt)
    if (!ts) continue
    const totalCount = Number(ts.total_count) || 0
    const vers = ts.has_data_vers || []
    const sLadder = []
    for (let i = 0; i < vers.length; i += 8) {
      const chunk = vers.slice(i, i + 8)
      let data = null
      try { data = await httpGetJson(ck, '/api/zzz/hist_pool_stat?' + qs({ gacha_type: gt, vers: chunk.join(',') })) } catch { data = null }
      const list = (data && data.list) || []
      for (const v of list) {
        for (const rr of v.cur_records || []) {
          sLadder.push({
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
          })
        }
      }
      await sleep(300)
    }
    sLadder.sort((a, b) => a.ordinal - b.ordinal)
    pools[name] = { gachaType: gt, totalCount, sLadder }
  }
  return {
    totalGachaCount: Number(idx.total_gacha_count) || null,
    totalSCount: Number(idx.total_s_count) || null,
    pools,
  }
}
