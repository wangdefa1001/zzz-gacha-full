import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkUpstream } from './lib/mods.js'

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'apps')
const appFiles = fs.readdirSync(appDir).filter(f => f.endsWith('.js'))
const ret = appFiles.map(f => import(pathToFileURL(path.join(appDir, f)).href))
const settled = await Promise.allSettled(ret)

const apps = {}
for (let i = 0; i < appFiles.length; i++) {
  const name = appFiles[i].replace(/\.js$/, '')
  if (settled[i].status !== 'fulfilled') {
    logger.error(`[zzz-gacha-full] 载入 ${logger.red(name)} 失败：`)
    logger.error(settled[i].reason)
    continue
  }
  apps[name] = settled[i].value[Object.keys(settled[i].value)[0]]
}

logger.info('------------------------')
logger.info('zzz-gacha-full 已加载（%抽卡补全 / 主人级 %全部抽卡补全 / %菲林→菲林账本·收入统计 / %<角色名>图鉴·天赋·命座 / %<音擎名|角色名专武>图鉴 / %更新图鉴资源）')
export { apps }

// 上游契约启动自检：只读日志，绝不阻塞或使本插件加载失败。
void (async () => {
  try {
    const info = await checkUpstream()
    if (info.ok) logger.info('[zzz-gacha-full] ZZZ-Plugin 上游契约自检通过（' + Object.keys(info.capabilities).length + ' 项能力）')
    else {
      const bad = Object.entries(info.capabilities).filter(([, v]) => !v.ok)
      logger.warn('[zzz-gacha-full] ZZZ-Plugin 上游契约自检发现 ' + bad.length + ' 项不兼容，相关功能会给出降级提示；发送 %zzz补全状态 查看详情（docs/compatibility.md）。')
      for (const [cap, v] of bad) logger.warn('[zzz-gacha-full] 上游契约缺失 [' + cap + ']：' + String(v.message || '').slice(0, 300))
    }
  } catch (e) { logger.warn('[zzz-gacha-full] 上游契约自检异常（不影响插件加载）：' + (e?.code || e?.name || 'Error')) }
})()
