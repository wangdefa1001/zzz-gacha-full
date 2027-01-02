import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_CONFIG } from '../lib/config.js'
import { buildPanelRank, panelRankText, addPanelSkills, skillLevelsFor, SKILL_LABELS } from '../lib/panelRank.js'
import { commandRegExp, COMMAND_PREFIX_SOURCE } from '../lib/commandPrefix.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function goodView() {
  return {
    total: 1, mine: 1, page: 1, pages: 1, theme: { accent: '#e3ff38', base: '#e3ff38', ink: '#101114', light: '#60f3d6', shade: '#b2e000' },
    title: '艾莲', portrait: 'data:image/png;base64,x', element: '冰', icons: {}, skill: '核心被动',
    list: [{ position: 1, uid: '10001', nickname: '绳匠', user: '12345', initial: '绳', rank: 0, level: 60, isMe: true, percentage: '100.00', value: '12,345', score: 88.5, equipped: true, grade: 'ACE', sets: [['啄木鸟电音', 4]], weapon: { id: '1', name: '深海访客', star: 1, level: 60 }, damage: { name: '核心被动', value: 12345 } }],
  }
}

test('panelRank 默认关闭：默认配置/示例都是 false，旧 maxDisplay 和综合榜不再存在', () => {
  assert.equal(DEFAULT_CONFIG.panelRank.enable, false)
  assert.equal('maxDisplay' in DEFAULT_CONFIG.panelRank, false)
  const example = JSON.parse(fs.readFileSync(path.join(root, 'config/config.example.json'), 'utf8'))
  assert.equal(example.panelRank.enable, false)
  assert.equal('maxDisplay' in example.panelRank, false)
  const guoba = fs.readFileSync(path.join(root, 'guoba.support.js'), 'utf8')
  assert.ok(guoba.includes('默认关闭')); assert.equal(guoba.includes('综合榜'), false); assert.equal(guoba.includes('panelRank.maxDisplay'), false)
})

test('panelRank 命令：默认关闭检查先于一切；RANK_REG 只接角色名排名，不吞上游管理命令', () => {
  const src = fs.readFileSync(path.join(root, 'apps/panelRank.js'), 'utf8')
  assert.ok(src.includes('if (pr.enable !== true) return false'))
  assert.ok(src.indexOf('if (pr.enable !== true) return false') < src.indexOf('buildPanelRank('))
  assert.equal(src.includes('综合榜'), false); assert.equal(src.includes('weighted'), false)
  const line = src.split('\n').find((x) => x.startsWith('const RANK_REG = commandRegExp('))
  assert.ok(line); const arg = line.slice(line.indexOf('commandRegExp(') + 'commandRegExp('.length, -1)
  const reg = commandRegExp(JSON.parse(arg))
  assert.ok(reg.source.startsWith('^' + COMMAND_PREFIX_SOURCE))
  for (const msg of ['%艾莲排名', '#zzz艾莲排名', '%艾莲排行榜', '%群内艾莲排名', '%艾莲面板排名 2', '%艾莲排名2']) assert.match(msg, reg)
  assert.equal('%艾莲综合榜'.match(reg), null)
  assert.equal('%设置角色排名每页20条'.match(reg), null)
  const admin = '%关闭全局排名'.match(reg); assert.equal(admin && admin[1], '关闭全局')
})

test('panelRank 适配层：透传 getPanelRank 数据、解析别名并遵守空榜/坏结构边界', async () => {
  const view = goodView(); const calls = []
  const fake = { charAliasToId: (n) => n === '艾莲' ? '1191' : null, charNameToId: () => null, getPanelRank: async (e, id, page) => { calls.push([id, page]); return view }, getPanelData: (uid) => uid === '10001' ? [{ id: '1191', skills: [] }] : [], skillLevels: () => [12, 10, 9, 8, 7, 6] }
  const out = await buildPanelRank({}, '艾莲', 2, async (cap) => { assert.equal(cap, 'panelRank'); return fake })
  assert.deepEqual(calls, [['1191', 2]]); assert.equal(out.name, '艾莲'); assert.equal(out.skill, '核心被动'); assert.equal(out.list[0].nickname, '绳匠')
  assert.deepEqual(out.list[0].skills, [12, 10, 9, 8, 7, 6]); assert.equal('skills' in view.list[0], false)
  assert.match(panelRankText(out), /期望伤害 · 核心被动/); assert.match(panelRankText(out), /参榜账号 1/); assert.match(panelRankText(out), /%更新面板/); assert.match(panelRankText(out), /技能 12\/10\/9\/8\/7\/6/) 
  const nf = await buildPanelRank({}, '不是角色', 1, async () => fake); assert.equal(nf.notFound, true); assert.equal(calls.length, 1)
  const empty = await buildPanelRank({}, '艾莲', 1, async () => ({ ...fake, getPanelRank: async () => undefined })); assert.equal(empty.empty, true); assert.match(empty.message, /%更新面板/)
  await assert.rejects(() => buildPanelRank({}, '艾莲', 1, async () => ({ ...fake, getPanelRank: async () => ({ total: 0 }) })), (e) => e.code === 'UPSTREAM_INCOMPATIBLE' && /getPanelRank 返回结构/.test(e.message))
  const p0 = await buildPanelRank({}, '艾莲', 0, async () => ({ ...fake, getPanelRank: async (e, id, page) => { calls.push([id, page]); return view } })); assert.equal(calls.at(-1)[1], 1); assert.equal(p0.name, '艾莲')
})

test('panelRank 模板：3.0 同款版式 + 恢复六项技能表，不改 3.0 排序与进度条', () => {
  const html = fs.readFileSync(path.join(root, 'resources/resources/rank.html'), 'utf8')
  for (const token of ['AGENT RANKING', '群内角色排名', '参榜账号', '我的名次', 'PAGE', 'row.position', 'row.nickname', 'row.weapon', 'row.percentage', 'row.percentage', '%更新面板']) assert.ok(html.includes(token), token)
  assert.ok(html.includes('{{skill ? \'期望伤害\' : \'驱动盘总分\'}}'))
  assert.equal(html.includes('群排名说明'), false); assert.ok(html.includes('row.skills')); assert.ok(html.includes('技能等级')); assert.ok(html.includes('skill-table'))
  for (const label of ['普攻', '闪避', '支援', '特殊', '连携', '核心']) assert.ok(html.includes(label), label)
  assert.equal(html.includes('综合榜'), false); assert.equal(html.includes('weighted'), false)
  const css = fs.readFileSync(path.join(root, 'resources/resources/rank.css'), 'utf8')
  for (const token of ['.banner', '.summary', '.grid', '.track', '.entry.place-1', '--panel-accent', '.skill-table', '.skill-level']) assert.ok(css.includes(token), token)
  assert.ok(css.includes('@media (max-width: 1000px)')); assert.ok(css.includes('1.85fr 60px 1.55fr 1.25fr 1.85fr'))
})

test('panelRank 技能：六项标签顺序固定，3.0 skillLevels 排序/旧存档兼容与缺失降级', () => {
  assert.deepEqual([...SKILL_LABELS], ['普攻', '闪避', '支援', '特殊', '连携', '核心'])
  const actual = (skills) => skills.some((x) => x.skill_type != null) ? [0, 2, 6, 1, 3, 5].map((t) => skills.find((x) => x.skill_type != null && Number(x.skill_type) === t)?.level ?? '—') : [0, 2, 5, 1, 3, 4].map((i) => skills[i]?.level ?? '—')
  const modern = [{ level: 10, skill_type: 0 }, { level: 20, skill_type: 1 }, { level: 30, skill_type: 2 }, { level: 40, skill_type: 3 }, { level: 99, skill_type: 4 }, { level: 50, skill_type: 5 }, { level: 60, skill_type: 6 }]
  assert.deepEqual(skillLevelsFor({ skills: modern }, actual), [10, 30, 60, 20, 40, 50])
  const legacy = [1, 2, 3, 4, 5, 6].map((level) => ({ level }))
  assert.deepEqual(skillLevelsFor({ skills: legacy }, actual), [1, 3, 6, 2, 4, 5])
  assert.deepEqual(skillLevelsFor(null, actual), ['—', '—', '—', '—', '—', '—'])
  assert.deepEqual(skillLevelsFor({ skills: [] }, () => { throw new Error('bad skills') }), ['—', '—', '—', '—', '—', '—'])
  const orig = goodView(); const enriched = addPanelSkills(orig, '1191', { getPanelData: () => undefined, skillLevels: () => [1, 2, 3, 4, 5, 6] })
  assert.deepEqual(enriched.list[0].skills, ['—', '—', '—', '—', '—', '—']); assert.equal('skills' in orig.list[0], false)
})

test('图鉴定位：3.0 README 自述建议第三方插件；guide.enable 默认 true 且 guide/talent/weaponGuide 优先级在上', () => {
  assert.equal(DEFAULT_CONFIG.guide.enable, true)
  for (const [file, pri] of [['apps/guide.js', '55'], ['apps/talent.js', '55'], ['apps/weaponGuide.js', '54']]) {
    const src = fs.readFileSync(path.join(root, file), 'utf8'); assert.match(src, new RegExp('priority: ' + pri + '(,|\\s)'))
  }
  const doc = fs.readFileSync(path.join(root, 'docs/compatibility.md'), 'utf8'); assert.ok(doc.includes('攻略、图鉴建议使用第三方插件')); assert.ok(doc.includes('`guide.enable` 保持默认 **true**')); assert.equal(doc.includes('要交回上游 wiki'), false); assert.equal(doc.includes('旧有、非 3.0 新增'), false)
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8'); assert.ok(readme.includes('攻略、图鉴建议使用第三方插件')); assert.equal(readme.includes('若想用上游 wiki'), false)
})
