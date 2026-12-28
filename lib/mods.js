// 惰性加载 ZZZ-Plugin / genshin 的模块（运行时导入，避免插件加载顺序问题）。
// 每次按能力返回对象并校验导出契约；不兼容时抛 UPSTREAM_INCOMPATIBLE，绝不回传半残对象。
// 只用相对路径动态导入，不增加任何 npm 依赖；真实上游路径与导出集中声明在 upstreamContract.js。
import { UPSTREAM_SPECS, assembleCapability, checkUpstreamModules, contractErrorText, isContractError } from './upstreamContract.js'

let _cache = null
const _checks = new Map()

async function loadUpstream() {
  if (_cache) return _cache
  // 大多数模块来自 ZZZ-Plugin/dist；NoteUser/UserDB 来自 genshin 插件（spec.module 给出实际相对路径）。
  const imports = await Promise.allSettled(UPSTREAM_SPECS.map((s) => import(s.module || `../../ZZZ-Plugin/dist/${s.path}`)))
  const loaded = {}
  UPSTREAM_SPECS.forEach((spec, i) => {
    const r = imports[i]
    loaded[spec.id] = r.status === 'fulfilled' ? r.value : { ok: false, error: r.reason?.message || String(r.reason || 'import failed') }
  })
  _cache = loaded
  _checks.clear()
  return loaded
}

/** 需要多个能力（如全部补全）：全部通过的键合并；缺任何一项则抛出第一个能力的错误。 */
export async function mods(capability = 'all') {
  const loaded = await loadUpstream()
  if (capability === 'all') {
    const out = {}
    for (const cap of ['gacha', 'monthly', 'panelRank', 'group', 'enumerate']) Object.assign(out, assembleCapability(loaded, cap).values)
    return out
  }
  return assembleCapability(loaded, capability).values
}

/** 只读自检：返回模块和能力的结构诊断，不抛错、不写文件。结果按当前缓存检查一次。 */
export async function checkUpstream() {
  const loaded = await loadUpstream()
  const check = checkUpstreamModules(loaded)
  const caps = {}
  for (const cap of ['gacha', 'monthly', 'panelRank', 'group', 'enumerate', 'aliases']) {
    try { assembleCapability(loaded, cap); caps[cap] = { ok: true, missing: [] } }
    catch (e) { caps[cap] = { ok: false, code: e.code || 'Error', message: contractErrorText(e) || e.message } }
  }
  const info = { checkedAt: new Date().toISOString(), ok: check.ok, missing: check.missing, moduleErrors: check.moduleErrors, capabilities: caps }
  _checks.set('status', info)
  return info
}

export function getLastUpstreamCheck() { return _checks.get('status') || null }
export function resetUpstreamCacheForTests() { _cache = null; _checks.clear() }

/** 重新导出，让上层指令不必各自从 contract 模块取错误判断。 */
export { isContractError, contractErrorText, checkGachaLogShape, checkPanelAvatarShape, UpstreamContractError } from './upstreamContract.js'
