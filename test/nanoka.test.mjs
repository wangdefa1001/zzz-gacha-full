// Run with: node test/run-tests.mjs (the tiny runner sets isolated data dir before importing modules).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createFixture, makePackage, readFixtureFile, fixtureVersion, makeTarGz } from './helpers.js'
import { getAssetBases, getActiveSnapshot, getAssetStatus, inspectTarGzFile, isAssetsReady, syncAssets, ensureAssets, withPinnedSnapshot } from '../lib/nanokaAssets.js'
import { buildGuideView } from '../lib/guideView.js'
import { buildWeaponGuideView } from '../lib/weaponGuideView.js'
import { buildTalentView, buildMindscapeView } from '../lib/talentView.js'
import { clearDataUriCache, clearJsonCache } from '../lib/nanoka.js'
import { logQuery, resultBytes, roundMs } from '../lib/perf.js'
import { GUIDE_RENDER } from '../lib/renderOptions.js'
import { clean as cleanGuideText } from '../lib/guideView.js'

const tmp = path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-nanoka-test')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
test.beforeEach(() => { reset() })
function reset() { fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true }); clearDataUriCache(); clearJsonCache() }
test('an empty store is safe to query and pin without waiting on the network', async () => {
  assert.equal(isAssetsReady(), false)
  const seen = await withPinnedSnapshot(async (s) => { assert.equal(s, null); return 'ok' })
  assert.equal(seen, 'ok')
  assert.equal(getActiveSnapshot(), null)
})

test('base construction: trailing slashes normalized and direct fallback is last', () => {
  const bases = getAssetBases()
  assert.equal(bases.at(-1), 'https://raw.githubusercontent.com/wangdefa1001/zzz-gacha-full/assets')
  assert.equal(new Set(bases).size, bases.length)
})

test('legacy local-only data still renders all four guide kinds without network', async () => {
  createFixture(tmp)
  assert.equal(isAssetsReady(), true)
  for (const [name, fn] of [['guide', buildGuideView], ['weapon', () => buildWeaponGuideView('深海访客')], ['talent', buildTalentView], ['mindscape', buildMindscapeView]]) {
    const view = await fn('艾莲')
    assert.ok(!view.error, name + ': ' + (view.error || ''))
    assert.equal(view.diagnostics.assetVersion, 'v1')
    assert.ok(view.diagnostics.images > 0, name)
    assert.ok(view.diagnostics.imageBytes > 0, name)
    assert.ok(view.iconCss.includes('data:image/webp;base64,'), name)
    assert.equal(view.diagnostics.missingIcons, 0, name)
    assert.match(view.artUrl, /^ii-[a-f0-9]+$/, name)
  }
})

test('missing optional icon is a placeholder, not a network failure or missing whole block', async () => {
  createFixture(tmp)
  assert.equal(isAssetsReady(), true)
  fs.rmSync(path.join(tmp, 'data/nanoka/ui/IconMatB.webp'))
  const v = await buildGuideView('艾莲')
  assert.ok(!v.error)
  assert.ok(v.diagnostics.missingIcons >= 1)
  assert.ok(v.diagnostics.images > 0)
})

test('slow meta fetch: first query returns promptly; background completion then activates local snapshot', async () => {
  let release
  const gate = new Promise((r) => { release = r })
  let calls = 0
  const transport = async (url, opts) => {
    calls++
    await gate
    if (url.endsWith('/version.json')) return JSON.stringify({ version: fixtureVersion().version, file: fixtureVersion().file })
    if (url.endsWith('.tar.gz')) { if (!opts?.file) throw new Error('download target missing'); fs.writeFileSync(opts.file, makePackage()); return opts.file }
    throw new Error('unexpected ' + url)
  }
  const t0 = Date.now()
  assert.equal(await ensureAssets({ waitMs: 25, transport }), false)
  assert.ok(Date.now() - t0 < 500)
  assert.equal(getAssetStatus().preparing, true)
  release()
  for (let i = 0; i < 50 && !getAssetStatus().ready; i++) await sleep(20)
  assert.equal(getAssetStatus().ready, true, getAssetStatus().lastError)
  assert.equal(getAssetStatus().version, 'v1')
  assert.ok(calls >= 2)
  assert.ok(!(await buildGuideView('艾莲')).error)
})

test('tar validation rejects traversal and symbolic links before extraction', () => {
  for (const name of ['../escape.txt', '/absolute.txt', 'ui/../../x']) {
    const f = path.join(tmp, 'bad.tar.gz'); fs.writeFileSync(f, makeTarGz([{ name, data: Buffer.from('x'), type: '0' }]))
    assert.throws(() => inspectTarGzFile(f), /路径越界/)
  }
  const f = path.join(tmp, 'link.tar.gz'); fs.writeFileSync(f, makeTarGz([{ name: 'link', data: Buffer.from('../outside'), type: '2' }]))
  assert.throws(() => inspectTarGzFile(f), /链接|特殊/)
})

test('bad hash download never replaces working old snapshot', async () => {
  const good = fixtureVersion()
  let target = 'good'
  const transport = async (url, opts) => {
    if (url.endsWith('/version.json')) return JSON.stringify(target === 'good' ? { version: good.version, file: good.file } : { version: 'v2', file: good.file, sha256: '0'.repeat(64) })
    if (opts?.file) { fs.writeFileSync(opts.file, makePackage()); return opts.file }
    throw new Error('unexpected ' + url)
  }
  const first = await syncAssets({ force: true, transport })
  assert.equal(first.version, 'v1')
  const snapshotBefore = getActiveSnapshot()
  target = 'badhash'
  await assert.rejects(() => syncAssets({ force: true, transport }), (e) => e.code === 'ASSET_BAD_HASH')
  assert.equal(getActiveSnapshot().id, snapshotBefore.id)
  assert.ok(!(await buildGuideView('艾莲')).error)
})

test('pinned request remains on old snapshot when another update commits', async () => {
  const good = fixtureVersion()
  let ver = 'v1'
  const transport = async (url, opts) => {
    if (url.endsWith('/version.json')) return JSON.stringify({ version: ver, file: good.file })
    if (opts?.file) { fs.writeFileSync(opts.file, makePackage(ver)); return opts.file }
  }
  await syncAssets({ force: true, transport })
  await withPinnedSnapshot(async (snap) => {
    assert.equal(snap.version, 'v1')
    ver = 'v2'
    await syncAssets({ force: true, transport })
    assert.equal(getActiveSnapshot().version, 'v2')
    assert.equal((await buildGuideView('艾莲')).diagnostics.assetVersion, 'v1')
  })
  assert.equal((await buildGuideView('艾莲')).diagnostics.assetVersion, 'v2')
})

test('missing character does not wait for network even if update check is triggered', async () => {
  createFixture(tmp)
  const t0 = Date.now()
  const r = await buildGuideView('不存在的角色xyz')
  assert.ok(r.error)
  assert.ok(Date.now() - t0 < 300)
})

test('repeated icon references add a single encoded data URI per unique image', async () => {
  createFixture(tmp)
  const v = await buildGuideView('艾莲')
  const occurrences = v.iconCss.split('data:image/webp;base64,').length - 1
  assert.equal(occurrences, v.diagnostics.images)
  assert.equal(v.diagnostics.imageBytes, Buffer.byteLength(v.iconCss))
  assert.ok(v.skins.filter((s) => s.url).length === 3)
  assert.equal(new Set(v.skins.map((s) => s.url)).size, 2)
})
test('legacy official assets migrate into immutable store and upgrade same-version format', async () => {
  const good = fixtureVersion()
  // Simulate the assets branch before this patch: tar has version, ui, zh data but no manifest.json.
  // Use helper to build a legacy archive from the immutable fixture, omitting manifest.
  const { packDir } = await import('./helpers.js')
  const { installFixturePayload } = await import('./helpers.js')
  const buildTmp = path.join(tmp, 'legacy-pkg-src')
  const data = installFixturePayload(buildTmp)
  const legacyPackage = packDir(data, ['v1', 'ui'])
  const legacyVersion = 'v3'
  const legacyData = installFixturePayload(path.join(tmp, 'v3-src'), { version: 'v3' })
  const legacyTar = packDir(legacyData, ['v3', 'ui'])
  const calls = { downloads: 0 }
  const transport = async (url, opts) => {
    if (url.endsWith('/version.json')) return JSON.stringify({ version: 'v3', file: 'nanoka-v3.tar.gz' })
    if (opts?.file) { calls.downloads++; fs.writeFileSync(opts.file, legacyTar); return opts.file }
    throw new Error('unexpected ' + url)
  }
  const old = await syncAssets({ force: true, transport })
  assert.equal(old.version, 'v3')
  assert.equal(getAssetStatus().legacy, true)
  assert.ok(!(await buildGuideView('艾莲')).error, 'legacy archive renders immediately')
  assert.equal(calls.downloads, 1)
  // Same version, republished with new manifest/checksum: must be offered once as an upgrade.
  const newPkg = makePackage('v3')
  const digest = await import('node:crypto').then(c=>c.createHash('sha256').update(newPkg).digest('hex'))
  const transport2 = async (url, opts) => {
    if (url.endsWith('/version.json')) return JSON.stringify({ version: 'v3', file: 'nanoka-v3.tar.gz', sha256: digest })
    if (opts?.file) { calls.downloads++; fs.writeFileSync(opts.file, newPkg); return opts.file }
    throw new Error('unexpected ' + url)
  }
  const up = await syncAssets({ force: true, transport: transport2 })
  assert.equal(up.version, 'v3')
  assert.equal(getAssetStatus().legacy, false)
  assert.ok(!(await buildGuideView('艾莲')).error)
})

test('perf records use actual timing fields and never include query text, image data, or error messages', () => {
  const lines = []
  const prev = globalThis.logger
  globalThis.logger = { info: (x) => lines.push(x) }
  try {
    const secret = 'private-user-query-token material'
    const started = 1100
    const err = new Error(secret); err.code = 'ASSET_SYNTHETIC'
    logQuery({ kind: 'character', buildMs: 12.3, started, renderMs: 22.4, result: true, view: { diagnostics: { images: 2, imageBytes: 4, missingIcons: 0, assetVersion: 'v1', secret } }, error: err })
    assert.equal(lines.length, 1)
    const record = JSON.parse(lines[0].slice(lines[0].indexOf('{')).replace(/,"totalMs":[^,}]+/, ''))
    assert.equal(record.event, 'guide_query'); assert.equal(record.kind, 'character'); assert.equal(record.outcome, 'error')
    assert.equal(record.buildMs, 12.3); assert.equal(record.renderMs, 22.4); assert.equal(record.errorCode, 'ASSET_SYNTHETIC')
    assert.equal(record.resultBytes, 0); assert.equal(record.images, 2); assert.ok(!lines[0].includes(secret))
    lines.length = 0
    logQuery({ kind: 'weapon', started, renderMs: 7.5, result: Buffer.from('12345'), outcome: 'ok' })
    const ok = JSON.parse(lines[0].slice(lines[0].indexOf('{')).replace(/,"totalMs":[^,}]+/, ''))
    assert.equal(ok.outcome, 'ok'); assert.equal(ok.resultBytes, 5); assert.equal(ok.errorCode, undefined)
  } finally { globalThis.logger = prev }
  assert.equal(resultBytes('abc'), 3); assert.equal(resultBytes({ img: Buffer.alloc(4) }), 4); assert.equal(resultBytes(true), 0)
  assert.equal(roundMs(12.345), 12.3)
})

test('failed update removes staging and never leaves a partial store snapshot', async () => {
  createFixture(tmp)
  const before = getActiveSnapshot(), good = fixtureVersion()
  let calls = 0
  const transport = async (url, opts) => {
    calls++
    if (url.endsWith('/version.json')) return JSON.stringify({ version: 'v9', file: 'nanoka-v9.tar.gz', sha256: 'f'.repeat(64) })
    if (opts?.file) { fs.writeFileSync(opts.file, makePackage()); return opts.file }
    throw new Error('unexpected')
  }
  await assert.rejects(() => syncAssets({ force: true, transport }), (e) => e.code === 'ASSET_BAD_HASH')
  assert.ok(calls >= 2); assert.equal(getActiveSnapshot().id, before.id)
  assert.deepEqual(fs.readdirSync(path.dirname(tmp)).filter((x) => x.startsWith('.stage-')), [])
  assert.ok(!fs.existsSync(path.join(tmp, '.store', 'v9-' + 'f'.repeat(12))), 'no unverified final directory')
  assert.ok(!(await buildGuideView('艾莲')).error)
})

test('real Nanoka layout placeholders do not leak into guide or talent views', async () => {
  createFixture(tmp)
  const jf = path.join(tmp, 'data/nanoka/v1/zh/character/1191.json')
  const data = JSON.parse(fs.readFileSync(jf, 'utf8'))
  const dirty = '拖曳{LAYOUT_CONSOLECONTROLLER#操作杆}{LAYOUT_FALLBACK#摇杆}发动闪避'
  data.skill.basic.description[0].desc = dirty + '，<color=#2BAD00>100%</color>'
  data.skill_list.basic.desc = '<IconMap:Icon_Normal>' + dirty
  fs.writeFileSync(jf, JSON.stringify(data))
  const tv = await buildTalentView('艾莲')
  assert.ok(tv.groups[0].items[0].desc.includes('拖曳摇杆发动闪避'))
  assert.ok(!tv.groups[0].items[0].desc.includes('LAYOUT_'))
  const gv = await buildGuideView('艾莲')
  assert.ok(gv.moves[0].keys.includes('拖曳摇杆发动闪避'))
  assert.ok(!JSON.stringify(gv).includes('LAYOUT_'))
  assert.equal(cleanGuideText(dirty), '拖曳摇杆发动闪避')
  assert.deepEqual(GUIDE_RENDER, { quality: 82 })
})
