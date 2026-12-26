import test from 'node:test'
import assert from 'node:assert/strict'
import { reconstructPool, analyzePool } from '../lib/reconstruct.js'

const T = (s) => new Date(s.replace(' ', 'T') + 'Z').getTime() - 8 * 3600 * 1000
const BJ = (ms) => new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')
const T0 = '2025-01-01 00:00:00'
const B0 = T(T0)
let seq = 0
function rec(over = {}) {
  seq++
  return { id: 'r' + seq, uid: 'u', name: '普通', item_id: '99', rank_type: '3', time: TJ(seq), item_type: '代理人', gacha_id: String(seq), ...over }
}
function TJ(n) { return BJ(B0 - (n + 1) * 60000) }
function s(ord, name, time, item_id, pity) { return { ordinal: ord, name, item_id, item_type: 'avatar', recordTime: T(time) / 1000, time, pity, version: 'v', icon: '' } }
function nonS(n) { const a = []; for (let i = 0; i < n; i++) a.push(rec({ time: TJ(i), id: 'n' + i })); return a }

test('reconstruct: 正常 ordinal/pity 与官方对齐', () => {
  const ex = nonS(9).concat([rec({ name: '金', time: T0, rank_type: '4', item_id: '1', id: 's1' })])
  const off = { totalCount: 10, sCount: 1, sLadder: [s(10, '金', T0, '1', 10)] }
  const r = reconstructPool('池', ex, off, 'u')
  assert.equal(r.total, 10)
  assert.equal(r.extraS, 0)
  assert.equal(r.records.filter((x) => String(x.rank_type) === '4').length, 1)
  const a = analyzePool('池', ex, off, 'u')
  assert.equal(a.ordinalsMatch, true)
  assert.equal(a.pityMatch, true)
  assert.equal(a.sCount, 1)
})

test('reconstruct: 官方 S 缺失时用官方名/时间合成，ordinal/pity 仍对齐', () => {
  const ex = nonS(8)
  const off = { totalCount: 10, sCount: 2, sLadder: [s(4, '甲', T0, '1', 4), s(10, '乙', BJ(B0 + 600000), '2', 6)] }
  const r = reconstructPool('池', ex, off, 'u')
  const ss = r.records.filter((x) => String(x.rank_type) === '4').map((x) => x.name).sort()
  assert.deepEqual(ss, ['乙', '甲'].sort())
  const a = analyzePool('池', ex, off, 'u')
  assert.equal(a.ordinalsMatch, true)
  assert.equal(a.pityMatch, true)
  assert.equal(a.sCount, 2)
})

test('reconstruct: 同名 S 时间差超过 1 小时仍认领，不重复追加 extraS', () => {
  const ex = nonS(9).concat([rec({ name: '金', time: '2024-12-20 00:00:00', rank_type: '4', item_id: '1', id: 'old' })])
  const off = { totalCount: 10, sCount: 1, sLadder: [s(10, '金', T0, '1', 10)] }
  const r = reconstructPool('池', ex, off, 'u')
  assert.equal(r.extraS, 0)
  assert.equal(r.ignoredStaleS, 0)
  const ss = r.records.filter((x) => String(x.rank_type) === '4')
  assert.equal(ss.length, 1)
  assert.equal(ss[0].time, T0)
})

test('reconstruct: 晚于官方最后 S 的未用 S 才进 extraS，陈旧旧 S 计入 ignoredStaleS 不追加', () => {
  const ex = nonS(8).concat([rec({ name: '陈旧S', time: '2024-12-01 00:00:00', rank_type: '4', item_id: '3', id: 'stale' })])
  const off = { totalCount: 10, sCount: 1, sLadder: [s(10, '金', T0, '1', 10)] }
  const r = reconstructPool('池', ex, off, 'u')
  assert.equal(r.extraS, 0)
  assert.equal(r.ignoredStaleS, 1)
  assert.equal(r.records.filter((x) => String(x.rank_type) === '4').length, 1)
  assert.equal(r.records.filter((x) => String(x.rank_type) === '4')[0].name, '金')
})

test('reconstruct: 双金同秒锚点不被推后，ordinal/pity 仍对齐', () => {
  const ex = nonS(4)
  const off = { totalCount: 6, sCount: 2, sLadder: [s(2, '甲', T0, '1', 2), s(6, '乙', T0, '2', 4)] }
  const r = reconstructPool('池', ex, off, 'u')
  const ss = r.records.filter((x) => String(x.rank_type) === '4')
  assert.deepEqual(ss.map((x) => x.time), [T0, T0])
  const a = analyzePool('池', ex, off, 'u')
  assert.equal(a.ordinalsMatch, true)
  assert.equal(a.pityMatch, true)
})

test('reconstruct: 0 S 的池仍走 padonly 补占位，占位 rank_type 不是 3', () => {
  const ex = [rec({ id: 'n0', name: '真实非S', time: T0 })]
  const r = reconstructPool('新池', ex, { totalCount: 3, sCount: 0, sLadder: [] }, 'u')
  assert.equal(r.note, 'padonly')
  assert.equal(r.total, 3)
  const pads = r.records.filter((x) => x.is_placeholder === true)
  assert.equal(pads.length, 2)
  for (const p of pads) assert.notEqual(String(p.rank_type), '3')
})

test('reconstruct: sCount > ladder 时原样返回 incomplete，不写错 pity', () => {
  const ex = nonS(3)
  const off = { totalCount: 10, sCount: 3, sLadder: [s(10, '金', T0, '1', 10)] }
  const r = reconstructPool('池', ex, off, 'u')
  assert.equal(r.note, 'incomplete')
  assert.equal(r.added, 0)
  assert.equal(r.records.length, ex.length)
  assert.deepEqual(r.records.map((x) => x.id), ex.map((x) => x.id))
})
