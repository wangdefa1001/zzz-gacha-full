// 抽卡备份的只读预览和安全恢复：不改上游源码，写入走 m.saveGachaLog 保持上游缓存一致。
// 预览绝不创建备份或写盘；恢复前先把当前文件另存为最新备份，失败尝试自动还原。
import fs from 'node:fs'
import path from 'node:path'
import { backupGacha, listGachaBackups } from './gachaBackup.js'
import { checkGachaLogShape } from './upstreamContract.js'

export function summarizeGacha(data) {
  const pools = {}
  let total = 0, placeholders = 0, synthetic = 0
  for (const [pool, arr] of Object.entries(data && typeof data === 'object' ? data : {})) {
    if (!Array.isArray(arr)) continue
    pools[pool] = arr.length; total += arr.length
    for (const r of arr) {
      if (r && typeof r === 'object') { if (r.is_placeholder === true) placeholders++; if (r.is_synthetic === true) synthetic++ }
    }
  }
  return { pools, total, placeholders, synthetic }
}

export function validateGachaPayload(data) {
  const shape = checkGachaLogShape(data)
  if (!shape.ok) return shape
  for (const [pool, arr] of Object.entries(data)) {
    for (const r of arr) if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, reason: '卡池「' + pool + '」含非对象记录' }
  }
  return { ok: true }
}

export function listBackups(m, uid) {
  try { return listGachaBackups(m.dataPath, uid) } catch { return [] }
}

/** 解析序号对应的备份并校验；不会写入或创建任何文件。 */
export function readBackup(m, uid, index) {
  const idx = Number(index)
  const rows = listBackups(m, uid)
  if (!Number.isInteger(idx) || idx < 1) return { ok: false, error: '备份序号必须是正整数，例如 %抽卡回滚 1。', rows }
  if (!rows.length) return { ok: false, error: '当前没有可用的抽卡备份。', rows }
  if (idx > rows.length) return { ok: false, error: `备份序号 ${idx} 超出范围（当前共 ${rows.length} 份）。`, rows }
  const entry = rows[idx - 1]
  let data
  try { data = JSON.parse(fs.readFileSync(entry.file, 'utf8')) } catch { return { ok: false, error: `备份 #${idx} 无法解析为 JSON，已拒绝使用。`, rows } }
  const valid = validateGachaPayload(data)
  if (!valid.ok) return { ok: false, error: `备份 #${idx} 结构校验未通过（${valid.reason}），已拒绝使用。`, rows }
  return { ok: true, index: idx, entry, data, summary: summarizeGacha(data), rows }
}

/** 只读预览：比较当前（m.getGachaLog）与目标备份，不调用 backupGacha/saveGachaLog。 */
export function previewRestore(m, uid, index) {
  const r = readBackup(m, uid, index)
  if (!r.ok) return r
  let current
  try { current = m.getGachaLog(uid) || {} } catch (e) { return { ok: false, error: '读取当前抽卡记录失败：' + (e.message || e) } }
  return { ok: true, index: r.index, mtimeMs: r.entry.ms, name: r.entry.name, current: summarizeGacha(current), target: r.summary, rows: r.rows }
}

/** 安全恢复：写入前必自动备份当前状态；写入后回读比对，失败尝试自动还原。 *
 * @returns {Promise<{ok:boolean,error?:string,rolledBack?:boolean,safetyIndex?:number,...}>} */
export async function restoreGachaBackup(m, uid, index) {
  const r = readBackup(m, uid, index)
  if (!r.ok) return r
  const dir = path.join(m.dataPath, 'gacha')
  const currentFile = path.join(dir, String(uid) + '.json')
  let current
  try { current = m.getGachaLog(uid) || {} } catch (e) { return { ok: false, error: '读取当前抽卡记录失败，未写入：' + (e.message || e) } }
  const existed = fs.existsSync(currentFile)
  const before = summarizeGacha(current)
  const safetyPath = backupGacha(m, uid)
  if (existed && !safetyPath) return { ok: false, error: '无法为当前记录创建安全备份，已取消恢复，未写入任何数据。' }
  const rows2 = listBackups(m, uid)
  const safetyIndex = safetyPath ? rows2.findIndex((x) => x.file === safetyPath) + 1 : 0
  const undoHint = safetyIndex ? `恢复前状态已备份为 #${safetyIndex}，可用 %抽卡回滚预览 ${safetyIndex} 核对。` : '当前原本没有记录文件，没有额外安全备份。'
  const rollbackCurrent = async () => {
    try { await m.saveGachaLog(uid, current); return true } catch { return false }
  }
  let saved = false
  try {
    await m.saveGachaLog(uid, r.data)
    saved = true
    const back = await m.getGachaLog(uid) || {}
    if (JSON.stringify(back) !== JSON.stringify(r.data)) throw new Error('写入后回读内容与目标备份不一致')
    return { ok: true, index: r.index, name: r.entry.name, targetMtime: r.entry.ms, safetyIndex, safetyBackup: safetyPath ? path.basename(safetyPath) : '', before, after: r.summary, undoHint }
  } catch (e) {
    const rolledBack = await rollbackCurrent()
    const extra = rolledBack ? '已尝试自动还原为恢复前的记录。' : '自动还原未成功，请勿继续写入；' + undoHint
    return { ok: false, error: `恢复失败：${e.message || e}。${extra}`, rolledBack, safetyIndex }
  }
}
