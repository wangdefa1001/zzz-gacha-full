// 练度群排名：%<角色名>排名 / %<角色名>排行榜 / %最强<角色名>（ZZZ 未覆盖的面板练度群榜）
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import plugin from '../../../lib/plugins/plugin.js'
import { buildPanelRank } from '../lib/panelRank.js'
import { getConfig } from '../lib/config.js'
import { commandRegExp } from '../lib/commandPrefix.js'

// 本插件资源目录
const SELF_RES = path.join(process.cwd(), 'plugins', 'zzz-gacha-full', 'resources', 'resources')
const ZZZ_STYLE = path.join(process.cwd(), 'plugins', 'ZZZ-Plugin', 'resources', 'common', 'style', 'index.css')

function fileUrl(p) {
  try { return pathToFileURL(p).href } catch { return 'file://' + p }
}

// 群排名指令：<角色名>排名 / <角色名>排行榜 / <角色名>综合榜（可选页码）
const RANK_REG = commandRegExp("([\\u4e00-\\u9fa5A-Za-z0-9·]{1,12}?)(?:面板|圣遗物|驱动盘)?(?:排名|排行|综合榜)(?:\\s*(\\d{1,3}))?")

export class PanelRank extends plugin {
  constructor() {
    super({
      name: '[zzz-gacha-full]练度群排名',
      dsc: '绝区零角色练度群内排行（ZZZ-Plugin 扩展）',
      event: 'message',
      priority: 55, // 低于账本劫持(60)，避免与 %菲林统计 等冲突
      rule: [
        { reg: RANK_REG, fnc: 'rankView' },
      ],
    })
  }

  async rankView() {
    const cfg = getConfig()
    const pr = cfg.panelRank || {}
    if (pr.enable === false) return false // 锅巴开关关闭：交回其它插件

    const m = this.e.msg || ''
    const matched = m.match(RANK_REG)
    if (!matched) return false
    const charName = matched[1]
    const pageNum = Math.max(1, Number(matched[2]) || 1)
    const limit = Math.max(1, Math.min(15, Number(pr.maxDisplay) || 15))
    const offset = (pageNum - 1) * limit
    const weighted = /综合榜/.test(m)

    let view
    try {
      view = await buildPanelRank(this.e, charName, { weighted, limit, offset })
    } catch (e) {
      await this.reply(e?.code === 'UPSTREAM_INCOMPATIBLE' ? e.message : `练度排名生成失败：${e.message || e}`)
      return true
    }
    if (view.error) {
      if (view.notFound) return false
      await this.reply(view.error)
      return true
    }
    if (!view.rows.length) {
      await this.reply(`本群还没有「${charName}」的面板数据，请群友先 %更新面板 后再查排名`)
      return true
    }

    const zzzStyle = fileUrl(ZZZ_STYLE)
    const rankStyle = fileUrl(path.join(SELF_RES, 'rank.css'))
    const data = Object.assign({}, view, { zzzStyle, rankStyle })
    try {
      await this.e.runtime.render('zzz-gacha-full', 'resources/rank', data, {
        beforeRender: ({ data }) => Object.assign({}, data, { zzzStyle, rankStyle }),
      })
    } catch (e) {
      // 渲染失败回退文字
      const lines = [view.title + ' · ' + view.overview]
      for (const r of view.rows) {
        lines.push(`${r.no}. ${r.name}(UID ${r.uid}) ${r.score} ${weighted ? '加权分' : '面板分'}`)
      }
      await this.reply(lines.join('\n'))
    }
    return true
  }
}

export default PanelRank
