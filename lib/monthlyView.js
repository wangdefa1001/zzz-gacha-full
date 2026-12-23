// 将 ZZZ 官方「零号账本」月报数据整理为模板所需的视图数据
// 复用 ZZZ-Plugin 的 getMonthly / getMonthlyCollect 返回的原始数据，避免重复造轮子

// 收入组成 action -> 中文名（与 ZZZ-Plugin model/monthly.js 保持一致）
export const ACTION_NAME = {
  daily_activity_rewards: '日常活跃奖励',
  growth_rewards: '成长奖励',
  event_rewards: '活动奖励',
  hollow_rewards: '零号空洞奖励',
  shiyu_rewards: '式舆防卫战奖励',
  mail_rewards: '邮件奖励',
  other_rewards: '其他奖励',
}

// 收入组成展示色（与预览一致，7 色循环）
const DOT = ['#ff5b5b', '#ff9d2e', '#ffd94a', '#7ed957', '#38d9d0', '#5b8cff', '#b06bff']

const fmt = (n) => Number(n || 0).toLocaleString('zh-CN')

/** 解析指令里的年月参数，返回 zzzMonthly 接口要的 month 字符串（YYYYMM），空串表示当月 */
export function resolveMonth(yearRaw, monthRaw) {
  const now = new Date()
  let year = now.getFullYear()
  let month = now.getMonth() + 1
  if (monthRaw) {
    if (monthRaw === '上') {
      month -= 1
      if (month === 0) { month = 12; year -= 1 }
    } else {
      month = +monthRaw
    }
    if (yearRaw) year = +yearRaw
    if (month < 1 || month > 12) return null
    const query = new Date(`${year}/${month}/1`)
    if (query > now) return null
  }
  return `${year}${String(month).padStart(2, '0')}`
}

/** 从月报原始数据取出 overview：菲林 / 母带(加密+原装) / 邦布券 */
export function overviewOf(monthData) {
  const list = (monthData && monthData.list) || []
  const get = (t) => (list.find((i) => i.data_type === t) || {}).count || 0
  return {
    poly: get('PolychromesData'),
    tape: get('MatserTapeData'), // 官方口径：加密母带 + 原装母带合计
    boopon: get('BooponsData'),
  }
}

/** 收入组成 -> 视图数据（含名称、格式化数值、占比、颜色） */
export function componentsOf(monthData) {
  const arr = (monthData && monthData.income_components) || []
  return arr.map((c, i) => {
    const idx = i % 7
    return {
      name: ACTION_NAME[c.action] || '其他奖励',
      num: fmt(c.num),
      percent: c.percent,
      dot: DOT[idx],
      fill: `f${idx + 1}`,
      dcls: `d${idx + 1}`,
    }
  })
}

/** data_month(YYYYMM) -> "12月" / "2026年9月" */
export function monthLabel(dataMonth, withYear = false) {
  const s = String(dataMonth || '')
  if (s.length < 6) return ''
  const y = s.slice(0, 4)
  const m = +s.slice(-2)
  return withYear ? `${y}年${m}月` : `${m}月`
}

/** 账本页数据：当月/指定月收入 + 收入组成 + 当前持有 */
export function buildLedgerView(monthlyRaw, holdItems, opts = {}) {
  const md = (monthlyRaw && monthlyRaw.month_data) || {}
  const ov = overviewOf(md)
  return {
    monthLabel: monthLabel(monthlyRaw && monthlyRaw.data_month, opts.withYear) || opts.fallbackMonth || '',
    income: { poly: fmt(ov.poly), tape: fmt(ov.tape), boopon: fmt(ov.boopon) },
    components: componentsOf(md),
    holdItems: (holdItems || []).map((i) => ({ ...i, countFmt: fmt(i.count) })),
  }
}

/** 本月进账数据（菲林/母带/邦布券），来自月度 overview */
function incomeOf(monthlyRaw) {
  const md = (monthlyRaw && monthlyRaw.month_data) || {}
  const ov = overviewOf(md)
  return { poly: fmt(ov.poly), tape: fmt(ov.tape), boopon: fmt(ov.boopon) }
}

/**
 * v31「我的菲林」账本视图：标题区 + 持有菲林 + 绳匠储备 + 本月/上月进账 + 菲林来源。
 * @param monthlyRaw 本月月报原始数据（getMonthly），可为 null
 * @param lastRaw 上月月报原始数据（getMonth），可为 null
 * @param res fetchCurResources 结果，含 items/map/pity/ver
 * @param opts { roleUrl, ts }
 */
export function buildV31View(monthlyRaw, lastRaw, res, opts = {}) {
  const map = (res && res.map) || {}
  const items = (res && res.items) || []
  const find = (key) => (items.find((i) => i.key === key) || {})
  const poly = Number(map.poly) || 0
  const canPull = Math.floor(poly / 160)
  const pityRaw = Number(res && res.pity) || 0

  // 绳匠储备：加密母带 / 原装母带 / 邦布券
  const reserves = [
    { name: '加密母带', cls: 'tape-enc', count: fmt(find('tape_enc').count), note: '独家/音擎频段' },
    { name: '原装母带', cls: 'tape', count: fmt(find('tape').count), note: '常驻频段' },
    { name: '邦布券', cls: 'boopon', count: fmt(find('boopon').count), note: '邦布频段' },
  ]

  return {
    ver: (res && res.ver) || '',
    uid: opts.uid || '',
    nickname: opts.nickname || '',
    roleUrl: opts.roleUrl || '',
    ts: opts.ts || '',
    poly: fmt(poly),
    canPull,
    pity: pityRaw,
    reserves,
    thisMonth: incomeOf(monthlyRaw),
    lastMonth: incomeOf(lastRaw),
    components: componentsOf((monthlyRaw && monthlyRaw.month_data) || {}),
  }
}

/** 统计页数据：累计收入（全量）+ 每月细则（分页） */
export function buildCollectView(monthsRaw, opts = {}) {
  const pageSize = Math.max(1, Number(opts.pageSize) || 6)
  const months = (monthsRaw || []).filter((m) => m && m.month_data).map((m) => {
    const ov = overviewOf(m.month_data)
    return {
      label: monthLabel(m.data_month, true),
      sub: m.data_month === m.current_month ? '本月累计' : '',
      overview: { poly: fmt(ov.poly), tape: fmt(ov.tape), boopon: fmt(ov.boopon) },
      components: componentsOf(m.month_data),
    }
  })
  const sum = monthsRaw.reduce((acc, m) => {
    const ov = overviewOf(m && m.month_data)
    acc.poly += ov.poly; acc.tape += ov.tape; acc.boopon += ov.boopon
    return acc
  }, { poly: 0, tape: 0, boopon: 0 })
  const last = monthsRaw[monthsRaw.length - 1]
  const first = monthsRaw[0]
  const pageCount = Math.max(1, Math.ceil(months.length / pageSize))
  const page = Math.max(1, Math.min(pageCount, Number(opts.page) || 1))
  const offset = (page - 1) * pageSize
  const keyword = opts.keyword || '菲林'
  return {
    months: months.slice(offset, offset + pageSize),
    monthCount: months.length,
    page,
    pageSize,
    pageCount,
    pageInfo: `第 ${page}/${pageCount} 页 · 共 ${months.length} 个月`,
    hasPrev: page > 1,
    hasNext: page < pageCount,
    pageHint: `%${keyword}统计 ${page}`,
    prevCmd: `%${keyword}统计 ${page - 1}`,
    nextCmd: `%${keyword}统计 ${page + 1}`,
    total: { poly: fmt(sum.poly), tape: fmt(sum.tape), boopon: fmt(sum.boopon) },
    range: (last && first)
      ? `${monthLabel(last.data_month, true)} ~ ${monthLabel(first.data_month, true)}`
      : '',
  }
}
