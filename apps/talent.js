// 代理人天赋 / 命座：%<角色名>天赋|技能|命座|影画 、%天赋|命座 <角色名>
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import plugin from '../../../lib/plugins/plugin.js'
import { buildTalentView, buildMindscapeView } from '../lib/talentView.js'
import { getConfig } from '../lib/config.js'

const SELF_RES = path.join(process.cwd(), 'plugins', 'zzz-gacha-full', 'resources', 'resources')
const ZZZ_STYLE = path.join(process.cwd(), 'plugins', 'ZZZ-Plugin', 'resources', 'common', 'style', 'index.css')

function fileUrl(p) {
  try { return pathToFileURL(p).href } catch { return 'file://' + p }
}

const TALENT_REG = /^[#%％/]?(?:zzz|ZZZ|绝区零|绝区)?(?:(?:天赋|技能倍率|技能|命座|影画)\s*([\u4e00-\u9fa5A-Za-z0-9·]{1,12})|([\u4e00-\u9fa5A-Za-z0-9·]{1,12}?)(?:天赋|技能倍率|技能|命座|影画))$/

export class Talent extends plugin {
  constructor() {
    super({
      name: '[zzz-gacha-full]代理人天赋与命座',
      dsc: '绝区零代理人技能与倍率 / 意象影画（资料来源 Nanoka）',
      event: 'message',
      priority: 55,
      rule: [
        { reg: TALENT_REG, fnc: 'talentView' },
      ],
    })
  }

  async talentView() {
    const cfg = getConfig()
    if (cfg.guide?.enable === false) return false

    const msg = (this.e.msg || '').trim()
    const m = msg.match(TALENT_REG)
    if (!m) return false
    const charName = m[1] || m[2]
    if (!charName) return false
    const isMind = /命座|影画/.test(msg)

    let view
    try {
      view = await (isMind ? buildMindscapeView(charName) : buildTalentView(charName))
    } catch (e) {
      await this.reply(`生成失败：${e.message || e}`)
      return true
    }
    if (view.error) {
      await this.reply(view.error)
      return true
    }

    const zzzStyle = fileUrl(ZZZ_STYLE)
    const talentStyle = fileUrl(path.join(SELF_RES, 'talent.css'))
    const data = Object.assign({}, view, { zzzStyle, talentStyle })
    try {
      await this.e.runtime.render('zzz-gacha-full', `resources/${isMind ? 'mindscape' : 'talent'}`, data, {
        beforeRender: ({ data }) => Object.assign({}, data, { zzzStyle, talentStyle }),
      })
    } catch (e) {
      await this.reply(`渲染失败：${e.message || e}`)
    }
    return true
  }
}

export default Talent
