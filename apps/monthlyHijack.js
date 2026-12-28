import path from 'node:path'
import { pathToFileURL } from 'node:url'
import plugin from '../../../lib/plugins/plugin.js'
import { resolveBinding } from '../lib/resolve.js'
import { fetchCurResources } from '../lib/resources.js'
import { mods, isContractError } from '../lib/mods.js'
import { resolveMonth, buildV31View, buildCollectView } from '../lib/monthlyView.js'
import { pickRoleArt } from '../lib/roleArt.js'
import { getConfig } from '../lib/config.js'
import { setUidAndQQ } from '../lib/groupUid.js'
import { COMMAND_PREFIX_SOURCE } from '../lib/commandPrefix.js'

// 本插件自身的 resources 目录（与 ZZZ 无关）
const SELF_RES = path.join(process.cwd(), 'plugins', 'zzz-gacha-full', 'resources', 'resources')
// 复用 ZZZ 的 @font-face 中文字体样式
const ZZZ_STYLE = path.join(process.cwd(), 'plugins', 'ZZZ-Plugin', 'resources', 'common', 'style', 'index.css')

// 指令关键词（与 ZZZ-Plugin 原月报一致）
const KEY = 'monthly|菲林|邦布券|收入|月报'
// 统计类：如 %菲林统计 / %月报统计 / %菲林统计 2（第 2 页）
const COLLECT_REG = `^${COMMAND_PREFIX_SOURCE}(?:${KEY})统计(?:\\s*(\\d{1,3}))?$`
// 月报类：裸 %菲林、%菲林9月、%月报、%收入、%菲林2025年9月、%菲林上月 等
const MONTHLY_REG = `^${COMMAND_PREFIX_SOURCE}(?:${KEY})(?:(\\d{4})年)?(?:(\\d{1,2}|上)月)?$`

function fileUrl(p) {
  try { return pathToFileURL(p).href } catch { return 'file://' + p }
}

/** YYYYMM -> 上/下个月的 YYYYMM */
function shiftMonth(ym, delta) {
  const s = String(ym || '')
  if (!/^\d{6}$/.test(s)) return ''
  const y = +s.slice(0, 4)
  const m = +s.slice(4, 6)
  const d = new Date(y, m - 1 + delta, 1)
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`
}

export class MonthlyHijack extends plugin {
  constructor() {
    super({
      name: '[zzz-gacha-full]菲林资源',
      dsc: '劫持 %菲林 系列月报，展示菲林账本 / 收入统计 / 当前资源',
      event: 'message',
      priority: 60, // 低于 ZZZ 月报(70)，先于其匹配并截停
      rule: [
        { reg: COLLECT_REG, fnc: 'collectView' },
        { reg: MONTHLY_REG, fnc: 'monthlyView' },
      ],
    })
  }

  async _uid() {
    const m = await mods('monthly')
    const user = await m.NoteUser.create(this.e)
    const uid = user.getUid('zzz')
    return uid ? String(uid) : null
  }

  /** 绑定 + 昵称（失败不影响主流程） */
  async _context() {
    let uid
    try { uid = await this._uid() } catch (e) { if (isContractError(e)) throw e; uid = null }
    if (!uid) return null
    // 登记 UID→QQ，供练度群排名使用（ZZZ 只在挑战指令登记，面板/月报不会）
    if (this.e?.group_id) await setUidAndQQ(this.e.group_id, uid, this.e.user_id)
    let ctx
    try { ctx = await resolveBinding(this.e, uid, this.e.user_id) }
    catch (e) { if (isContractError(e)) throw e; return null }
    if (!ctx || !ctx.ck) return null
    let nickname = ''
    try {
      const pd = await ctx.api.getFinalData('zzzUser')
      const p = (pd && pd.list && (pd.list.find((x) => String(x.game_uid) === uid) || pd.list[0])) || null
      nickname = (p && p.nickname) || ''
    } catch (e) { /* ignore */ }
    return { uid, ctx, nickname }
  }

  /** 解析指令里的年月参数 */
  _parseMonthArg() {
    const m = String(this.e.msg || '').match(/(?:(\d{4})年)?(?:(\d{1,2}|上)月)?$/)
    if (!m) return ''
    return resolveMonth(m[1], m[2]) || ''
  }

  async _render(tpl, data) {
    const zzzStyle = fileUrl(ZZZ_STYLE)
    const selfStyle = fileUrl(path.join(SELF_RES, 'index.css'))
    const collectStyle = fileUrl(path.join(SELF_RES, 'collect.css'))
    const full = Object.assign({}, data, {
      uid: data.uid, nickname: data.nickname,
      ver: data.ver || '', zzzStyle, selfStyle, collectStyle,
      ts: new Date().toLocaleString('zh-CN', { hour12: false }),
    })
    await this.e.runtime.render('zzz-gacha-full', tpl, full, {
      beforeRender: ({ data }) => Object.assign({}, data, { zzzStyle, selfStyle, collectStyle }),
    })
  }

  /** 月报类：当月/指定月收入 + 收入组成 + 当前持有 */
  async monthlyView() {
    const cfg = getConfig()
    if (cfg.hijack.ledger === false) return false // 账本劫持关闭：交回 ZZZ 原插件
    let bound
    try { bound = await this._context() } catch (e) { if (isContractError(e)) { await this.reply(e.message); return true } throw e }
    if (!bound) return false // 未绑定 / 无 CK：交回原插件保持原体验
    const { uid, ctx, nickname } = bound

    const monthArg = this._parseMonthArg()
    let m
    try { m = await mods('monthly') } catch (e) { if (isContractError(e)) { await this.reply(e.message); return true } throw e }

    // 月报/上月/当前持有三个请求相互独立：并发发起、各自失败回落 null（allSettled 不抛）。
    const curMonth = monthArg || resolveMonth('', '')
    const lastMonth = shiftMonth(curMonth, -1)
    const [monthlyRes, lastRes, resRes] = await Promise.allSettled([
      Promise.resolve().then(() => m.getMonthly(ctx.api, ctx.deviceFp, monthArg)),
      lastMonth ? Promise.resolve().then(() => m.getMonthly(ctx.api, ctx.deviceFp, lastMonth)) : Promise.resolve(null),
      fetchCurResources(ctx.ck, uid, ctx.region || 'prod_gf_cn'),
    ])
    const monthlyRaw = monthlyRes.status === 'fulfilled' ? monthlyRes.value : null
    const lastRaw = lastRes.status === 'fulfilled' ? lastRes.value : null
    const res = resRes.status === 'fulfilled' ? resRes.value : null

    // 两者都没有：交回原插件，避免空白图
    if (!monthlyRaw && !res) return false

    const role = pickRoleArt()
    const view = buildV31View(monthlyRaw, lastRaw, res, {
      uid, nickname,
      roleUrl: role ? role.url : '',
      ts: new Date().toLocaleString('zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    })

    try {
      await this._render('resources/index', view)
    } catch (e) {
      const lines = [`我的菲林（UID ${uid}）`]
      lines.push(`持有菲林 ${view.poly} · 可换 ${view.canPull} 抽 · 已垫 ${view.pity} 抽`)
      if (res) lines.push(`储备：${view.reserves.map((r) => r.name + ' ' + r.count).join(' / ')}`)
      if (monthlyRaw) {
        lines.push(`本月到手：菲林 ${view.thisMonth.poly} / 母带 ${view.thisMonth.tape} / 邦布券 ${view.thisMonth.boopon}`)
        for (const c of view.components) lines.push(`  ${c.name}：${c.num}（${c.percent}%）`)
      }
      await this.reply(lines.join('\n'))
    }
    return true
  }

  /** 统计类：累计收入 + 每月细则 */
  async collectView() {
    const cfg = getConfig()
    if (cfg.hijack.collect === false) return false // 统计劫持关闭：交回 ZZZ 原插件
    let bound
    try { bound = await this._context() } catch (e) { if (isContractError(e)) { await this.reply(e.message); return true } throw e }
    if (!bound) return false // 未绑定 / 无 CK：交回原插件
    const { uid, ctx, nickname } = bound

    let m
    try { m = await mods('monthly') } catch (e) { if (isContractError(e)) { await this.reply(e.message); return true } throw e }
    let monthsRaw = null
    try {
      monthsRaw = await m.getMonthlyCollect(ctx.api, ctx.deviceFp)
    } catch (e) { monthsRaw = null }
    if (!monthsRaw || !monthsRaw.length) return false // 无数据：交回原插件

    const matched = String(this.e.msg || '').match(COLLECT_REG)
    const page = Number(matched && matched[1]) || 1
    const keyword = matched ? (matched[0].match(KEY) || ['菲林'])[0] : '菲林'
    const view = buildCollectView(monthsRaw, { page, pageSize: 6, keyword })
    try {
      await this._render('resources/collect', {
        uid, nickname, range: view.range, monthCount: view.monthCount,
        total: view.total, months: view.months,
        page: view.page, pageCount: view.pageCount, pageInfo: view.pageInfo,
        hasPrev: view.hasPrev, hasNext: view.hasNext,
        pageHint: view.pageHint, prevCmd: view.prevCmd, nextCmd: view.nextCmd,
      })
    } catch (e) {
      const lines = [`菲林统计（UID ${uid}）${view.range ? ' · ' + view.range : ''} · ${view.pageInfo}`]
      lines.push(`累计：菲林 ${view.total.poly} / 母带 ${view.total.tape} / 邦布券 ${view.total.boopon}`)
      for (const mo of view.months) {
        lines.push(`${mo.label}：菲林 ${mo.overview.poly} / 母带 ${mo.overview.tape} / 邦布券 ${mo.overview.boopon}`)
      }
      if (view.hasNext) lines.push(view.nextCmd)
      await this.reply(lines.join('\n'))
    }
    return true
  }
}

export default MonthlyHijack
