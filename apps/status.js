// 主人级只读状态自检：%zzz补全状态 / %补全状态
import fs from 'node:fs'
import path from 'node:path'
import plugin from '../../../lib/plugins/plugin.js'
import { getConfig, PLUGIN_DIR } from '../lib/config.js'
import { getAssetBases, getAssetStatus, getActiveSnapshot } from '../lib/nanokaAssets.js'
import { checkUpstream } from '../lib/mods.js'
import { probeAssetBases, formatStatusReport } from '../lib/diagnostics.js'
import { commandRegExp } from '../lib/commandPrefix.js'

const STATUS_REG = commandRegExp('(?:zzz)?补全状态')
const PROBE_TIMEOUT = 3000

export class CompletionStatus extends plugin {
  constructor() {
    super({
      name: '[zzz-gacha-full]状态自检',
      dsc: '输出 ZZZ-Plugin 契约、功能开关与图鉴资源/线路状态（仅主人）',
      event: 'message',
      priority: 54,
      rule: [{ reg: STATUS_REG, fnc: 'status' }],
    })
  }

  async status() {
    if (!this.e?.isMaster) { await this.reply('该指令仅限主人使用'); return true }
    try {
      let pkg = {}
      try { pkg = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'package.json'), 'utf8')) } catch { /* optional */ }
      const nodeMajor = Number(String(process.version).replace(/^v/, '').split('.')[0]) || 0
      const engine = pkg.engines?.node || '>=20'
      const minMajor = Number(String(engine).replace(/^[^0-9]*/, '').split('.')[0]) || 20
      let upstream = null
      try { upstream = await checkUpstream() } catch (e) { upstream = { checkedAt: new Date().toISOString(), ok: false, missing: ['自检异常: ' + (e.code || e.name || 'Error')], capabilities: {} } }
      const cfg = getConfig()
      const st = getAssetStatus()
      const snap = getActiveSnapshot()
      const bases = getAssetBases()
      const probes = await probeAssetBases({ bases, timeoutMs: PROBE_TIMEOUT, localRevision: st.revision || '', fetchImpl: globalThis.fetch })
      const text = formatStatusReport({ packageInfo: pkg, nodeVersion: process.version, nodeOk: nodeMajor >= minMajor, enginesNode: engine, upstream, config: cfg, asset: { ready: st.ready, revision: st.revision, legacy: st.legacy, preparing: st.preparing, lastError: st.lastError, failures: st.failures, retryAt: st.retryAt, schema: snap?.manifest?.schema ?? snap?.schema }, probes })
      await this.reply(text)
    } catch (e) {
      await this.reply('状态自检失败：' + (e?.message || e))
    }
    return true
  }
}

export default CompletionStatus
