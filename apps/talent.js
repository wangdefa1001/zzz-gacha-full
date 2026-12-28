// 代理人天赋 / 命座：%<角色名>天赋|技能倍率|技能|命座|影画 、%天赋|命座 <角色名>
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import plugin from '../../../lib/plugins/plugin.js'
import { buildTalentView, buildMindscapeView } from '../lib/talentView.js'
import { getConfig } from '../lib/config.js'
import { commandRegExp } from '../lib/commandPrefix.js'
import { ensureAssets, beginGuideRender, endGuideRender, withPinnedSnapshot, getAssetStatus } from '../lib/nanokaAssets.js'
import { logPerf, logQuery, perfNow } from '../lib/perf.js'
import { GUIDE_RENDER } from '../lib/renderOptions.js'

const SELF_RES = path.join(process.cwd(), 'plugins', 'zzz-gacha-full', 'resources', 'resources')
const ZZZ_STYLE = path.join(process.cwd(), 'plugins', 'ZZZ-Plugin', 'resources', 'common', 'style', 'index.css')

function fileUrl(p) {
  try { return pathToFileURL(p).href } catch { return 'file://' + p }
}

// 天赋 / 技能倍率 / 技能 一类，命座 / 影画 一类，各自独立规则
const TALENT_REG = commandRegExp("(?:(?:天赋|技能倍率|技能)\\s*([\\u4e00-\\u9fa5A-Za-z0-9·&「」-]{1,14})|([\\u4e00-\\u9fa5A-Za-z0-9·&「」-]{1,14}?)\\s*(?:天赋|技能倍率|技能))")
const MINDSCAPE_REG = commandRegExp("(?:(?:命座|影画)\\s*([\\u4e00-\\u9fa5A-Za-z0-9·&「」-]{1,14})|([\\u4e00-\\u9fa5A-Za-z0-9·&「」-]{1,14}?)\\s*(?:命座|影画))")

export class Talent extends plugin {
  constructor() {
    super({
      name: '[zzz-gacha-full]代理人天赋与命座',
      dsc: '绝区零代理人技能与倍率 / 意象影画（资料来源 Nanoka）',
      event: 'message',
      priority: 55,
      rule: [
        { reg: TALENT_REG, fnc: 'talentView' },
        { reg: MINDSCAPE_REG, fnc: 'mindscapeView' },
      ],
    })
  }

  async render(charName, builder, tpl, started = perfNow()) {
    let renderMs = 0
    const kind = tpl === 'mindscape' ? 'mindscape' : 'talent'
    await ensureAssets()
    let view = null
    let err = null
    let code = ''
    await withPinnedSnapshot(async (snap) => {
      if (!snap) return
      try { view = await builder(charName) } catch (e) { err = e; code = e.code || 'Error' }
    })
    if (!view) {
      const notReady = !getAssetStatus().ready
      await this.reply(notReady ? '图鉴资源暂未准备完成，后台仍在准备，请稍后重试（无需重启）' : (isContractError(err) ? err.message : `生成失败：${err?.message || '图鉴视图不可用'}`))
      logQuery({ kind, started, error: { code: code || 'ASSET_NOT_READY' } })
      return true
    }
    if (view.error) {
      logQuery({ kind, started, outcome: 'unresolved' })
      if (view.notFound) { logPerf('guide_dispatch', { kind, outcome: 'yielded', totalMs: perfNow() - started }); return false }
      await this.reply(view.error)
      return true
    }
    const zzzStyle = fileUrl(ZZZ_STYLE)
    const talentStyle = fileUrl(path.join(SELF_RES, 'talent.css'))
    const mindscapeStyle = fileUrl(path.join(SELF_RES, 'mindscape.css'))
    const styles = { zzzStyle, talentStyle, mindscapeStyle }
    const data = Object.assign({}, view, styles, GUIDE_RENDER)
    delete data.diagnostics
    let result, error
    beginGuideRender()
    const renderStart = perfNow()
    try {
      result = await this.e.runtime.render('zzz-gacha-full', `resources/${tpl}`, data, {
        beforeRender: ({ data }) => Object.assign({}, data, styles),
      })
    } catch (e) {
      error = e
      await this.reply(`渲染失败：${e.message || e}`)
    } finally {
      renderMs = perfNow() - renderStart
      endGuideRender()
    }
    logQuery({ kind, buildMs: view.diagnostics?.buildMs, started, renderMs, result, view, error })
    return true
  }

  async talentView() {
    const started = perfNow()
    const cfg = getConfig()
    if (cfg.guide?.enable === false) return false
    const m = (this.e.msg || '').trim().match(TALENT_REG)
    if (!m) return false
    const charName = m[1] || m[2]
    if (!charName) return false
    return this.render(charName, buildTalentView, 'talent', started)
  }

  async mindscapeView() {
    const started = perfNow()
    const cfg = getConfig()
    if (cfg.guide?.enable === false) return false
    const m = (this.e.msg || '').trim().match(MINDSCAPE_REG)
    if (!m) return false
    const charName = m[1] || m[2]
    if (!charName) return false
    return this.render(charName, buildMindscapeView, 'mindscape', started)
  }
}

export default Talent