import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { UPSTREAM_SPECS, CAPABILITIES, checkUpstreamModules, assembleCapability, UpstreamContractError, isContractError, checkGachaLogShape, checkPanelAvatarShape, upstreamCompatHint } from '../lib/upstreamContract.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
function goodLoaded() {
  const loaded = {}
  for (const spec of UPSTREAM_SPECS) {
    const ns = {}
    for (const [name, type] of spec.exports) ns[name] = type === 'string' ? '/tmp/gacha-data' : type === 'object' ? {} : () => {}
    loaded[spec.id] = ns
  }
  return loaded
}

test('upstream contract: 完整模块全部通过并按能力隔离', () => {
  const loaded = goodLoaded()
  const check = checkUpstreamModules(loaded)
  assert.equal(check.ok, true)
  assert.deepEqual(check.missing, [])
  for (const cap of Object.keys(CAPABILITIES)) {
    const r = assembleCapability(loaded, cap)
    assert.equal(r.ok, true)
    const expectedTypes = { gacha: ['getGachaLog', 'saveGachaLog', 'SingleGachaLog', 'sleep'], monthly: ['getMonthly', 'getMonthlyCollect', 'NoteUser', 'MysZZZApi', 'getAuthKey'], panelRank: ['getPanelData', 'getUid2QQsMapping', 'isUserRankAllowed', 'ZZZAvatarInfo', 'getSquareAvatar', 'getWeaponImage'], group: ['NoteUser', 'getUid2QQsMapping'], enumerate: ['UserDB', 'NoteUser'], aliases: ['charNameToId', 'charAliasToId'] }
    for (const k of expectedTypes[cap]) assert.equal(typeof r.values[k], 'function', cap + '.' + k)
  }
})

test('upstream contract: 缺导出 / 模块加载失败给出可识别错误且不影响其他能力', () => {
  const loaded = goodLoaded()
  loaded.monthly = { ok: false, error: 'Cannot find module monthly.js' }
  delete loaded.core.getZZZGachaLogByAuthkey
  const check = checkUpstreamModules(loaded)
  assert.equal(check.ok, false)
  assert.ok(check.missing.some((x) => x.includes('monthly')))
  assert.throws(() => assembleCapability(loaded, 'monthly'), (e) => e instanceof UpstreamContractError && e.code === 'UPSTREAM_INCOMPATIBLE' && e.capabilities.includes('monthly') && /契约不兼容/.test(e.message))
  assert.throws(() => assembleCapability(loaded, 'gacha'), (e) => e.code === 'UPSTREAM_INCOMPATIBLE')
  // 图鉴本地路径只需要别名能力：仍可独立组装
  assert.equal(typeof assembleCapability(loaded, 'aliases').values.charNameToId, 'function')
  // 排行需要头部率接口，缺月报不应让排行失败
  assert.equal(assembleCapability(loaded, 'panelRank').ok, true)
  assert.equal(isContractError({ code: 'UPSTREAM_INCOMPATIBLE' }), true)
  assert.match(upstreamCompatHint(['core.getZZZGachaLogByAuthkey']), /抽卡补全|契约/)
})

test('upstream contract: 枚举与面板字段形状校验', () => {
  for (const spec of UPSTREAM_SPECS) {
    if (spec.id === 'consts') { for (const [name] of spec.exports) assert.equal(name in goodLoaded().consts, true) }
  }
  assert.equal(checkGachaLogShape({ 独家频段: [] }).ok, true)
  assert.equal(checkGachaLogShape(null).ok, false)
  assert.equal(checkGachaLogShape({ 独家频段: {} }).ok, false)
  assert.equal(checkGachaLogShape({ 独家频段: [{}], 音擎频段: 'bad' }).ok, false)
  assert.equal(checkPanelAvatarShape({ id: '1191', proficiency_score: 0 }).ok, true)
  assert.equal(checkPanelAvatarShape({ id: '1191', proficiency_score: undefined }).ok, false)
  assert.equal(checkPanelAvatarShape({ id: '1191', proficiency_score: 'oops' }).ok, false)
  assert.equal(checkPanelAvatarShape({ id: '', proficiency_score: 3 }).ok, false)
})

test('upstream contract: 内部调用点显式声明合法能力，无裸 mods() 残留', () => {
  const files = []
  for (const dir of ['apps', 'lib']) for (const f of fs.readdirSync(path.join(root, dir)).filter((x) => x.endsWith('.js'))) files.push(path.join(root, dir, f))
  assert.equal(files.some((f) => fs.readFileSync(f, 'utf8').includes('await mods()')), false)
  const used = new Set()
  for (const f of files) { for (const m of fs.readFileSync(f, 'utf8').matchAll(/await mods\('([a-zA-Z]+)'\)/g)) used.add(m[1]) }
  for (const cap of used) assert.ok(cap in CAPABILITIES || cap === 'all', 'unknown capability ' + cap)
  assert.ok(used.has('gacha') && used.has('monthly') && used.has('panelRank') && used.has('aliases'))
})

test('upstream contract: 新指令也使用统一前缀规则', () => {
  assert.equal(fs.readFileSync(path.join(root, 'apps/status.js'), 'utf8').includes("commandRegExp('(?:zzz)?补全状态')"), true)
  const g = fs.readFileSync(path.join(root, 'apps/gachaFull.js'), 'utf8')
  assert.ok(g.includes("ROLLBACK_LIST_REG = PREFIX + '抽卡回滚$"))
  assert.equal(fs.readFileSync(path.join(root, 'lib/commandPrefix.js'), 'utf8').includes("[#%％/]?"), false)
})
