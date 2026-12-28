// 代理人图鉴：%<角色名>图鉴 / %<角色名>资料 / %<角色名>档案 / %图鉴 <角色名>
// 纯「XX图鉴」在角色解析失败时兜底按音擎名查（如 %深海访客图鉴）
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import plugin from '../../../lib/plugins/plugin.js'
import { buildGuideView } from '../lib/guideView.js'
import { buildWeaponGuideView } from '../lib/weaponGuideView.js'
import { getConfig } from '../lib/config.js'
import { commandRegExp } from '../lib/commandPrefix.js'
import { ensureAssets, beginGuideRender, endGuideRender, withPinnedSnapshot, getAssetStatus } from '../lib/nanokaAssets.js'
import { logQuery, logPerf, perfNow } from '../lib/perf.js'
import { GUIDE_RENDER } from '../lib/renderOptions.js'

const SELF_RES = path.join(process.cwd(), 'plugins', 'zzz-gacha-full', 'resources', 'resources')
const ZZZ_STYLE = path.join(process.cwd(), 'plugins', 'ZZZ-Plugin', 'resources', 'common', 'style', 'index.css')

function fileUrl(p) {
  try { return pathToFileURL(p).href } catch { return 'file://' + p }
}
function incompleteReply() {
  return '图鉴资源暂未准备完成，后台仍在准备，请稍后重试（无需重启；可发送 %更新图鉴资源 查看进度）'
}

const GUIDE_REG = commandRegExp("(?:图鉴\\s*([\\u4e00-\\u9fa5A-Za-z0-9·&「」-]{1,14})|([\\u4e00-\\u9fa5A-Za-z0-9·&「」-]{1,14}?)\\s*(?:图鉴|资料|档案))")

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

  async render(data, tpl, styles, label, started = perfNow()) {
    const renderStart = perfNow()
    const payload = Object.assign({}, data, styles, GUIDE_RENDER)
    delete payload.diagnostics
    const kind = tpl === 'guide' ? 'character' : tpl
    let result, error
    beginGuideRender()
    try {
      result = await this.e.runtime.render('zzz-gacha-full', `resources/${tpl}`, payload, {
        beforeRender: ({ data }) => Object.assign({}, data, styles),
      })
    } catch (e) {
      error = e
      await this.reply(`${label}渲染失败：${e.message || e}`)
    } finally { endGuideRender() }
    logQuery({ kind, buildMs: data.diagnostics?.buildMs, started, renderMs: perfNow() - renderStart, result, view: data, error })
    return true
  }

  async guideView() {
    const started = perfNow()
    try {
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
        await ensureAssets()
        let found = false
        const data = await withPinnedSnapshot(async () => {
          let wv
          try { wv = await buildWeaponGuideView(q, true) } catch { return null }
          if (!wv || wv.error) return null
          found = true
          const weaponStyle = fileUrl(path.join(SELF_RES, 'weaponGuide.css'))
          return { view: wv, styles: { zzzStyle, guideStyle, weaponStyle }, label: '音擎图鉴' }
        })
        if (data) return this.render(data.view, 'weaponGuide', data.styles, data.label, started)
        if (!found && !getAssetStatus().ready) { await this.reply(incompleteReply()); return true }
        return false
      }

      await ensureAssets()
      let dispatch = null
      let viewError = ''
      let viewNotFound = false
      let kind = 'guide'
      await withPinnedSnapshot(async (snap) => {
        if (!snap) return
        let gv = null
        try { gv = await buildGuideView(charName) } catch (e) { viewError = e.message || String(e) }
        if (gv && !gv.error) {
          dispatch = { view: gv, tpl: 'guide', label: '图鉴', styles: { zzzStyle, guideStyle } }
          return
        }
        if (!gv && viewError) return
        // 角色名没匹配上时，兜底按音擎名查（如 %深海访客图鉴 / %图鉴 深海访客）
        let wv = null
        try { wv = await buildWeaponGuideView(charName, false) } catch { /* 回复原角色结果 */ }
        if (wv && !wv.error) {
          kind = 'weapon'
          const weaponStyle = fileUrl(path.join(SELF_RES, 'weaponGuide.css'))
          dispatch = { view: wv, tpl: 'weaponGuide', label: '音擎图鉴', styles: { zzzStyle, guideStyle, weaponStyle } }
        } else if (gv?.error) { viewError = gv.error; viewNotFound = Boolean(gv.notFound) }
      })
      if (dispatch) return this.render(dispatch.view, dispatch.tpl, dispatch.styles, dispatch.label, started)
      if (viewError) {
        if (viewNotFound) { logPerf('guide_dispatch', { kind, outcome: 'yielded', totalMs: perfNow() - started }); return false }
        await this.reply(viewError)
        return true
      }
      if (!getAssetStatus().ready) { await this.reply(incompleteReply()); return true }
      logPerf('guide_dispatch', { kind, outcome: 'unresolved', totalMs: perfNow() - started })
      return false
    } catch (e) {
      logPerf('guide_dispatch', { kind: 'guide', outcome: 'error', errorCode: e.code || 'Error', totalMs: perfNow() - started })
      await this.reply(e.code === 'UPSTREAM_INCOMPATIBLE' ? e.message : (e.code === 'ASSET_NOT_READY' || !getAssetStatus().ready ? incompleteReply() : `图鉴生成失败：${e.message || e}`))
      return true
    }
  }
}

export default Guide