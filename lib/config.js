// 插件自有配置：不依赖 ZZZ-Plugin 的 settings，保持本插件为独立扩展插件。
// 配置文件放插件根目录 config/config.json（不纳入 git，避免 git pull 冲突）；
// 首次读取时若文件不存在，使用内置默认值。锅巴面板与运行时读写同一份文件。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CONFIG_FILE = path.join(PLUGIN_DIR, 'config', 'config.json')

// 默认配置（结构需与 guoba.support.js 的 schema field 对应）
// 目前只开放两个劫持开关，其余显示项保持固定，后续需要再扩展。
export const DEFAULT_CONFIG = {
  hijack: {
    ledger: true,   // 劫持账本：%菲林 / %月报 / %收入 / %菲林9月 等
    collect: true,  // 劫持统计：%菲林统计 / %月报统计 / %收入统计 等
  },
  panelRank: {
    enable: true,       // 练度群排名：%<角色名>排名 / %最强<角色名>
    maxDisplay: 15,     // 每页显示人数（1~15）
  },
  guide: {
    enable: true,       // 代理人资料：%<角色名>图鉴 / 天赋 / 命座
    autoUpdateAssets: true, // 自动检查并同步图鉴资源（只取新增/变化文件）
    assetProxy: 'https://ghproxy.mihomo.me/', // 图鉴资源下载代理前缀，空串=直连；支持多个代理用逗号/换行分隔
  },
}

/** 按点分路径取值，如 get('hijack.ledger') */
function getPath(obj, keyPath) {
  let cur = obj
  for (const k of String(keyPath || '').split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = cur[k]
  }
  return cur
}

/** 按点分路径赋值，如 setPath(cfg, 'hijack.ledger', false) */
function setPath(obj, keyPath, value) {
  const keys = String(keyPath || '').split('.')
  let cur = obj
  for (let i = 0; i < keys.length - 1; i++) {
    if (!cur[keys[i]] || typeof cur[keys[i]] !== 'object') cur[keys[i]] = {}
    cur = cur[keys[i]]
  }
  cur[keys[keys.length - 1]] = value
}

/** 深合并默认值（只补齐缺失字段，不覆盖用户已保存的值） */
function withDefaults(cfg) {
  const out = {}
  for (const [k, v] of Object.entries(DEFAULT_CONFIG)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = { ...v, ...(cfg[k] && typeof cfg[k] === 'object' ? cfg[k] : {}) }
    } else {
      out[k] = cfg[k] !== undefined ? cfg[k] : v
    }
  }
  // 保留配置文件里额外的自定义键
  for (const [k, v] of Object.entries(cfg || {})) if (!(k in out)) out[k] = v
  return out
}

/** 读取完整配置（每次读文件，保证锅巴面板改动即时生效） */
export function getConfig() {
  let cfg = {}
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {}
    }
  } catch { cfg = {} }
  return withDefaults(cfg)
}

/** 读取单个配置项 */
export function get(keyPath) {
  return getPath(getConfig(), keyPath)
}

/** 写入配置：data 为扁平格式 { 'hijack.ledger': false, ... } 或嵌套对象 */
export function setConfig(data) {
  const cfg = getConfig()
  for (const [keyPath, value] of Object.entries(data || {})) {
    if (keyPath.includes('.')) setPath(cfg, keyPath, value)
    else cfg[keyPath] = value
  }
  const merged = withDefaults(cfg)
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(merged, null, 2), 'utf8')
  return merged
}

/** 恢复默认配置 */
export function resetConfig() {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(DEFAULT_CONFIG, null, 2), 'utf8')
  return getConfig()
}

export { CONFIG_FILE, PLUGIN_DIR }
