import plugin from '../../../lib/plugins/plugin.js'
import common from '../../../lib/common/common.js'
import { resolveBinding } from '../lib/resolve.js'
import { fillOne } from '../lib/fill.js'
import { offFillOne, POOL_ORDER } from '../lib/offfill.js'
import { listAllZzzTargets } from '../lib/enumerate.js'
import { mods } from '../lib/mods.js'
import { setUidAndQQ } from '../lib/groupUid.js'
import { COMMAND_PREFIX_SOURCE } from '../lib/commandPrefix.js'
import { backupGacha } from '../lib/gachaBackup.js'
import { previewRestore, restoreGachaBackup, readBackup, listBackups } from '../lib/gachaRestore.js'

// 与 Yunzai loader 的 zzzReg 规范化对齐：%抽卡补全 会被转成 #绝区零抽卡补全
const PREFIX = '^' + COMMAND_PREFIX_SOURCE
const ROLLBACK_LIST_REG = PREFIX + '抽卡回滚$'
const ROLLBACK_PREVIEW_REG = PREFIX + '抽卡回滚预览\\s*(\\d{1,3})$'
const ROLLBACK_RESTORE_REG = PREFIX + '抽卡回滚\\s*(\\d{1,3})$'

function fmtDetail(uid, stat, mode) {
  const lines = [`绝区零 UID ${uid} ${mode}`]
  for (const name of POOL_ORDER) {
    const s = stat[name]
    if (!s) continue
    const earliest = s.fullEarliest || s.earliestNew || '—'
    if (mode.includes('预览')) {
      lines.push(`${name}：现有 ${s.total - s.added} → 明细补后 ${s.total}（新增 ${s.added}），最早 ${s.existingEarliest || '—'} → ${earliest}`)
    } else {
      lines.push(`${name}：明细新增 ${s.added}，共 ${s.total}，最早 ${earliest}`)
    }
  }
  return lines
}

function contractAwareText(e, fallback) { return isContractError(e) ? e.message : fallback + (e?.message || e) }

function fmtOfficial(uid, stat) {
  const lines = [`绝区零 UID ${uid} 官方调配统计重建`]
  for (const name of POOL_ORDER) {
    const s = stat[name]
    if (!s) continue
    if (s.note === 'no-official') { lines.push(`${name}：官方无数据，保持原样`); continue }
    if (s.note === 'incomplete') {
      lines.push(`${name}：官方 S 阶梯不完整（拿到 ${s.ladderCount}/${s.sCountOfficial} 金），已跳过重建、保留原记录，避免抽数被撑大。请稍后重试或检查 Cookie/网络。`)
      continue
    }
    if (s.note === 'dry') {
      const pm = s.pityMatch ? 'pity✓' : 'pity✗'
      lines.push(`${name}：现有 ${s.existing} → 官方 ${s.officialTotal}（补 ${s.added}），S ${s.sCount}/${s.officialSCount} ${pm}，最早 ${s.earliestOld || '—'} → ${s.earliestNew || '—'}`)
    } else {
      lines.push(`${name}：现有 ${s.existing} → 已重建 ${s.rebuilt}（补 ${s.added}），官方总数 ${s.officialTotal}`)
    }
  }
  lines.push('')
  lines.push('说明：官方"调配统计"含全部历史（含 1.0 上半艾莲等），已按其序位重建，使图表 pity/总数与官方一致；缺失段用历史占位记录补足（图表不显示占位，仅用于 pity 计算）。')
  return lines
}

export class GachaFull extends plugin {
  constructor() {
    super({
      name: '[zzz-gacha-full]全量抽卡',
      dsc: '补全绝区零抽卡记录（明细 + 官方调配统计）',
      event: 'message',
      priority: 60,
      rule: [
        { reg: PREFIX + '全部抽卡补全预览$', fnc: 'allPreview' },
        { reg: PREFIX + '全部抽卡补全$', fnc: 'allFill' },
        { reg: PREFIX + '抽卡补全预览$', fnc: 'onePreview' },
        { reg: PREFIX + '抽卡补全$', fnc: 'oneFill' },
        { reg: PREFIX + '全部抽卡补全官方预览$', fnc: 'allOfficialPreview' },
        { reg: PREFIX + '全部抽卡补全官方$', fnc: 'allOfficial' },
        { reg: PREFIX + '抽卡补全官方预览$', fnc: 'oneOfficialPreview' },
        { reg: PREFIX + '抽卡补全官方$', fnc: 'oneOfficial' },
        { reg: ROLLBACK_PREVIEW_REG, fnc: 'rollbackPreview' },
        { reg: ROLLBACK_RESTORE_REG, fnc: 'rollbackRestore' },
        { reg: ROLLBACK_LIST_REG, fnc: 'rollbackList' },
      ],
    })
  }

  async _uid() {
    const m = await mods('group')
    const user = await m.NoteUser.create(this.e)
    const uid = user.getUid('zzz')
    if (!uid) { await this.reply('uid为空，请先绑定绝区零 Cookie 或扫码登录'); return null }
    if (this.e?.group_id) await setUidAndQQ(this.e.group_id, String(uid), this.e.user_id)
    return String(uid)
  }

  async oneFill() {
    let uid
    try { uid = await this._uid() } catch (e) { return this.reply(contractAwareText(e, '获取UID失败：')) }
    if (!uid) return false
    await this.reply(`开始补全 UID ${uid} 的抽卡记录（明细 + 官方调配统计，可能需要几分钟），请稍候…`)
    try {
      const ctx = await resolveBinding(this.e, uid, this.e.user_id)
      const m = await mods('gacha')
      // 整个用户动作只在写入前备份一次：回滚 1 就是这次补全前的完整状态
      backupGacha(m, uid)
      const detail = await fillOne(ctx, { dry: false, skipBackup: true })
      const lines = fmtDetail(uid, detail, '明细补全')
      if (ctx.ck) {
        const off = await offFillOne(ctx, { dry: false, skipBackup: true })
        lines.push('', ...fmtOfficial(uid, off))
      } else {
        lines.push('', '该账号无 Cookie，已跳过官方调配统计重建（仅明细）')
      }
      lines.push('', '写入前已自动备份；如需撤销，发送 %抽卡回滚 查看备份。')
      return this.reply(await common.makeForwardMsg(this.e, [lines.join('\n')], '抽卡补全完成'))
    } catch (e) { return this.reply(contractAwareText(e, '抽卡补全失败：')) }
  }

  async onePreview() {
    let uid
    try { uid = await this._uid() } catch (e) { return this.reply(contractAwareText(e, '获取UID失败：')) }
    if (!uid) return false
    await this.reply(`正在预览补全（不写盘）：UID ${uid}，请稍候…`)
    try {
      const ctx = await resolveBinding(this.e, uid, this.e.user_id)
      const detail = await fillOne(ctx, { dry: true })
      const lines = fmtDetail(uid, detail, '明细补全预览')
      if (ctx.ck) {
        const off = await offFillOne(ctx, { dry: true })
        lines.push('', ...fmtOfficial(uid, off))
      }
      lines.push('', '（预览未写入任何文件）')
      return this.reply(lines.join('\n'))
    } catch (e) { return this.reply(contractAwareText(e, '预览失败：')) }
  }

  async oneOfficial() {
    let uid
    try { uid = await this._uid() } catch (e) { return this.reply(contractAwareText(e, '获取UID失败：')) }
    if (!uid) return false
    await this.reply(`开始用官方调配统计重建 UID ${uid} 的抽卡记录，请稍候…`)
    try {
      const ctx = await resolveBinding(this.e, uid, this.e.user_id)
      const m = await mods('gacha')
      backupGacha(m, uid)
      const off = await offFillOne(ctx, { dry: false, skipBackup: true })
      const lines = fmtOfficial(uid, off)
      lines.push('', '写入前已自动备份；如需撤销，发送 %抽卡回滚 查看备份。')
      return this.reply(await common.makeForwardMsg(this.e, [lines.join('\n')], '官方抽卡重建完成'))
    } catch (e) { return this.reply(contractAwareText(e, '官方重建失败：')) }
  }

  async oneOfficialPreview() {
    let uid
    try { uid = await this._uid() } catch (e) { return this.reply(contractAwareText(e, '获取UID失败：')) }
    if (!uid) return false
    await this.reply(`正在预览官方调配统计重建（不写盘）：UID ${uid}，请稍候…`)
    try {
      const ctx = await resolveBinding(this.e, uid, this.e.user_id)
      const off = await offFillOne(ctx, { dry: true })
      return this.reply(fmtOfficial(uid, off).join('\n') + '\n\n（预览未写入任何文件）')
    } catch (e) { return this.reply(contractAwareText(e, '预览失败：')) }
  }

  async allFill() {
    if (!this.e.isMaster) return this.reply('该指令仅限主人使用')
    await this.reply('开始补全本机所有绝区零抽卡记录（明细 + 官方调配统计），可能需要较长时间，请稍候…')
    return this._runAll(false, true)
  }

  async allPreview() {
    if (!this.e.isMaster) return this.reply('该指令仅限主人使用')
    await this.reply('正在预览全机所有绝区零抽卡记录（不写盘），请稍候…')
    return this._runAll(true, true)
  }

  async allOfficial() {
    if (!this.e.isMaster) return this.reply('该指令仅限主人使用')
    await this.reply('开始用官方调配统计重建本机所有绝区零抽卡记录，请稍候…')
    return this._runAll(false, false)
  }

  async allOfficialPreview() {
    if (!this.e.isMaster) return this.reply('该指令仅限主人使用')
    await this.reply('正在预览全机官方调配统计重建（不写盘），请稍候…')
    return this._runAll(true, false)
  }

  _fmtBackupTime(ms) { return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ') }

  async _rollbackUid() {
    if (!this.e.isMaster) { await this.reply('该指令仅限主人使用'); return null }
    const m = await mods('gacha')
    let uid
    try { uid = await this._uid() } catch (e) { await this.reply(isContractError(e) ? e.message : '获取UID失败：' + (e.message || e)); return null }
    if (!uid) return null
    return { m, uid }
  }

  async rollbackList() {
    try {
      const got = await this._rollbackUid(); if (!got) return true
      const { m, uid } = got
      const rows = listBackups(m, uid)
      if (!rows.length) return this.reply(`UID ${uid} 当前没有抽卡备份。备份在补全/重建/回滚写入前自动生成，最多保留 10 份。`)
      const lines = [`UID ${uid} 的抽卡备份（最新在前，共 ${rows.length} 份）：`]
      for (let i = 0; i < Math.min(rows.length, 10); i++) {
        const r = readBackup(m, uid, i + 1)
        if (!r.ok) { lines.push(`#${i + 1} ${this._fmtBackupTime(rows[i].ms)} — 无法读取（${r.error}）`); continue }
        lines.push(`#${i + 1} ${this._fmtBackupTime(r.entry.ms)} 共 ${r.summary.total} 条；占位 ${r.summary.placeholders}，合成 S ${r.summary.synthetic}`)
        lines.push('    ' + Object.entries(r.summary.pools).map(([k, v]) => `${k} ${v}`).join(' / '))
      }
      lines.push('', '查看差异：%抽卡回滚预览 <序号>（只读）', '恢复记录：%抽卡回滚 <序号>（仅主人，写入前会自动再备份当前状态）')
      return this.reply(lines.join('\n'))
    } catch (e) { return this.reply(isContractError(e) ? e.message : '读取抽卡备份失败：' + (e.message || e)) }
  }

  async rollbackPreview() {
    try {
      const got = await this._rollbackUid(); if (!got) return true
      const { m, uid } = got
      const mm = (this.e.msg || '').trim().match(ROLLBACK_PREVIEW_REG)
      const index = Number(mm?.[1])
      const p = previewRestore(m, uid, index)
      if (!p.ok) return this.reply(p.error || '无法预览该备份')
      const lines = [`UID ${uid} 回滚预览（只读，未写入也未创建备份）`, `目标：备份 #${p.index} ${this._fmtBackupTime(p.mtimeMs)}`, '', `当前：共 ${p.current.total} 条（占位 ${p.current.placeholders}，合成 S ${p.current.synthetic}）`, `目标：共 ${p.target.total} 条（占位 ${p.target.placeholders}，合成 S ${p.target.synthetic}）`]
      for (const k of new Set([...Object.keys(p.current.pools), ...Object.keys(p.target.pools)])) {
        const a = p.current.pools[k] || 0, b = p.target.pools[k] || 0
        lines.push(`${k}：${a} → ${b}${a === b ? '' : `（${b > a ? '+' : ''}${b - a}）`}`)
      }
      lines.push('', '确认恢复请发送：%抽卡回滚 ' + p.index + '（仅主人）。写入前会自动备份当前记录。')
      return this.reply(lines.join('\n'))
    } catch (e) { return this.reply(isContractError(e) ? e.message : '回滚预览失败：' + (e.message || e)) }
  }

  async rollbackRestore() {
    try {
      const got = await this._rollbackUid(); if (!got) return true
      const { m, uid } = got
      const mm = (this.e.msg || '').trim().match(ROLLBACK_RESTORE_REG)
      const index = Number(mm?.[1])
      const r = await restoreGachaBackup(m, uid, index)
      if (!r.ok) return this.reply(`回滚失败：${r.error}`)
      return this.reply([`UID ${uid} 已恢复到备份 #${r.index}（${this._fmtBackupTime(r.targetMtime || Date.now())}），共 ${r.after.total} 条。`, `恢复前记录共 ${r.before.total} 条，已保存为安全备份 #${r.safetyIndex}。`, r.undoHint, '如需撤销本次恢复：先 %抽卡回滚预览 ' + r.safetyIndex + ' 核对，再发送 %抽卡回滚 ' + r.safetyIndex + '。'].join('\n'))
    } catch (e) { return this.reply(isContractError(e) ? e.message : '回滚失败：' + (e.message || e)) }
  }

  async _runAll(dry, withDetail) {
    let targets
    try { targets = await listAllZzzTargets() } catch (e) { return this.reply(contractAwareText(e, '枚举绑定失败：')) }
    if (!targets.length) return this.reply('未发现任何已绑定的绝区零账号')
    const lines = []
    let ok = 0, fail = 0
    for (const t of targets) {
      try {
        const ctx = await resolveBinding(this.e, t.uid, t.ownerQq)
        const gm = await mods('gacha')
        if (!dry) backupGacha(gm, t.uid)
        if (withDetail) await fillOne(ctx, { dry, skipBackup: true })
        let line = `${t.uid} ✓`
        if (ctx.ck) {
          const off = await offFillOne(ctx, { dry, skipBackup: true })
          const parts = POOL_ORDER.filter((n) => off[n]).map((n) => {
            const s = off[n]
            if (s.note === 'incomplete') return `${n} 阶梯不全(${s.ladderCount}/${s.sCountOfficial})已跳过`
            return `${n} ${s.rebuilt || s.existing}/${s.officialTotal || s.existing}`
          })
          line += ' ' + parts.join('，')
        } else {
          line += ' （无Cookie，仅明细）'
        }
        ok++
        lines.push(line)
      } catch (e) { fail++; lines.push(`${t.uid} ✗ ${e.message || e}`) }
    }
    const head = `全部${dry ? '预览' : '补全'}完成：成功 ${ok}，失败 ${fail}，共 ${targets.length} 个UID`
    return this.reply(await common.makeForwardMsg(this.e, [head, ...lines], dry ? '全部抽卡补全预览' : '全部抽卡补全结果'))
  }
}

export default GachaFull
