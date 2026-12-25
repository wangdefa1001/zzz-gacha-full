// Run with: node test/run-tests.mjs (isolated data dir is set by the tiny runner).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createFixture, copyFixture, buildManifest, writeManifest, transportFromDir, FIXTURE_SRC } from './helpers.js'
import { getAssetBases, getActiveSnapshot, getAssetStatus, isAssetsReady, syncAssets, ensureAssets, withPinnedSnapshot, validateManifest, computeAssetRevision, _resetForTests } from '../lib/nanokaAssets.js'
import { buildGuideView } from '../lib/guideView.js'
import { buildWeaponGuideView } from '../lib/weaponGuideView.js'
import { buildTalentView, buildMindscapeView } from '../lib/talentView.js'
import { clearDataUriCache, clearJsonCache } from '../lib/nanoka.js'
import { logQuery, resultBytes, roundMs } from '../lib/perf.js'
import { GUIDE_RENDER } from '../lib/renderOptions.js'
import { clean as cleanGuideText } from '../lib/guideView.js'

const tmp = path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-nanoka-test')
const dataDir = path.join(tmp, 'data', 'nanoka')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
test.beforeEach(() => { reset() })
function reset() { fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true }); clearDataUriCache(); clearJsonCache(); _resetForTests() }

function remoteCopy() { return copyFixture(path.join(tmp, 'remote')) }
function revOf(dir) { return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).revision }
function stages() { try { return fs.readdirSync(dataDir).filter((x) => x.startsWith('.stage-')) } catch { return [] } }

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

test('flat schema-2 folder sync renders all four guide kinds and sets a content revision', async () => {
  const remote = remoteCopy(), transport = transportFromDir(remote)
  const r = await syncAssets({ force: true, transport })
  const rev = revOf(remote)
  assert.equal(r.updated, true); assert.equal(r.revision, rev)
  assert.equal(getAssetStatus().ready, true); assert.equal(getAssetStatus().revision, rev)
  assert.equal(getActiveSnapshot().layout, 'v2'); assert.equal(getActiveSnapshot().revision, rev)
  assert.equal(transport.stats.manifest, 1); assert.equal(transport.stats.downloads.length, 29)
  for (const [name, fn] of [['guide', buildGuideView], ['weapon', () => buildWeaponGuideView('深海访客')], ['talent', buildTalentView], ['mindscape', buildMindscapeView]]) {
    const view = await fn('艾莲')
    assert.ok(!view.error, name + ': ' + (view.error || ''))
    assert.equal(view.diagnostics.assetRevision, rev)
    assert.ok(view.diagnostics.images > 0, name)
    assert.ok(view.diagnostics.imageBytes > 0, name)
    assert.ok(view.iconCss.includes('data:image/webp;base64,'), name)
    assert.equal(view.diagnostics.missingIcons, 0, name)
    assert.match(view.artUrl, /^ii-[a-f0-9]+$/, name)
  }
})

test('schema-2 manifest rejects unsafe paths, missing required JSON, wrong hash fields and bad revision', () => {
  const m = buildManifest(FIXTURE_SRC)
  assert.equal(validateManifest(structuredClone(m)).revision, m.revision)
  const a = structuredClone(m); a.files['../escape.json'] = a.files['character.json']; assert.throws(() => validateManifest(a), (e) => e.code === 'ASSET_BAD_MANIFEST')
  const b = structuredClone(m); b.requiredJson = b.requiredJson.filter((x) => x !== 'character.json'); assert.throws(() => validateManifest(b), (e) => e.code === 'ASSET_BAD_MANIFEST')
  const c = structuredClone(m); c.files['character.json'].sha256 = '0'.repeat(64); assert.throws(() => validateManifest(c), (e) => e.code === 'ASSET_BAD_MANIFEST')
  assert.equal(computeAssetRevision(m.files), m.revision)
})

test('slow manifest fetch: first query returns promptly; background completion activates flat snapshot', async () => {
  let release
  const gate = new Promise((r) => { release = r })
  const remote = remoteCopy(), real = transportFromDir(remote)
  let calls = 0
  const transport = async (url, opts) => { calls++; if (url.includes('/manifest.json')) await gate; return real(url, opts) }
  const t0 = Date.now()
  assert.equal(await ensureAssets({ waitMs: 25, transport }), false)
  assert.ok(Date.now() - t0 < 500)
  assert.equal(getAssetStatus().preparing, true)
  release()
  for (let i = 0; i < 100 && !getAssetStatus().ready; i++) await sleep(20)
  assert.equal(getAssetStatus().ready, true, getAssetStatus().lastError)
  assert.equal(getAssetStatus().revision, revOf(remote))
  assert.ok(calls >= 2)
  assert.ok(!(await buildGuideView('艾莲')).error)
})

test('wrong file hash never replaces a working old snapshot', async () => {
  const remote = remoteCopy(), good = transportFromDir(remote)
  const first = await syncAssets({ force: true, transport: good })
  assert.equal(first.updated, true)
  const before = getActiveSnapshot()
  const target = 'zh/character/1191.json'
  fs.appendFileSync(path.join(remote, target), '\n')
  writeManifest(remote)
  const nextRev = revOf(remote); assert.notEqual(nextRev, before.revision)
  const base = transportFromDir(remote)
  const bad = async (url, opts = {}) => { if (opts.file && decodeURIComponent(url).includes(target)) { fs.writeFileSync(opts.file, Buffer.alloc(fs.statSync(path.join(remote, target)).size, 120)); return opts.file } return base(url, opts) }
  await assert.rejects(() => syncAssets({ force: true, transport: bad }), (e) => e.code === 'ASSET_BAD_HASH')
  assert.equal(getActiveSnapshot().revision, before.revision)
  assert.ok(!(await buildGuideView('艾莲')).error)
  assert.deepEqual(stages(), [])
})

test('incremental update downloads only new or changed files and still renders', async () => {
  const remote = remoteCopy(), transport = transportFromDir(remote)
  await syncAssets({ force: true, transport })
  assert.equal(getAssetStatus().ready, true)
  const chunk = JSON.parse(fs.readFileSync(path.join(remote, 'character.json'), 'utf8'))
  const firstId = Object.keys(chunk)[0]
  chunk['1192'] = structuredClone(chunk[firstId])
  fs.writeFileSync(path.join(remote, 'character.json'), JSON.stringify(chunk))
  fs.copyFileSync(path.join(remote, 'zh/character/' + firstId + '.json'), path.join(remote, 'zh/character/1192.json'))
  writeManifest(remote)
  transport.resetStats()
  const res = await syncAssets({ force: true, transport })
  assert.equal(res.updated, true)
  assert.deepEqual(transport.stats.downloads.sort(), ['character.json', 'zh/character/1192.json'])
  assert.equal(res.reused, 28)
  assert.equal(getAssetStatus().revision, revOf(remote))
  assert.ok(!(await buildGuideView('艾莲')).error)
})

test('pinned render stays on old revision while a new folder snapshot commits', async () => {
  const remote = remoteCopy(), transport = transportFromDir(remote)
  await syncAssets({ force: true, transport })
  const first = getActiveSnapshot().revision
  await withPinnedSnapshot(async (snap) => {
    assert.equal(snap.revision, first)
    fs.appendFileSync(path.join(remote, 'zh/character/1191.json'), '\n')
    writeManifest(remote)
    await syncAssets({ force: true, transport })
    assert.notEqual(getActiveSnapshot().revision, first)
    assert.equal((await buildGuideView('艾莲')).diagnostics.assetRevision, first)
  })
  assert.equal((await buildGuideView('艾莲')).diagnostics.assetRevision, getActiveSnapshot().revision)
})

test('missing character does not wait for network after assets are ready', async () => {
  const remote = remoteCopy(), transport = transportFromDir(remote)
  await syncAssets({ force: true, transport })
  const t0 = Date.now()
  const r = await buildGuideView('不存在的角色xyz')
  assert.ok(r.error); assert.ok(Date.now() - t0 < 300)
})

test('repeated icon references add a single encoded data URI per unique image', async () => {
  const remote = remoteCopy(), transport = transportFromDir(remote)
  await syncAssets({ force: true, transport })
  const v = await buildGuideView('艾莲')
  const occurrences = v.iconCss.split('data:image/webp;base64,').length - 1
  assert.equal(occurrences, v.diagnostics.images)
  assert.equal(v.diagnostics.imageBytes, Buffer.byteLength(v.iconCss))
  assert.ok(v.skins.filter((s) => s.url).length === 3)
  assert.equal(new Set(v.skins.map((s) => s.url)).size, 2)
})

test('legacy local data layout remains readable without converting or downloading', async () => {
  const data = createFixture(tmp)
  fs.rmSync(path.join(data, 'manifest.json'))
  const v1 = path.join(data, 'v1'); fs.mkdirSync(v1)
  for (const name of ['character.json', 'weapon.json', 'equipment.json', 'zh']) fs.renameSync(path.join(data, name), path.join(v1, name))
  fs.writeFileSync(path.join(data, '.version'), JSON.stringify({ version: 'v1' }))
  assert.equal(getAssetStatus().legacy, true)
  for (const fn of [buildGuideView, buildTalentView, buildMindscapeView, () => buildWeaponGuideView('深海访客')]) {
    const view = await fn('艾莲'); assert.ok(!view.error, view.error || '')
  }
})

test('perf records use actual timing fields and never include query text, image data, or error messages', () => {
  const lines = [], prev = globalThis.logger
  globalThis.logger = { info: (x) => lines.push(x) }
  try {
    const secret = 'private-user-query-token material'; const started = 1100
    const err = new Error(secret); err.code = 'ASSET_SYNTHETIC'
    logQuery({ kind: 'character', buildMs: 12.3, started, renderMs: 22.4, result: true, view: { diagnostics: { images: 2, imageBytes: 4, missingIcons: 0, assetRevision: 'rev1', secret } }, error: err })
    assert.equal(lines.length, 1)
    const record = JSON.parse(lines[0].slice(lines[0].indexOf('{')).replace(/,"totalMs":[^,}]+/, ''))
    assert.equal(record.event, 'guide_query'); assert.equal(record.kind, 'character'); assert.equal(record.outcome, 'error')
    assert.equal(record.buildMs, 12.3); assert.equal(record.renderMs, 22.4); assert.equal(record.errorCode, 'ASSET_SYNTHETIC')
    assert.equal(record.resultBytes, 0); assert.equal(record.images, 2); assert.equal(record.assetRevision, 'rev1'); assert.ok(!lines[0].includes(secret))
    lines.length = 0
    logQuery({ kind: 'weapon', started, renderMs: 7.5, result: Buffer.from('12345'), outcome: 'ok' })
    const ok = JSON.parse(lines[0].slice(lines[0].indexOf('{')).replace(/,"totalMs":[^,}]+/, ''))
    assert.equal(ok.outcome, 'ok'); assert.equal(ok.resultBytes, 5); assert.equal(ok.errorCode, undefined)
  } finally { globalThis.logger = prev }
  assert.equal(resultBytes('abc'), 3); assert.equal(resultBytes({ img: Buffer.alloc(4) }), 4); assert.equal(resultBytes(true), 0)
  assert.equal(roundMs(12.345), 12.3)
})

test('failed initial folder sync leaves no staging and no snapshot', async () => {
  const remote = remoteCopy(), real = transportFromDir(remote)
  const transport = async (url, opts = {}) => { if (opts.file) throw new Error('network fail'); return real(url, opts) }
  await assert.rejects(() => syncAssets({ force: true, transport }), (e) => e.code === 'ASSET_DOWNLOAD_FAILED')
  assert.equal(getAssetStatus().ready, false); assert.equal(getActiveSnapshot(), null); assert.deepEqual(stages(), [])
})

test('real Nanoka layout placeholders do not leak into guide or talent views', async () => {
  const remote = remoteCopy()
  const jf = path.join(remote, 'zh/character/1191.json')
  const data = JSON.parse(fs.readFileSync(jf, 'utf8'))
  const dirty = '拖曳{LAYOUT_CONSOLECONTROLLER#操作杆}{LAYOUT_FALLBACK#摇杆}发动闪避'
  data.skill.basic.description[0].desc = dirty + '，<color=#2BAD00>100%</color>'
  data.skill_list.basic.desc = '<IconMap:Icon_Normal>' + dirty
  fs.writeFileSync(jf, JSON.stringify(data)); writeManifest(remote)
  await syncAssets({ force: true, transport: transportFromDir(remote) })
  const tv = await buildTalentView('艾莲')
  assert.ok(tv.groups[0].items[0].desc.includes('拖曳摇杆发动闪避'))
  assert.ok(!tv.groups[0].items[0].desc.includes('LAYOUT_'))
  const gv = await buildGuideView('艾莲')
  assert.ok(gv.moves[0].keys.includes('拖曳摇杆发动闪避'))
  assert.ok(!JSON.stringify(gv).includes('LAYOUT_'))
  assert.equal(cleanGuideText(dirty), '拖曳摇杆发动闪避')
  assert.deepEqual(GUIDE_RENDER, { quality: 82 })
})
