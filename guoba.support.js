// 锅巴面板（guoba-plugin-next）适配：把本插件注册为 ZZZ-Plugin 的扩展插件，
// 在锅巴「插件配置」里提供开关，控制是否劫持 ZZZ 的月报指令（账本 / 统计）。
import path from 'node:path'
import { getConfig, setConfig, PLUGIN_DIR } from './lib/config.js'

const ICON = path.join(PLUGIN_DIR, 'resources', 'common', 'logo.svg')

/**
 * 锅巴面板约定：插件根目录导出 supportGuoba() 即可被扫描注册。
 * 详见 guoba-plugin-next/server/service/interface/IPluginService.js
 */
export function supportGuoba() {
  return {
    pluginInfo: {
      name: 'zzz-gacha-full',
      title: '绝区零插件扩展',
      author: '@wangdefa1001',
      authorLink: 'https://github.com/wangdefa1001',
      link: 'https://github.com/wangdefa1001/zzz-gacha-full',
      isV3: true,
      isV2: false,
      description: 'ZZZ-Plugin 的扩展插件：补齐全量抽卡记录、菲林账本/收入统计深色面板。可通过下方开关控制是否劫持 ZZZ 原月报指令（关闭后恢复原插件行为）。',
      icon: 'bi:patch-check',
      iconColor: '#ffd24a',
      iconPath: ICON,
    },
    configInfo: {
      schemas: [
        {
          component: 'SOFT_GROUP_BEGIN',
          label: '劫持开关（ZZZ 月报指令）',
        },
        {
          field: 'hijack.ledger',
          label: '劫持账本',
          bottomHelpMessage: '开启后 %菲林 / %月报 / %收入 / %菲林9月 等指令显示本插件的「菲林账本」面板；关闭则恢复 ZZZ-Plugin 原月报。修改后无需重启，即时生效。',
          component: 'Switch',
        },
        {
          field: 'hijack.collect',
          label: '劫持统计',
          bottomHelpMessage: '开启后 %菲林统计 / %月报统计 / %收入统计 等指令显示本插件的「收入统计」面板；关闭则恢复 ZZZ-Plugin 原统计。修改后无需重启，即时生效。',
          component: 'Switch',
        },
        {
          component: 'SOFT_GROUP_BEGIN',
          label: '练度群排名（ZZZ 未覆盖）',
        },
        {
          field: 'panelRank.enable',
          label: '启用练度群排名',
          bottomHelpMessage: '开启后可用 %艾莲排名 / %艾莲排行榜 / %艾莲综合榜 查询群内角色练度排行。数据来自群友 %更新面板 后的本地缓存，不额外请求米游社。',
          component: 'Switch',
        },
        {
          field: 'panelRank.maxDisplay',
          label: '每页显示人数',
          bottomHelpMessage: '群排名每页显示的人数，范围 1~15。',
          component: 'InputNumber',
          required: true,
          componentProps: { min: 1, max: 15, placeholder: '请输入数字' },
        },
        {
          component: 'SOFT_GROUP_BEGIN',
          label: '代理人图鉴（ZZZ 未覆盖）',
        },
        {
          field: 'guide.enable',
          label: '启用代理人图鉴',
          bottomHelpMessage: '开启后可用 %艾莲图鉴 / %艾莲天赋 / %艾莲命座 / %艾莲专武图鉴 查看一图流角色资料、技能与倍率、意象影画、音擎图鉴。资源包放在本地 data/nanoka。',
          component: 'Switch',
        },
        {
          component: 'SOFT_GROUP_BEGIN',
          label: '图鉴资源包（自动更新 / 代理）',
        },
        {
          field: 'guide.autoUpdateAssets',
          label: '自动更新图鉴资源',
          bottomHelpMessage: '开启后，机器人启动后与查询新角色时会自动检查 assets 分支版本；游戏出新版本、新角色后自动下载新资源包（约 13MB，国内代理约 7~10 秒），无需手动放缓存或改插件。关闭后仅 %更新图鉴资源 手动更新。',
          component: 'Switch',
        },
        {
          field: 'guide.assetProxy',
          label: '资源包下载代理',
          bottomHelpMessage: '图鉴资源包 GitHub 下载的代理前缀，默认 https://ghproxy.mihomo.me/。支持填多个代理，用英文逗号或换行分隔，按顺序尝试，失败自动回退 GitHub 直连；留空则直接走 GitHub。改完发 %更新图鉴资源 立即生效。',
          component: 'Input',
          componentProps: { placeholder: 'https://ghproxy.mihomo.me/' },
        },
      ],
      // 锅巴读取：返回嵌套对象，与 schema field 的点分路径对应
      getConfigData() {
        return getConfig()
      },
      // 锅巴保存：收到扁平格式 { 'hijack.ledger': false, ... }，写入 config.json
      setConfigData(data, { Result }) {
        try {
          setConfig(data)
          return Result.ok({}, '保存成功，已即时生效~')
        } catch (e) {
          return Result.error('保存失败：' + (e.message || e))
        }
      },
    },
  }
}

export default supportGuoba
