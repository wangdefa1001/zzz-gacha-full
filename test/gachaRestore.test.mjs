import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { backupGacha, listGachaBackups } from '../lib/gachaBackup.js'
import { summarizeGacha, validateGachaPayload, readBackup, previewRestore, restoreGachaBackup, listBackups } from '../lib/gachaRestore.js'
import { reconstructPool } from '../lib/reconstruct.js'

const tempRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-gacha-restore')
function fakeStore(initial) {
  fs.mkdirSync(tempRoot, { recursive: true })
  const tmp = fs.mkdtempSync(path.join(tempRoot, 'case-'))
  fs.mkdirSync(path.join(tmp, 'gacha'), { recursive: true })
  const uid = '10001'
  const file = path.join(tmp, 'gacha', uid + '.json')
  let saved = initial === undefined ? undefined : JSON.parse(JSON.stringify(initial))
  if (initial !== undefined) fs.writeFileSync(file, JSON.stringify(initial))
  const m = { dataPath: tmp, calls: 0, failNextSave: false, getGachaLog() { return JSON.parse(JSON.stringify(saved)) }, async saveGachaLog(id, out) { m.calls++; if (m.failNextSave) { m.failNextSave = false; throw new Error('simulated save failure') } saved = JSON.parse(JSON.stringify(out)); fs.writeFileSync(file, JSON.stringify(out)) }, raw() { return saved } }
  return { tmp, uid, file, m }
}

test('rollback: 预览是只读的，不造备份也不调用 save', async () => {
  const s = fakeStore({ 独家频段: [{ id: 'a', rank_type: '4', name: '旧', is_synthetic: true }, { id: 'p', rank_type: '2', name: '占位', is_placeholder: true }] })
  try {
    const b = backupGacha(s.m, s.uid); assert.ok(b)
    const before = fs.readdirSync(path.join(s.tmp, 'gacha')).sort()
    const p = previewRestore(s.m, s.uid, 1)
    assert.equal(p.ok, true); assert.equal(s.m.calls, 0)
    assert.equal(p.current.total, 2); assert.equal(p.target.total, 2); assert.equal(p.current.placeholders, 1); assert.equal(p.current.synthetic, 1)
    assert.deepEqual(fs.readdirSync(path.join(s.tmp, 'gacha')).sort(), before)
  } finally { fs.rmSync(s.tmp, { recursive: true, force: true }) }
})

test('rollback: 恢复前自动备份当前状态为 #1，可再用 #1 撤销', async () => {
  const oldData = { 独家频段: [{ id: 'old', rank_type: '4', name: '旧金' }] }
  const newData = { 独家频段: [{ id: 'new', rank_type: '4', name: '新金' }] }
  const s = fakeStore(oldData)
  try {
    const b = backupGacha(s.m, s.uid); assert.ok(b)
    fs.writeFileSync(s.file, JSON.stringify(newData)) // 模拟之后的补全写入了新数据
    const r = await restoreGachaBackup(s.m, s.uid, 1)
    assert.equal(r.ok, true, r.error); assert.equal(r.before.total, 1); assert.equal(r.after.total, 1); assert.equal(r.safetyIndex, 1)
    assert.equal(s.m.raw().独家频段[0].name, '旧金')
    assert.equal(fs.readFileSync(listBackups(s.m, s.uid)[0].file, 'utf8'), JSON.stringify(newData))
    const rb = await restoreGachaBackup(s.m, s.uid, 1) // 撤销：恢复恢复前的安全备份 #1
    assert.equal(rb.ok, true, rb.error); assert.equal(rb.safetyIndex, 1)
    assert.equal(s.m.raw().独家频段[0].name, '新金')
    assert.equal(s.m.calls, 2) // 恢复写入 + 撤销写入（成功后的回读不写入）
    assert.ok(listBackups(s.m, s.uid).length <= 10)
  } finally { fs.rmSync(s.tmp, { recursive: true, force: true }) }
})

test('rollback: 坏 JSON / 非对象 / 空数组 / 越界序号明确拒绝，不写盘', async () => {
  const s = fakeStore({ 独家频段: [{ id: 'cur' }] })
  try {
    assert.ok(backupGacha(s.m, s.uid))
    const only = listGachaBackups(s.tmp, s.uid)[0]
    const orig = fs.readFileSync(only.file, 'utf8')
    for (const bad of ['not json', '[]', 'null', JSON.stringify({ 独家频段: 'oops' }), JSON.stringify({ 独家频段: [null] })]) {
      fs.writeFileSync(only.file, bad)
      assert.equal(readBackup(s.m, s.uid, 1).ok, false, bad)
      const r = await restoreGachaBackup(s.m, s.uid, 1)
      assert.equal(r.ok, false); assert.equal(s.m.calls, 0); assert.equal(s.m.raw().独家频段[0].id, 'cur')
    }
    fs.writeFileSync(only.file, orig)
    assert.equal((await restoreGachaBackup(s.m, s.uid, 9)).ok, false)
    assert.equal((await restoreGachaBackup(s.m, s.uid, 0)).ok, false)
    assert.equal(s.m.calls, 0)
    assert.equal(validateGachaPayload([1]).ok, false)
    assert.deepEqual(summarizeGacha({ a: [{ is_placeholder: true }, { is_synthetic: true }, {}] }).placeholders, 1)
  } finally { fs.rmSync(s.tmp, { recursive: true, force: true }) }
})

test('rollback: save 失败不破坏当前数据并返回错误；备份失败则取消恢复', async () => {
  const cur = { 独家频段: [{ id: 'cur' }] }
  const s = fakeStore(cur)
  try {
    assert.ok(backupGacha(s.m, s.uid))
    s.m.failNextSave = true
    const r = await restoreGachaBackup(s.m, s.uid, 1)
    assert.equal(r.ok, false); assert.match(r.error, /simulated save failure|恢复失败/); assert.equal(s.m.raw().独家频段[0].id, 'cur')
    // 没有现有记录文件且无法备份时不写：用另一空目录 + 坏 save 验证取消路径
    const s2 = fakeStore(undefined)
    try {
      fs.mkdirSync(path.join(s2.tmp, 'gacha'), { recursive: true }); fs.writeFileSync(s2.file, '{bad')
      assert.equal((await restoreGachaBackup(s2.m, s2.uid, 1)).ok, false); assert.equal(s2.m.calls, 0)
    } finally { fs.rmSync(s2.tmp, { recursive: true, force: true }) }
  } finally { fs.rmSync(s.tmp, { recursive: true, force: true }) }
})

test('reconstruct: 合成 S 带 is_synthetic，真实 S 不带；占位带 is_placeholder', () => {
  const T0 = '2025-01-01 00:00:00'; const ms = new Date(T0.replace(' ', 'T') + 'Z').getTime() - 8 * 3600000
  const existing = []
  for (let i = 0; i < 9; i++) existing.push({ id: 'r' + i, name: '普通', item_id: '99', rank_type: '3', time: '2024-12-31 23:00:00' })
  const r = reconstructPool('池', existing, { totalCount: 10, sCount: 1, sLadder: [{ ordinal: 10, name: '金', item_id: '1', item_type: 'avatar', recordTime: ms / 1000, time: T0, version: 'v' }] }, 'u')
  const s = r.records.filter((x) => x.rank_type === '4')
  assert.equal(s.length, 1); assert.equal(s[0].is_synthetic, true)
  const realExisting = existing.concat([{ id: 'rs', name: '金', item_id: '1', rank_type: '4', time: T0 }])
  const r2 = reconstructPool('池', realExisting, { totalCount: 10, sCount: 1, sLadder: [{ ordinal: 10, name: '金', item_id: '1', item_type: 'avatar', recordTime: ms / 1000, time: T0, version: 'v' }] }, 'u')
  const s2 = r2.records.filter((x) => x.rank_type === '4')
  assert.equal(s2.length, 1); assert.equal(s2[0].is_synthetic, undefined)
})
