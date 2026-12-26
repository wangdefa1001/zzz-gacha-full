// 音擎图鉴：%深海访客音擎 / %艾莲专武图鉴 / %艾莲音擎图鉴 / %艾莲专武 / %专武 艾莲 / %音擎 艾莲
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import plugin from '../../../lib/plugins/plugin.js'
import { buildWeaponGuideView } from '../lib/weaponGuideView.js'
import { getConfig } from '../lib/config.js'
import { ensureAssets, beginGuideRender, endGuideRender, withPinnedSnapshot, getAssetStatus } from '../lib/nanokaAssets.js'
import { logPerf, logQuery, perfNow } from '../lib/perf.js'
import { GUIDE_RENDER } from '../lib/renderOptions.js'
import { COMMAND_PREFIX_SOURCE } from '../lib/commandPrefix.js'

function incompleteReply() { return '图鉴资源暂未准备完成，后台仍在准备，请稍后重试（无需重启；可发送 %更新图鉴资源 查看进度）' }

const SELF_RES = path.join(process.cwd(), 'plugins', 'zzz-gacha-full', 'resources', 'resources')
const ZZZ_STYLE = path.join(process.cwd(), 'plugins', 'ZZZ-Plugin', 'resources', 'common', 'style', 'index.css')
const CH = '[\\u4e00-\\u9fa5A-Za-z0-9·&「」-]{1,14}'

function fileUrl(p) {
  try { return pathToFileURL(p).href } catch { return 'file://' + p }
}

// 只捕获明确带「专武 / 音擎」的指令；纯「XX图鉴 / 图鉴 XX」交给角色图鉴处理，
// 角色解析失败时再由 guide.js 兜底按音擎名查，避免每条角色图鉴都先触发一次 weapon.json 请求。
const WEAPON_REG = new RegExp(
  '^' + COMMAND_PREFIX_SOURCE + '(?:' + 
    `(?:专武|音擎)\\s*(?:图鉴)?\\s*(${CH})` +
    `|(${CH})\\s*(?:专武|音擎)(?:图鉴)?` +
    `|图鉴\\s*(?:专武|音擎)\\s*(${CH})` +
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
    const started = perfNow()
    try {
      const cfg = getConfig()
      if (cfg.guide?.enable === false) return false
      const msg = (this.e.msg || '').trim()
      const m = msg.match(WEAPON_REG)
      if (!m) return false
      const query = (m[1] || m[2] || m[3] || '').replace(/(?:专武|音擎)$/, '').trim()
      if (!query) return false
      // 「专武」一定按角色专属音擎解析；「图鉴 专武 XX」同理
      const byChar = /专武/.test(msg) || Boolean(m[3])
      await ensureAssets()
      let view = null
      let err = null
      let tried = false
      await withPinnedSnapshot(async (snap) => {
        if (!snap) return
        try {
          tried = true
          view = await buildWeaponGuideView(query, byChar)
          if (view.error && !byChar) {
            const alt = await buildWeaponGuideView(query, true)
            if (!alt.error) view = alt
          }
        } catch (e) { err = e }
      })
      if (!getAssetStatus().ready) { await this.reply(incompleteReply()); return true }
      if (err) {
        await this.reply(`音擎图鉴生成失败：${err.message || err}`)
        logQuery({ kind: 'weapon', started, error: err })
        return true
      }
      // 非专武类命令解析不出来时静默让位给角色图鉴，仅当未尝试解析。
      if (!view || view.error) {
        if (view?.notFound) { logPerf('guide_dispatch', { kind: 'weapon', outcome: 'yielded', totalMs: perfNow() - started }); return false }
        if (!byChar) {
          if (!tried) return false
          logPerf('guide_dispatch', { kind: 'weapon', outcome: 'unresolved', totalMs: perfNow() - started })
          return false
        }
        await this.reply(view?.error || `未找到「${query}」的专属音擎`)
        logQuery({ kind: 'weapon', started, outcome: 'unresolved' })
        return true
      }

      const zzzStyle = fileUrl(ZZZ_STYLE)
      const guideStyle = fileUrl(path.join(SELF_RES, 'guide.css'))
      const weaponStyle = fileUrl(path.join(SELF_RES, 'weaponGuide.css'))
      const styles = { zzzStyle, guideStyle, weaponStyle }
      const data = Object.assign({}, view, styles, GUIDE_RENDER)
      delete data.diagnostics
      let result
      let error
      let renderMs = 0
      beginGuideRender()
      const renderStart = perfNow()
      try {
        result = await this.e.runtime.render('zzz-gacha-full', 'resources/weaponGuide', data, {
          beforeRender: ({ data }) => Object.assign({}, data, styles),
        })
      } catch (e) {
        error = e
        await this.reply(`音擎图鉴渲染失败：${e.message || e}`)
      } finally { renderMs = perfNow() - renderStart; endGuideRender() }
      logQuery({ kind: 'weapon', buildMs: view.diagnostics?.buildMs, started, renderMs, result, view, error })
      return true
    } catch (e) {
      logQuery({ kind: 'weapon', started, error: e })
      await this.reply(e.code === 'ASSET_NOT_READY' || !getAssetStatus().ready ? incompleteReply() : `音擎图鉴生成失败：${e.message || e}`)
      return true
    }
  }
}

export default WeaponGuide