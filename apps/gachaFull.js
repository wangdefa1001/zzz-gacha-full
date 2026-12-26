import plugin from '../../../lib/plugins/plugin.js'
import common from '../../../lib/common/common.js'
import { resolveBinding } from '../lib/resolve.js'
import { fillOne } from '../lib/fill.js'
import { offFillOne, POOL_ORDER } from '../lib/offfill.js'
import { listAllZzzTargets } from '../lib/enumerate.js'
import { mods } from '../lib/mods.js'
import { setUidAndQQ } from '../lib/groupUid.js'
import { COMMAND_PREFIX_SOURCE } from '../lib/commandPrefix.js'

// 与 Yunzai loader 的 zzzReg 规范化对齐：%抽卡补全 会被转成 #绝区零抽卡补全
const PREFIX = '^' + COMMAND_PREFIX_SOURCE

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
      ],
    })
  }

  async _uid() {
    const m = await mods()
    const user = await m.NoteUser.create(this.e)
    const uid = user.getUid('zzz')
    if (!uid) { await this.reply('uid为空，请先绑定绝区零 Cookie 或扫码登录'); return null }
    if (this.e?.group_id) await setUidAndQQ(this.e.group_id, String(uid), this.e.user_id)
    return String(uid)
  }

  async oneFill() {
    let uid
    try { uid = await this._uid() } catch (e) { return this.reply('获取UID失败：' + (e.message || e)) }
    if (!uid) return false
    await this.reply(`开始补全 UID ${uid} 的抽卡记录（明细 + 官方调配统计，可能需要几分钟），请稍候…`)
    try {
      const ctx = await resolveBinding(this.e, uid, this.e.user_id)
      const detail = await fillOne(ctx, { dry: false })
      const lines = fmtDetail(uid, detail, '明细补全')
      if (ctx.ck) {
        const off = await offFillOne(ctx, { dry: false })
        lines.push('', ...fmtOfficial(uid, off))
      } else {
        lines.push('', '该账号无 Cookie，已跳过官方调配统计重建（仅明细）')
      }
      return this.reply(await common.makeForwardMsg(this.e, [lines.join('\n')], '抽卡补全完成'))
    } catch (e) { return this.reply('抽卡补全失败：' + (e.message || e)) }
  }

  async onePreview() {
    let uid
    try { uid = await this._uid() } catch (e) { return this.reply('获取UID失败：' + (e.message || e)) }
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
    } catch (e) { return this.reply('预览失败：' + (e.message || e)) }
  }

  async oneOfficial() {
    let uid
    try { uid = await this._uid() } catch (e) { return this.reply('获取UID失败：' + (e.message || e)) }
    if (!uid) return false
    await this.reply(`开始用官方调配统计重建 UID ${uid} 的抽卡记录，请稍候…`)
    try {
      const ctx = await resolveBinding(this.e, uid, this.e.user_id)
      const off = await offFillOne(ctx, { dry: false })
      return this.reply(await common.makeForwardMsg(this.e, [fmtOfficial(uid, off).join('\n')], '官方抽卡重建完成'))
    } catch (e) { return this.reply('官方重建失败：' + (e.message || e)) }
  }

  async oneOfficialPreview() {
    let uid
    try { uid = await this._uid() } catch (e) { return this.reply('获取UID失败：' + (e.message || e)) }
    if (!uid) return false
    await this.reply(`正在预览官方调配统计重建（不写盘）：UID ${uid}，请稍候…`)
    try {
      const ctx = await resolveBinding(this.e, uid, this.e.user_id)
      const off = await offFillOne(ctx, { dry: true })
      return this.reply(fmtOfficial(uid, off).join('\n') + '\n\n（预览未写入任何文件）')
    } catch (e) { return this.reply('预览失败：' + (e.message || e)) }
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

  async _runAll(dry, withDetail) {
    let targets
    try { targets = await listAllZzzTargets() } catch (e) { return this.reply('枚举绑定失败：' + (e.message || e)) }
    if (!targets.length) return this.reply('未发现任何已绑定的绝区零账号')
    const lines = []
    let ok = 0, fail = 0
    for (const t of targets) {
      try {
        const ctx = await resolveBinding(this.e, t.uid, t.ownerQq)
        if (withDetail) await fillOne(ctx, { dry })
        let line = `${t.uid} ✓`
        if (ctx.ck) {
          const off = await offFillOne(ctx, { dry })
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
