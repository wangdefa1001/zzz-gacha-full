import path from 'node:path'
import { pathToFileURL } from 'node:url'
import plugin from '../../../lib/plugins/plugin.js'
import { resolveBinding } from '../lib/resolve.js'
import { fetchCurResources } from '../lib/resources.js'
import { mods } from '../lib/mods.js'

// 本插件自身的 resources 目录（与 ZZZ 无关）
const SELF_RES = path.join(process.cwd(), 'plugins', 'zzz-gacha-full', 'resources', 'resources')
// 复用 ZZZ 的 @font-face 中文字体样式
const ZZZ_STYLE = path.join(process.cwd(), 'plugins', 'ZZZ-Plugin', 'resources', 'common', 'style', 'index.css')

// 仅裸 `%菲林`（不带月份参数）被劫持；%菲林9月 / %菲林统计 / %菲林上月 等仍走 ZZZ 原月报
const BARE_REG = '^[#%％/]?(?:zzz|ZZZ|绝区零|绝区)?菲林$'

function fileUrl(p) {
  try { return pathToFileURL(p).href } catch { return 'file://' + p }
}

export class MonthlyHijack extends plugin {
  constructor() {
    super({
      name: '[zzz-gacha-full]菲林资源',
      dsc: '劫持 %菲林，展示当前资源（菲林/加密母带/原装母带/邦布券/复色菲林）',
      event: 'message',
      priority: 60, // 低于 ZZZ 月报(70)，先于其匹配并截停
      rule: [{ reg: BARE_REG, fnc: 'curResources' }],
    })
  }

  async _uid() {
    const m = await mods()
    const user = await m.NoteUser.create(this.e)
    const uid = user.getUid('zzz')
    return uid ? String(uid) : null
  }

  async curResources() {
    let uid
    try { uid = await this._uid() } catch (e) { uid = null }
    if (!uid) return false // 未绑定：交回原插件（会给出绑定提示）

    let ctx
    try { ctx = await resolveBinding(this.e, uid, this.e.user_id) }
    catch (e) { return false } // 无 ck / 绑定异常：交回原插件保持原体验
    if (!ctx || !ctx.ck) return false

    let res
    try { res = await fetchCurResources(ctx.ck, uid, ctx.region || 'prod_gf_cn') }
    catch (e) {
      await this.reply('获取当前资源失败：' + (e.message || e))
      return true
    }

    // 昵称（可选，失败不影响）
    let nickname = ''
    try {
      const pd = await ctx.api.getFinalData('zzzUser')
      const p = (pd && pd.list && (pd.list.find((x) => String(x.game_uid) === uid) || pd.list[0])) || null
      nickname = (p && p.nickname) || ''
    } catch (e) { /* ignore */ }

    // 默认隐藏数量为 0 的项；若全为 0 则显示全部
    const shown = res.items.filter((i) => i.count > 0)
    const items = shown.length ? shown : res.items

    const zzzStyle = fileUrl(ZZZ_STYLE)
    const selfStyle = fileUrl(path.join(SELF_RES, 'index.css'))

    const data = {
      uid: uid, nickname: nickname, ver: res.ver,
      items: items, allItems: res.items, total: res.total,
      ts: new Date().toLocaleString('zh-CN', { hour12: false }),
      zzzStyle: zzzStyle, selfStyle: selfStyle,
    }

    try {
      await this.e.runtime.render('zzz-gacha-full', 'resources/index', data, {
        beforeRender: ({ data }) => Object.assign({}, data, { zzzStyle: zzzStyle, selfStyle: selfStyle }),
      })
    } catch (e) {
      const txt = ['当前资源（UID ' + uid + '）']
        .concat(res.items.map((i) => i.name + '：' + i.count)).join('\n')
      await this.reply(txt)
      return true
    }

    const line = res.items.map((i) => i.name + ' ' + i.count).join(' ｜ ')
    await this.reply('当前资源：' + line)
    return true
  }
}

export default MonthlyHijack
