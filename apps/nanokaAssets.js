import { commandRegExp } from '../lib/commandPrefix.js'
// 图鉴资源手动更新：%更新图鉴资源
import plugin from '../../../lib/plugins/plugin.js'
import { syncAssets, getAssetBases, getActiveSnapshot, getAssetStatus } from '../lib/nanokaAssets.js'
import { clearDataUriCache } from '../lib/nanoka.js'

const REG = commandRegExp("(?:更新|刷新)\\s*(?:图鉴)?\\s*资源")

export class NanokaAssets extends plugin {
  constructor() {
    super({
      name: '[zzz-gacha-full]图鉴资源更新',
      dsc: '后台构建并原子切换图鉴资源，查询不等待下载',
      event: 'message',
      priority: 56,
      rule: [{ reg: REG, fnc: 'update' }],
    })
  }

  async update() {
    const before = getActiveSnapshot()?.revision?.slice(0, 12) || ''
    await this.reply(before ? `正在后台更新图鉴资源，当前仍可使用 ${before}，完成后我会通知你…` : '正在后台准备图鉴资源，首次下载完成前查询会提示稍后再试…')
    try {
      const r = await syncAssets({ force: true })
      if (r.skipped === 'backoff') { await this.reply('图鉴资源此前的更新失败，当前处于短暂重试等待，请稍后再试。'); return true }
      clearDataUriCache()
      if (r.updated) await this.reply(`图鉴资源已更新到 ${(r.revision || '').slice(0, 12)}，发送 %<角色名>图鉴 即可查看`)
      else await this.reply(`图鉴资源已是最新（${(r.revision || '').slice(0, 12)}）`)
    } catch (e) {
      const bases = getAssetBases()
      const has = getAssetStatus().ready
      await this.reply(`图鉴资源更新失败（${e.code || 'ASSET_SYNC_FAILED'}）：${has ? '已继续保留旧版本，可正常查询。' : '本地尚无可用资源，稍后会自动重试，也可再发送本指令。'}\n当前下载线路：${bases.join(' → ')}（可在锅巴面板修改代理）`)
    }
    return true
  }
}

export default NanokaAssets
