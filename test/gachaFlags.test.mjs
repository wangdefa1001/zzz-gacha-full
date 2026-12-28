import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toSingleGachaLog, GACHA_MARKER_KEYS } from '../lib/gachaFlags.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 模拟 2.5.4 真实 SingleGachaLog：构造函数只复制固定官方字段，会丢掉附加字段。
class StrictSingleGachaLog {
  constructor(data) { for (const k of ['uid', 'id', 'name', 'rank_type', 'time', 'item_id', 'gacha_id']) this[k] = data[k]; this.square_icon = '' }
}

test('抽卡标记：经真实上游式 SingleGachaLog 重建后仍保留 is_placeholder / is_synthetic', () => {
  const pad = { uid: '1', id: 'pad_x_1', name: '普通', rank_type: '2', time: '2025-01-01 00:00:00', is_placeholder: true }
  const synth = { uid: '1', id: 'official_x_1', name: '金', rank_type: '4', time: '2025-01-02 00:00:00', is_synthetic: true }
  const rawPad = new StrictSingleGachaLog(pad); assert.equal(rawPad.is_placeholder, undefined)
  const outPad = toSingleGachaLog(StrictSingleGachaLog, pad)
  const outSynth = toSingleGachaLog(StrictSingleGachaLog, synth)
  assert.equal(outPad instanceof StrictSingleGachaLog, true); assert.equal(outPad.is_placeholder, true); assert.equal(outPad.is_synthetic, undefined)
  assert.equal(outSynth.is_synthetic, true); assert.equal(outSynth.is_placeholder, undefined)
  // 再次读回并重建（下一次补全）也要保留
  const again = toSingleGachaLog(StrictSingleGachaLog, outPad); assert.equal(again.is_placeholder, true)
  const ordinary = toSingleGachaLog(StrictSingleGachaLog, { id: 'real', name: '普通', is_synthetic: 'yes' })
  assert.equal(ordinary.is_synthetic, undefined); assert.deepEqual(GACHA_MARKER_KEYS, ['is_placeholder', 'is_synthetic'])
})

test('抽卡标记：fill 与 offFill 的全部构造点都走保留 helper，无裸 new SingleGachaLog', () => {
  for (const f of ['lib/fill.js', 'lib/offfill.js']) {
    const s = fs.readFileSync(path.join(root, f), 'utf8')
    assert.equal(s.includes('new m.SingleGachaLog'), false, f)
    assert.ok(s.includes('toSingleGachaLog(m.SingleGachaLog'))
  }
})
