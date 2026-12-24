// 图鉴资源包手动更新：%更新图鉴资源
import plugin from '../../../lib/plugins/plugin.js'
import { syncAssets, getAssetBases } from '../lib/nanokaAssets.js'

const REG = /^[#%％/]?(?:zzz|ZZZ|绝区零|绝区)?(?:更新|刷新)\s*(?:图鉴)?\s*资源$/

export class NanokaAssets extends plugin {
  constructor() {
    super({
      name: '[zzz-gacha-full]图鉴资源更新',
      dsc: '从国内加速源更新图鉴数据包（无需手动放缓存）',
      event: 'message',
      priority: 56,
      rule: [{ reg: REG, fnc: 'update' }],
    })
  }

  async update() {
    await this.reply('正在更新图鉴资源，请稍候…')
    try {
      const r = await syncAssets({ force: true })
      await this.reply(r.updated
        ? `图鉴资源已更新到 ${r.version}，发送 %<角色名>图鉴 即可查看`
        : `图鉴资源已是最新版本（${r.version}）`)
    } catch (e) {
      const bases = getAssetBases()
      await this.reply(`图鉴资源更新失败：${e?.stderr?.toString?.().trim() || e.message || e}\n当前下载线路：${bases.join(' → ')}（可在锅巴面板修改代理）`)
    }
    return true
  }
}

export default NanokaAssets
