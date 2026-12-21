import fetch from 'node-fetch'

const BASE = 'https://act-api-takumi.mihoyo.com/event/nap_gacha_record'
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36'
const REFERER = 'https://act.mihoyo.com/zzz/event/gacha-record/index.html'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ticket_type -> 展示信息（order 即展示顺序；同 key 的多个 ticket_type 会合并计数）
export const TICKET_MAP = {
  GACHA_TICKET_TYPE_POLYCHROME: { key: 'poly', name: '菲林', cls: 'feilin', order: 1 },
  GACHA_TICKET_TYPE_ENCRYPTED_MASTER_TAPE: { key: 'tape_enc', name: '加密母带', cls: 'tape-enc', order: 2 },
  GACHA_TICKET_TYPE_MASTER_TAPE: { key: 'tape', name: '原装母带', cls: 'tape', order: 3 },
  GACHA_TICKET_TYPE_BOOPON: { key: 'boopon', name: '邦布券', cls: 'boopon', order: 4 },
  GACHA_TICKET_TYPE_RECHARGE_MONOCHROME: { key: 'recharge', name: '复色菲林', cls: 'feilin-recharge', order: 5 },
  GACHA_TICKET_TYPE_RECHROME_MONOCHROME: { key: 'recharge', name: '复色菲林', cls: 'feilin-recharge', order: 5 },
}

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
 * 拉取官方抽卡页「当前资源」持有量（cur_tickets）。
 * @returns { ver, items: [{ type, key, name, cls, count }], map: { [key]: count }, total, raw }
 */
export async function fetchCurResources(ck, uid, region = 'prod_gf_cn') {
  if (!ck) throw new Error('该账号无 Cookie，无法获取当前资源')
  const qs = new URLSearchParams({
    game_biz: 'nap_cn', uid: String(uid), region, lang: 'zh-cn', t: String(Date.now()),
  }).toString()
  const d = await httpGetJson(ck, '/api/zzz/index?' + qs)
  const tickets = Array.isArray(d.cur_tickets) ? d.cur_tickets : []

  // 按 key 合并计数（复色菲林两种 ticket_type 可能同时出现）
  const byKey = {}
  for (const t of tickets) {
    const meta = TICKET_MAP[t.ticket_type]
    if (!meta) continue
    byKey[meta.key] = (byKey[meta.key] || 0) + (Number(t.ticket_cnt) || 0)
  }

  // 去重后的 key 列表（保持 order 升序）
  const uniq = {}
  for (const type of Object.keys(TICKET_MAP)) {
    const meta = TICKET_MAP[type]
    if (!uniq[meta.key]) uniq[meta.key] = { type, ...meta }
  }
  const ordered = Object.values(uniq).sort((a, b) => a.order - b.order)

  const items = ordered.map((m) => ({
    type: m.type, key: m.key, name: m.name, cls: m.cls,
    count: byKey[m.key] || 0,
  }))
  const map = {}
  for (const it of items) map[it.key] = it.count
  const total = items.reduce((a, b) => a + b.count, 0)

  // 当期垫抽：index.type_stats 每个卡池一条，取独家频段(next_s_cur_times)作为展示值。
  // 字段是数字字符串，逐个兜底，缺失时给 0，不致命。
  const typeStats = Array.isArray(d.type_stats) ? d.type_stats : []
  const findPity = (gt) => {
    const ts = typeStats.find((t) => t.gacha_type === gt)
    return Number(ts && ts.next_s_cur_times) || 0
  }
  const pity = findPity('GACHA_TYPE_CHARACTER_UP')
    || findPity('GACHA_TYPE_CHARACTER_RETURN')
    || findPity('GACHA_TYPE_WEAPON_UP')
    || 0

  return { ver: d.cur_ver || '', items, map, total, pity, raw: tickets }
}
