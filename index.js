import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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
