// ZZZ-Plugin dist 复用契约：集中声明依赖的模块、导出与关键数据形状，加载失败时给出能力级诊断。
// 这里不修改上游源码；契约版本变化时请同时更新 docs/compatibility.md 并跑真实环境自检。
export const CONTRACT_VERSION = 2

const fn = 'function', obj = 'object'
export const UPSTREAM_SPECS = [
  { id: 'core', path: 'lib/gacha/core.js', exports: [['getZZZGachaLogByAuthkey', fn]] },
  { id: 'consts', path: 'lib/gacha/const.js', exports: [['gacha_type_meta_data', obj], ['gacha_type_meta_data_ck', obj], ['item_type_ck', obj], ['rarity_ck', obj]] },
  { id: 'db', path: 'lib/db.js', exports: [['getGachaLog', fn], ['saveGachaLog', fn], ['getPanelData', fn]] },
  { id: 'model', path: 'model/gacha.js', exports: [['SingleGachaLog', fn]] },
  { id: 'time', path: 'utils/time.js', exports: [['sleep', fn]] },
  { id: 'mysapi', path: 'lib/mysapi.js', exports: [['default', fn]] },
  { id: 'path', path: 'lib/path.js', exports: [['dataPath', 'string']] },
  { id: 'authkey', path: 'lib/authkey.js', exports: [['getAuthKey', fn]] },
  // 这两项来自 genshin 插件（与旧版 mods.js 的实际导入路径一致），不是 ZZZ-Plugin dist。
  { id: 'noteUser', path: 'model/mys/NoteUser.js', module: '../../genshin/model/mys/NoteUser.js', exports: [['default', fn]] },
  { id: 'gjdb', path: 'model/db/index.js', module: '../../genshin/model/db/index.js', exports: [['UserDB', fn]] },
  { id: 'monthly', path: 'lib/monthly.js', exports: [['getMonthly', fn], ['getMonthlyCollect', fn]] },
  { id: 'charConvert', path: 'lib/convert/char.js', exports: [['nameToId', fn], ['aliasToId', fn]] },
  // ZZZ-Plugin 3.0 的角色排名实现：参榜名单、隐藏/权限与期望伤害口径都由它统一负责。
  { id: 'panelRankApi', path: 'lib/panelRank.js', exports: [['getPanelRank', fn]] },
  // 3.0 的 panel rank 行没有 skills；取原始面板后用它规范六项技能等级（含旧存档 skill_type 缺失的兼容顺序）。
  { id: 'skillModel', path: 'model/skill.js', exports: [['skillLevels', fn]] },
]

// capability → 所需内部键（均为 mods() 结果的键）。可选能力仅对其自身消费者强制。
export const CAPABILITIES = {
  gacha: ['getZZZGachaLogByAuthkey', 'gacha_type_meta_data', 'gacha_type_meta_data_ck', 'item_type_ck', 'rarity_ck', 'getGachaLog', 'saveGachaLog', 'SingleGachaLog', 'sleep', 'dataPath'],
  monthly: ['NoteUser', 'getMonthly', 'getMonthlyCollect', 'MysZZZApi', 'getAuthKey'],
  panelRank: ['getPanelRank', 'charNameToId', 'charAliasToId', 'getPanelData', 'skillLevels'],
  group: ['NoteUser'],
  aliases: ['charNameToId', 'charAliasToId'],
  enumerate: ['UserDB', 'NoteUser', 'dataPath'],
}

export const CAPABILITY_LABELS = {
  gacha: '抽卡补全', monthly: '月报账本/统计', panelRank: '练度群排名', group: '群成员映射', enumerate: '全部补全账号枚举', aliases: '角色别名解析',
}

const INTERNAL_KEYS = {
  getZZZGachaLogByAuthkey: ['core', 'getZZZGachaLogByAuthkey'], gacha_type_meta_data: ['consts', 'gacha_type_meta_data'], gacha_type_meta_data_ck: ['consts', 'gacha_type_meta_data_ck'],
  item_type_ck: ['consts', 'item_type_ck'], rarity_ck: ['consts', 'rarity_ck'], getGachaLog: ['db', 'getGachaLog'], saveGachaLog: ['db', 'saveGachaLog'],
  SingleGachaLog: ['model', 'SingleGachaLog'], sleep: ['time', 'sleep'], MysZZZApi: ['mysapi', 'default'], dataPath: ['path', 'dataPath'], getAuthKey: ['authkey', 'getAuthKey'],
  NoteUser: ['noteUser', 'default'], UserDB: ['gjdb', 'UserDB'], getMonthly: ['monthly', 'getMonthly'], getMonthlyCollect: ['monthly', 'getMonthlyCollect'],
  charNameToId: ['charConvert', 'nameToId'], charAliasToId: ['charConvert', 'aliasToId'], getPanelRank: ['panelRankApi', 'getPanelRank'], getPanelData: ['db', 'getPanelData'], skillLevels: ['skillModel', 'skillLevels'],
}

export class UpstreamContractError extends Error {
  constructor(capabilities, missing, message) {
    super(message || ('ZZZ-Plugin 依赖契约不兼容：' + (missing || []).join('；')).slice(0, 600))
    this.name = 'UpstreamContractError'
    this.code = 'UPSTREAM_INCOMPATIBLE'
    this.capabilities = Array.from(capabilities || [])
    this.missing = Array.from(missing || [])
  }
}

export function isContractError(e) { return e?.code === 'UPSTREAM_INCOMPATIBLE' }

export function upstreamCompatHint(missing) {
  const caps = Array.from(new Set((missing || []).map((x) => String(x).split('.')[0])))
  const labels = caps.map((c) => CAPABILITY_LABELS[c] || c).join('、')
  return 'ZZZ-Plugin 依赖契约不兼容' + (labels ? '（影响：' + labels + '）' : '') + '。缺失项：' + ((missing || []).slice(0, 6).join('、') || '未知') + '。请联系维护者核对 docs/compatibility.md 中已验证的 ZZZ-Plugin 版本；其它不依赖该项的功能不受影响。'
}

/** 纯检查：loaded = { specId: moduleNamespace } 或 { specId: { ok:false, error } } */
export function checkUpstreamModules(loaded) {
  const missing = []
  const moduleErrors = []
  for (const spec of UPSTREAM_SPECS) {
    const ns = loaded?.[spec.id]
    if (ns && ns.ok === false) { moduleErrors.push({ spec, error: ns.error || 'import failed' }); missing.push(spec.id + '（模块加载失败）'); continue }
    if (!ns || typeof ns !== 'object') { moduleErrors.push({ spec, error: 'module not loaded' }); missing.push(spec.id + '（模块未加载）'); continue }
    for (const [name, type] of spec.exports) {
      const v = ns[name]
      if (type === 'string' ? typeof v !== 'string' : typeof v !== type) missing.push(spec.id + '.' + name)
    }
  }
  return { ok: missing.length === 0, missing, moduleErrors }
}

/** 按能力构造对象；缺项时抛出带缺失清单和影响范围的错误。 */
export function assembleCapability(loaded, capability) {
  const keys = CAPABILITIES[capability]
  if (!keys) throw new Error('未知上游能力: ' + capability)
  const check = checkUpstreamModules(loaded)
  const missing = []
  const values = {}
  for (const key of keys) {
    const [specId, exportName] = INTERNAL_KEYS[key] || []
    if (!specId) { missing.push(capability + '.' + key); continue }
    const spec = UPSTREAM_SPECS.find((s) => s.id === specId)
    if (!spec) { missing.push(capability + '.' + key); continue }
    const ns = loaded[specId]
    const exported = ns && ns.ok !== false ? ns[exportName] : undefined
    const type = spec.exports.find(([n]) => n === exportName)?.[1]
    const valid = type === 'string' ? typeof exported === 'string' : typeof exported === type
    if (!valid) { missing.push(spec.id + '.' + exportName); continue }
    values[key] = exported
  }
  // dataPath 是 getter，保留动态读取
  if (values.dataPath !== undefined && typeof loaded.path?.dataPath === 'string') {
    const holder = loaded.path
    delete values.dataPath
    Object.defineProperty(values, 'dataPath', { enumerable: true, get() { return holder.dataPath } })
  }
  if (missing.length) throw new UpstreamContractError([capability], missing, upstreamCompatHint(missing.map((x) => capability + ':' + x)))
  return { ok: true, capability, values, check }
}

/** 抽卡 JSON 形状：必须是普通对象，值为数组。 */
export function checkGachaLogShape(log) {
  if (!log || typeof log !== 'object' || Array.isArray(log)) return { ok: false, reason: '抽卡记录不是 { 卡池: 数组 } 对象' }
  for (const [pool, arr] of Object.entries(log)) { if (!Array.isArray(arr)) return { ok: false, reason: '卡池「' + pool + '」的记录不是数组' } }
  return { ok: true }
}

/** 面板的关键字段：至少有一个可用的练度分，并保留基本身份字段。 */
export function checkPanelAvatarShape(avatar) {
  if (!avatar || typeof avatar !== 'object') return { ok: false, reason: '面板对象为空' }
  const score = avatar.proficiency_score
  if (score === undefined || score === null || score === '' || !Number.isFinite(Number(score))) return { ok: false, reason: '面板缺少有效 proficiency_score' }
  if (avatar.id === undefined || avatar.id === null || avatar.id === '') return { ok: false, reason: '面板缺少角色 id' }
  return { ok: true }
}


/** ZZZ-Plugin 3.0 getPanelRank 的返回结构：模板直接用这些字段，缺字段时尽早给出契约诊断。 */
export function checkPanelRankShape(view) {
  if (!view || typeof view !== 'object' || Array.isArray(view)) return { ok: false, reason: 'getPanelRank 没有返回排名对象' }
  for (const k of ['total', 'mine', 'page', 'pages']) {
    if (!Number.isFinite(Number(view[k]))) return { ok: false, reason: 'getPanelRank 缺少数值字段 ' + k }
  }
  if (!Array.isArray(view.list)) return { ok: false, reason: 'getPanelRank 缺少 list 数组' }
  if (!view.list.length) return { ok: false, reason: 'getPanelRank 的 list 为空' }
  for (const row of view.list) {
    if (!row || typeof row !== 'object') return { ok: false, reason: 'getPanelRank 行不是对象' }
    if (row.position === undefined || row.position === null) return { ok: false, reason: '排名行缺少 position' }
    if (row.uid === undefined || row.uid === null || !row.nickname) return { ok: false, reason: '排名行缺少 uid/nickname' }
    if (row.value === undefined || row.value === null || row.percentage === undefined) return { ok: false, reason: '排名行缺少 value/percentage' }
    if (!Number.isFinite(Number(row.score))) return { ok: false, reason: '排名行 score 不是数值' }
  }
  return { ok: true }
}
export function contractErrorText(e) { return isContractError(e) ? e.message : '' }
