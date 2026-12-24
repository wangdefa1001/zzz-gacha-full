// 代理人图鉴：%<角色名>图鉴 / %<角色名>资料 / %<角色名>档案 / %图鉴 <角色名>
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import plugin from '../../../lib/plugins/plugin.js'
import { buildGuideView } from '../lib/guideView.js'
import { getConfig } from '../lib/config.js'

const SELF_RES = path.join(process.cwd(), 'plugins', 'zzz-gacha-full', 'resources', 'resources')
const ZZZ_STYLE = path.join(process.cwd(), 'plugins', 'ZZZ-Plugin', 'resources', 'common', 'style', 'index.css')

function fileUrl(p) {
  try { return pathToFileURL(p).href } catch { return 'file://' + p }
}

const GUIDE_REG = /^[#%％/]?(?:zzz|ZZZ|绝区零|绝区)?(?:图鉴\s*([\u4e00-\u9fa5A-Za-z0-9·&「」-]{1,14})|([\u4e00-\u9fa5A-Za-z0-9·&「」-]{1,14}?)\s*(?:图鉴|资料|档案))$/

export class Guide extends plugin {
  constructor() {
    super({
      name: '[zzz-gacha-full]代理人图鉴',
      dsc: '绝区零代理人一图流图鉴（资料来源 Nanoka）',
      event: 'message',
      priority: 55,
      rule: [
        { reg: GUIDE_REG, fnc: 'guideView' },
      ],
    })
  }

  async guideView() {
    const cfg = getConfig()
    if (cfg.guide?.enable === false) return false

    const m = (this.e.msg || '').match(GUIDE_REG)
    if (!m) return false
    const charName = m[1] || m[2]
    if (!charName || /专武|音擎/.test(charName)) return false

    let view
    try {
      view = await buildGuideView(charName)
    } catch (e) {
      await this.reply(`图鉴生成失败：${e.message || e}`)
      return true
    }
    if (view.error) {
      await this.reply(view.error)
      return true
    }

    const zzzStyle = fileUrl(ZZZ_STYLE)
    const guideStyle = fileUrl(path.join(SELF_RES, 'guide.css'))
    const data = Object.assign({}, view, { zzzStyle, guideStyle })
    try {
      await this.e.runtime.render('zzz-gacha-full', 'resources/guide', data, {
        beforeRender: ({ data }) => Object.assign({}, data, { zzzStyle, guideStyle }),
      })
    } catch (e) {
      await this.reply(`图鉴渲染失败：${e.message || e}`)
    }
    return true
  }
}

export default Guide
