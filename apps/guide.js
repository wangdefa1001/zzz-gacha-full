// 代理人图鉴：%<角色名>图鉴 / %<角色名>资料 / %<角色名>档案 / %图鉴 <角色名>
// 纯「XX图鉴」在角色解析失败时兜底按音擎名查（如 %深海访客图鉴）
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import plugin from '../../../lib/plugins/plugin.js'
import { buildGuideView } from '../lib/guideView.js'
import { buildWeaponGuideView } from '../lib/weaponGuideView.js'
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

  async render(data, tpl, styles, label) {
    const payload = Object.assign({}, data, styles)
    try {
      await this.e.runtime.render('zzz-gacha-full', `resources/${tpl}`, payload, {
        beforeRender: ({ data }) => Object.assign({}, data, styles),
      })
    } catch (e) {
      await this.reply(`${label}渲染失败：${e.message || e}`)
    }
    return true
  }

  async guideView() {
    const cfg = getConfig()
    if (cfg.guide?.enable === false) return false

    const m = (this.e.msg || '').match(GUIDE_REG)
    if (!m) return false
    const charName = m[1] || m[2]
    if (!charName) return false
    const zzzStyle = fileUrl(ZZZ_STYLE)
    const guideStyle = fileUrl(path.join(SELF_RES, 'guide.css'))
    // 兼容「%图鉴 艾莲专武」这类后置写法
    if (/专武|音擎/.test(charName)) {
      const q = charName.replace(/(?:专武|音擎)/g, '').trim()
      if (!q) return false
      try {
        const wv = await buildWeaponGuideView(q, true)
        if (!wv.error) {
          const weaponStyle = fileUrl(path.join(SELF_RES, 'weaponGuide.css'))
          return this.render(wv, 'weaponGuide', { zzzStyle, guideStyle, weaponStyle }, '音擎图鉴')
        }
      } catch { /* 忽略 */ }
      return false
    }

    let view
    try {
      view = await buildGuideView(charName)
    } catch (e) {
      await this.reply(`图鉴生成失败：${e.message || e}`)
      return true
    }
    if (view.error) {
      // 角色没匹配上时兜底按音擎名查（如 %深海访客图鉴 / %图鉴 深海访客）
      try {
        const wv = await buildWeaponGuideView(charName, false)
        if (!wv.error) {
          const weaponStyle = fileUrl(path.join(SELF_RES, 'weaponGuide.css'))
          return this.render(wv, 'weaponGuide', { zzzStyle, guideStyle, weaponStyle }, '音擎图鉴')
        }
      } catch { /* 忽略，回复原角色错误 */ }
      await this.reply(view.error)
      return true
    }
    return this.render(view, 'guide', { zzzStyle, guideStyle }, '图鉴')
  }
}

export default Guide
