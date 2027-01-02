// 练度群排名（可选）：ZZZ-Plugin 3.0 已自带同款角色排名；本插件版默认关闭。
// 开启后会优先接管 %<角色名>排名 / %<角色名>排行榜，用 3.0 的数据重排一版同风格版面。
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import plugin from '../../../lib/plugins/plugin.js'
import { buildPanelRank, panelRankText } from '../lib/panelRank.js'
import { getConfig } from '../lib/config.js'
import { commandRegExp } from '../lib/commandPrefix.js'

// 本插件资源目录
const SELF_RES = path.join(process.cwd(), 'plugins', 'zzz-gacha-full', 'resources', 'resources')
const ZZZ_STYLE = path.join(process.cwd(), 'plugins', 'ZZZ-Plugin', 'resources', 'common', 'style', 'index.css')

function fileUrl(p) {
  try { return pathToFileURL(p).href } catch { return 'file://' + p }
}

// 对齐 ZZZ-Plugin 3.0 的 panelRankQuery：<角色名>排名 / <角色名>排行榜，可带 群内/面板 与页码。
const RANK_REG = commandRegExp("(?:群内?)?(.+?)(?:群内?)?(?:面板)?(?:排名|排行榜?)\\s*(\\d*)$")

export class PanelRank extends plugin {
  constructor() {
    super({
      name: '[zzz-gacha-full]练度群排名（可选）',
      dsc: 'ZZZ-Plugin 3.0 角色排名的可选同款版面；默认关闭，开启后接管同名排名指令',
      event: 'message',
      priority: 55, // 提前于上游默认 70，开启时才能接管排名；关闭时 return false 交回上游
      rule: [
        { reg: RANK_REG, fnc: 'rankView' },
      ],
    })
  }

  async rankView() {
    const pr = getConfig().panelRank || {}
    if (pr.enable !== true) return false // 默认关闭：不回复、不加载契约，3.0 原生排名接管

    const msg = this.e.msg || ''
    const matched = msg.match(RANK_REG)
    if (!matched) return false
    const charName = matched[1]
    const pageNum = Math.max(1, Number(matched[2]) || 1)

    let view
    try {
      view = await buildPanelRank(this.e, charName, pageNum)
    } catch (e) {
      await this.reply(e?.code === 'UPSTREAM_INCOMPATIBLE' ? e.message : `练度排名生成失败：${e.message || e}`)
      return true
    }
    if (view.notFound) return false // 不是角色名（包括上游管理命令）：交回上游
    if (view.empty) {
      await this.reply(view.message)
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
      await this.reply(panelRankText(view))
    }
    return true
  }
}

export default PanelRank
