// 用官方「调配统计」S 阶梯整池重建，使 #zzz抽卡分析 每个 S 的 pity/序位与官方完全一致。
// S 采用官方权威 name/time/item_id/icon/ordinal/pity；非 S 槽位用现有真实记录(保名)填充、时间按 S 锚点平滑；
// 现有中官方缺失的 S(如最新未聚合的) 追加到末尾。
const epochOf = (timeStr) => new Date(String(timeStr).replace(' ', 'T') + 'Z').getTime() - 8 * 3600 * 1000
const fmtBj = (ms) => new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')
const ascByTime = (a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : (Number(b.gacha_id || 0) - Number(a.gacha_id || 0)))

function mkPad(uid, poolName, p) {
  return { uid: String(uid), gacha_id: '0', gacha_type: '2', item_id: '0', count: '1',
    time: '2000-01-01 00:00:00', name: '（历史记录）', lang: 'zh-cn',
    item_type: 'ItemType_Material', rank_type: '2', is_placeholder: true, id: 'pad_' + poolName + '_' + (p + 1), square_icon: '' }
}
// 把官方英文枚举(item_type)规范为 ZZZ 渲染认的中文(item_type 决定取图源)
export function normItemType(itemType, itemId, poolName) {
  const t = String(itemType || '')
  if (/weapon/i.test(t)) return '音擎'
  if (/bangboo/i.test(t)) return '邦布'
  if (/avatar/i.test(t)) return '代理人'
  const id = String(itemId || '')
  if (id.startsWith('14')) return '音擎'
  if (id.startsWith('54')) return '邦布'
  if (poolName === '音擎频段' || poolName === '音擎回响') return '音擎'
  if (poolName === '邦布频段') return '邦布'
  return '代理人'
}

function mkSynthS(uid, poolName, s) {
  return { uid: String(uid), gacha_id: '0', gacha_type: '2', item_id: String(s.item_id || '0'), count: '1',
    time: s.time, name: s.name || '未知', lang: 'zh-cn',
    item_type: normItemType(s.item_type, s.item_id, poolName),
    rank_type: '4', is_synthetic: true, id: 'official_' + poolName + '_' + (s.version || '') + '_' + s.ordinal, square_icon: s.icon || '' }
}

export function reconstructPool(poolName, existingArr, officialPool, uid) {
  const total = officialPool && officialPool.totalCount ? Number(officialPool.totalCount) : 0
  const ladder = ((officialPool && officialPool.sLadder) || []).filter((s) => s.ordinal >= 1)
  const existing = Array.isArray(existingArr) ? existingArr.slice() : []
  if (!total) return { records: existing, added: 0, total: existing.length, officialTotal: total, extraS: 0, ignoredStaleS: 0, note: 'skip' }

  // 完整性校验：官方 s_count 已知且阶梯缺失时，若强行重建会把缺失的 S 当成
  // 「官方未聚合」追加到末尾，中间塞入占位撑大 pity（正是 80→84 这类错误的根因）。
  // 典型触发：cur_pool_stat 临时失败，只剩 hist 的历史 S。此时保守跳过，保留原记录，
  // 绝不写入错误 pity。s_count=0 的池（如音擎回响）ladder 为空属正常，不在此列。
  const sCount = officialPool && officialPool.sCount != null ? Number(officialPool.sCount) : 0
  if (sCount > 0 && ladder.length < sCount) {
    return { records: existing, added: 0, total: existing.length, officialTotal: total,
      sCount, ladderCount: ladder.length, extraS: 0, ignoredStaleS: 0, note: 'incomplete' }
  }

  if (!ladder.length) {
    // 无 S 的池（如新重映池）：官方 total>现有 时，前段补非S占位
    const off = total - existing.length
    if (off <= 0) return { records: existing, added: 0, total: existing.length, officialTotal: total, extraS: 0, ignoredStaleS: 0, note: 'complete' }
    const exAsc = existing.slice().sort(ascByTime)
    const earliestMs = exAsc.length ? epochOf(exAsc[0].time) : Date.now()
    const pad = []
    for (let p = 0; p < off; p++) pad.push(Object.assign(mkPad(uid, poolName, p), { time: fmtBj(earliestMs - (off - p) * 60000) }))
    const all2 = pad.concat(exAsc.map((x) => Object.assign({}, x)))
    let g2 = all2.length
    for (const x of all2) { x.gacha_id = String(g2); g2-- }
    return { records: all2.reverse(), added: off, total: all2.length, officialTotal: total, extraS: 0, ignoredStaleS: 0, note: 'padonly' }
  }

  const existingAsc = existing.slice().sort(ascByTime)
  const exS = existingAsc.filter((r) => String(r.rank_type) === '4')
  const exNonS = existingAsc.filter((r) => String(r.rank_type) !== '4')
  const usedEx = new Set()

  const slots = new Array(total).fill(null)
  const isS = new Array(total).fill(false)
  const sMs = new Array(total).fill(null)

  for (const s of ladder) {
    const p = s.ordinal - 1
    if (p < 0 || p >= total) continue
    let best = null, bd = Infinity
    for (const r of exS) {
      if (usedEx.has(r.id) || r.name !== s.name) continue
      const rid = String(r.item_id || '0'), sid = String(s.item_id || '0')
      if (rid !== '0' && sid !== '0' && rid !== sid) continue
      const d = Math.abs(epochOf(r.time) - s.recordTime * 1000)
      if (d < bd) { bd = d; best = r }
    }
    // 同名（且 id 不冲突）的现有 S 即使时间偏差 ≥1h 也认领并标 used，避免它再被当 extraS 追加成重复 S。
    if (best) { slots[p] = Object.assign({}, best); usedEx.add(best.id) }
    else slots[p] = mkSynthS(uid, poolName, s)
    slots[p].time = s.time
    isS[p] = true
    sMs[p] = s.recordTime * 1000
  }

  // 非 S 槽位先用现有真实非 S 记录填充（从最新槽位对齐最新真实记录，保留真名）
  const free = []
  for (let p = 0; p < total; p++) if (!isS[p]) free.push(p)
  let k = exNonS.length - 1
  for (let fi = free.length - 1; fi >= 0 && k >= 0; fi--, k--) slots[free[fi]] = Object.assign({}, exNonS[k])
  for (let p = 0; p < total; p++) if (!slots[p]) slots[p] = mkPad(uid, poolName, p)

  // 时间：官方 S 的 s.time 是锚点，不可移动；非 S 只在两侧锚点之间按比例分配并夹在区间内。
  const anchors = []
  for (let p = 0; p < total; p++) if (isS[p]) anchors.push({ p, ms: sMs[p] })
  const tms = new Array(total).fill(null)
  for (const a of anchors) tms[a.p] = a.ms
  const step = 60000
  if (anchors.length) {
    const f0 = anchors[0], fN = anchors[anchors.length - 1]
    for (let p = f0.p - 1; p >= 0; p--) tms[p] = f0.ms - (f0.p - p) * step
    for (let p = fN.p + 1; p < total; p++) tms[p] = fN.ms + (p - fN.p) * step
    for (let i = 0; i + 1 < anchors.length; i++) {
      const a = anchors[i], b = anchors[i + 1]
      for (let p = a.p + 1; p < b.p; p++) tms[p] = Math.round(a.ms + ((b.ms - a.ms) * (p - a.p)) / (b.p - a.p))
      for (let p = a.p + 1; p < b.p; p++) {
        if (tms[p] < a.ms) tms[p] = a.ms
        if (tms[p] > b.ms) tms[p] = b.ms
        if (tms[p] < tms[p - 1]) tms[p] = tms[p - 1]
      }
    }
  } else {
    const base = existingAsc.length ? epochOf(existingAsc[0].time) : Date.now()
    for (let p = 0; p < total; p++) tms[p] = base + p * step
  }

  // 组装 asc（含官方重建的 total 条）
  const asc = []
  for (let p = 0; p < total; p++) {
    const src = slots[p]
    asc.push(Object.assign({}, src, { time: fmtBj(tms[p]) }))
  }
  // 只有晚于官方最后 S 的未用 S 才当作“官方未聚合的新 S”；更早的陈旧副本不追加，避免重复 S。
  const lastOfficialMs = anchors.length ? anchors[anchors.length - 1].ms : -Infinity
  const unusedS = exS.filter((r) => !usedEx.has(r.id))
  const extraS = unusedS.filter((r) => epochOf(r.time) > lastOfficialMs).sort(ascByTime)
  const ignoredStaleS = unusedS.length - extraS.length
  const extra = extraS.map((r) => Object.assign({}, r))

  const all = asc.concat(extra)
  let gid = all.length
  for (const r of all) { r.gacha_id = String(gid); gid-- }
  const records = all.reverse()
  return { records, added: total - existing.length, total: all.length, officialTotal: total, extraS: extra.length, ignoredStaleS, note: 'rebuilt' }
}

export function analyzePool(poolName, existingArr, officialPool, uid) {
  const info = reconstructPool(poolName, existingArr, officialPool, uid)
  const recs = info.records || []
  const asc = recs.slice().sort(ascByTime)
  const ordinals = []
  for (let i = 0; i < asc.length; i++) if (String(asc[i].rank_type) === '4') ordinals.push(i + 1)
  const officialOrd = ((officialPool && officialPool.sLadder) || []).map((s) => s.ordinal)
  const officialPity = ((officialPool && officialPool.sLadder) || []).map((s) => s.pity)
  const rebuiltPity = ordinals.map((o, k) => o - (k === 0 ? 0 : ordinals[k - 1]))
  // 逐项对齐官方前 N 个
  const matchN = Math.min(ordinals.length, officialOrd.length)
  let ordMatch = true, pityMatch = true
  for (let i = 0; i < matchN; i++) { if (ordinals[i] !== officialOrd[i]) ordMatch = false; if (rebuiltPity[i] !== officialPity[i]) pityMatch = false }
  const firstS = asc.find((r) => String(r.rank_type) === '4')
  return {
    pool: poolName, existingCount: (existingArr || []).length, officialTotal: officialPool ? officialPool.totalCount : 0,
    rebuiltCount: recs.length, added: info.added, extraS: info.extraS || 0,
    earliestOld: (existingArr && existingArr.length) ? existingArr[existingArr.length - 1].time : null,
    earliestNew: asc.length ? asc[0].time : null,
    sCount: ordinals.length, officialSCount: officialOrd.length,
    ordinalsMatch: ordMatch, pityMatch: pityMatch,
    note: info.note, sCountOfficial: info.sCount, ladderCount: info.ladderCount,
    firstS: firstS ? firstS.name : null, firstS_ordinal: ordinals[0] || null,
    officialFirst: officialOrd[0] ? (officialOrd[0] + ':' + ((officialPool.sLadder.find((s) => s.ordinal === officialOrd[0]) || {}).name)) : null,
  }
}
