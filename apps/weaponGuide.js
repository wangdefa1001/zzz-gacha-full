// 音擎图鉴：%深海访客图鉴 / %图鉴 深海访客 / %艾莲专武图鉴 / %艾莲专武 / %专武 艾莲
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import plugin from '../../../lib/plugins/plugin.js'
import { buildWeaponGuideView } from '../lib/weaponGuideView.js'
import { getConfig } from '../lib/config.js'

const SELF_RES = path.join(process.cwd(), 'plugins', 'zzz-gacha-full', 'resources', 'resources')
const ZZZ_STYLE = path.join(process.cwd(), 'plugins', 'ZZZ-Plugin', 'resources', 'common', 'style', 'index.css')
const CH = '[\\u4e00-\\u9fa5A-Za-z0-9·&「」-]{1,14}'

function fileUrl(p) {
  try { return pathToFileURL(p).href } catch { return 'file://' + p }
}

// 先于角色图鉴（priority 55）执行，捕获「专武 / 音擎」类与「音擎名 + 图鉴」类指令
const WEAPON_REG = new RegExp(
  '^[#%％/]?(?:zzz|ZZZ|绝区零|绝区)?(?:' +
    `(?:专武|音擎)\\s*(?:图鉴)?\\s*(${CH})` +
    `|(${CH}?)\\s*(?:专武|音擎)(?:图鉴)?` +
    `|(${CH}?)\\s*(?:图鉴|音擎)` +
    `|图鉴\\s*(${CH})` +
  ')$'
)

export class WeaponGuide extends plugin {
  constructor() {
    super({
      name: '[zzz-gacha-full]代理人音擎图鉴',
      dsc: '绝区零代理人音擎一图流图鉴（资料来源 Nanoka）',
      event: 'message',
      priority: 54,
      rule: [
        { reg: WEAPON_REG, fnc: 'weaponView' },
      ],
    })
  }

  async weaponView() {
    const cfg = getConfig()
    if (cfg.guide?.enable === false) return false

    const msg = (this.e.msg || '').trim()
    const m = msg.match(WEAPON_REG)
    if (!m) return false
    const prefix = /^[#%％/]?(?:zzz|ZZZ|绝区零|绝区)?(专武|音擎|图鉴)/.exec(msg)?.[1] || ''
    const query = (m[1] || m[2] || m[3] || m[4] || '').replace(/(?:专武|音擎)$/, '').trim()
    if (!query) return false
    const byChar = Boolean(m[2]) || prefix === '专武' || /专武|音擎/.test(query)

    let view
    try {
      view = await buildWeaponGuideView(query, byChar)
      if (view.error && !byChar && prefix === '音擎') {
        const alt = await buildWeaponGuideView(query, true)
        if (!alt.error) view = alt
      }
    } catch (e) {
      await this.reply(`音擎图鉴生成失败：${e.message || e}`)
      return true
    }
    // 非专武类命令解析不出来时静默让位给角色图鉴
    if (view.error) {
      if (!byChar) return false
      await this.reply(view.error)
      return true
    }

    const zzzStyle = fileUrl(ZZZ_STYLE)
    const guideStyle = fileUrl(path.join(SELF_RES, 'guide.css'))
    const weaponStyle = fileUrl(path.join(SELF_RES, 'weaponGuide.css'))
    const data = Object.assign({}, view, { zzzStyle, guideStyle, weaponStyle })
    try {
      await this.e.runtime.render('zzz-gacha-full', 'resources/weaponGuide', data, {
        beforeRender: ({ data }) => Object.assign({}, data, { zzzStyle, guideStyle, weaponStyle }),
      })
    } catch (e) {
      await this.reply(`音擎图鉴渲染失败：${e.message || e}`)
    }
    return true
  }
}

export default WeaponGuide
