// 练度群排名数据层：复用 ZZZ-Plugin 的面板缓存、群成员映射、头像/武器图缓存。
// 不修改 ZZZ 源码，全部走 mods() 惰性导入的模块。
import fs from 'node:fs'
import fetch from 'node-fetch'
import { mods } from './mods.js'
import { getUid2QQsMapping, syncFromGroupMembers } from './groupUid.js'
import { fetchWithTimeout } from './httpJson.js'
import { checkPanelAvatarShape, UpstreamContractError } from './upstreamContract.js'

const SKILL_NAMES = ['普攻', '闪避', '支援', '特殊', '连携', '核心']

/** 把本地图片路径读成内联 data URI（渲染 HTML base 不固定，必须内联） */
function toDataUri(file) {
  if (!file || typeof file !== 'string') return ''
  try {
    if (!fs.existsSync(file)) return ''
    const ext = (file.split('.').pop() || 'png').toLowerCase()
    const mime = ext === 'webp' ? 'image/webp' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/png'
    const buf = fs.readFileSync(file)
    return `data:${mime};base64,${buf.toString('base64')}`
  } catch { return '' }
}

/** 网络图片 URL 读成 data URI（QQ 头像用） */
async function urlToDataUri(url) {
  if (!url || typeof url !== 'string') return ''
  try {
    const res = await fetchWithTimeout(fetch, url, {}, 10000)
    const buf = Buffer.from(await res.arrayBuffer())
    const ct = res.headers?.get?.('content-type') || ''
    const mime = ct.includes('image') ? ct.split(';')[0] : 'image/png'
    return `data:${mime};base64,${buf.toString('base64')}`
  } catch { return '' }
}

/** 加权分：面板分 + 音擎S+10/A+4 + 音擎等级/10 + (精炼-1) + 职业契合6 + 套装数×2（参考 Lotus） */
function weightedScore(avatar, drive) {
  let score = drive
  const w = avatar.weapon
  if (w) {
    if (w.rarity === 'S') score += 10
    else if (w.rarity === 'A') score += 4
    score += Math.floor((Number(w.level) || 0) / 10)
    score += Math.max(0, (Number(w.star) || 1) - 1)
    if (w.profession && avatar.avatar_profession && w.profession === avatar.avatar_profession) score += 6
  }
  const sets = new Set()
  for (const e of (avatar.equip || [])) {
    const suit = e?.equip_suit || e?.suit
    if (Array.isArray(suit)) for (const s of suit) if (s?.suit_id || s?.id) sets.add(s.suit_id || s.id)
    else if (suit?.suit_id || suit?.id) sets.add(suit.suit_id || suit.id)
  }
  score += Math.min(3, sets.size) * 2
  return score
}

/**
 * 构建练度群排名。
 * @param e Yunzai 事件（取群号、群成员）
 * @param charName 角色名/别名（必填）
 * @param opts { weighted: 是否按加权分排序, limit: 显示人数, offset: 分页起点 }
 */
export async function buildPanelRank(e, charName, opts = {}) {
  const m = await mods('panelRank')
  const groupId = String(e?.group_id || '')
  if (!groupId) return { error: '请在群聊中使用该命令' }
  const limit = Math.max(1, Math.min(15, Number(opts.limit) || 15))
  const offset = Math.max(0, Number(opts.offset) || 0)

  // 角色名 -> id
  const targetId = m.charAliasToId(charName) || m.charNameToId(charName)
  if (!targetId) return { notFound: true, error: `未找到角色「${charName}」，请检查名字或别名` }

  // 群成员 UID 映射：本插件映射 + ZZZ 映射 + 群成员反查兜底
  let uid2qqs = await getUid2QQsMapping(groupId)
  let memberQqs = new Set()
  try {
    const map = await e.group?.getMemberMap?.() || new Map()
    memberQqs = new Set(Array.from(map.keys(), String))
  } catch { /* 拿不到群成员就不做退群过滤 */ }
  if (memberQqs.size) uid2qqs = await syncFromGroupMembers(e, memberQqs, uid2qqs)

  const rows = []
  for (const [uid, qqs] of Object.entries(uid2qqs)) {
    const ownerQq = (qqs || []).find((q) => !memberQqs.size || memberQqs.has(String(q)))
    if (!ownerQq) continue // 退群成员跳过
    // 个人显示开关
    const allowed = await m.isUserRankAllowed('ZZZ_PANEL_RANK', uid, groupId)
    if (!allowed) continue
    let panel
    try { panel = m.getPanelData(uid) } catch { continue }
    if (!Array.isArray(panel) || !panel.length) continue

    for (const raw of panel) {
      if (String(raw?.id) !== String(targetId)) continue
      let avatar
      try { avatar = new m.ZZZAvatarInfo(raw) } catch { continue }
      if (!avatar) continue
      const shape = checkPanelAvatarShape(avatar)
      if (!shape.ok) throw new UpstreamContractError(['panelRank'], ['面板字段: ' + shape.reason], 'ZZZ-Plugin 面板数据契约不兼容（' + shape.reason + '），已停止排行，未生成错误分数。')
      const drive = Number(avatar.proficiency_score) || 0
      const weighted = weightedScore(avatar, drive)
      // 技能等级：按 skill_type 顺序取 6 个
      const skills = SKILL_NAMES.map((_, i) => Number(avatar.skills?.[i]?.level) || 0)
      rows.push({
        uid: String(uid),
        qq: String(ownerQq),
        name: avatar.name_mi18n || charName,
        rank: Number(avatar.rank) || 0,
        skills,
        weaponName: avatar.weapon?.name || '未装配',
        weaponLevel: avatar.weapon?.level || 0,
        weaponStar: avatar.weapon?.star || 0,
        drive,
        weighted,
        avatar, // 供图片加载用
      })
    }
  }

  // 加载头像/武器图：QQ 头像优先，回退角色图；武器走 ZZZ 缓存(缺图回源)
  await Promise.all(rows.map(async (row) => {
    const a = row.avatar
    try {
      // 头像：优先对应 QQ 的头像
      let qqAvatar = ''
      try {
        const member = e.group?.pickMember?.(row.qq)
        const url = await member?.getAvatarUrl?.()
        if (url) qqAvatar = await urlToDataUri(url)
      } catch { /* 取不到 QQ 头像就回退角色图 */ }
      row.avatarUrl = qqAvatar || toDataUri(await m.getSmallSquareAvatar(a.id)) || toDataUri(await m.getSquareAvatar(a.id))
      if (a.weapon) {
        if (!a.weapon.square_icon) await a.weapon.get_assets?.()
        row.weaponUrl = toDataUri(a.weapon.square_icon) || toDataUri(await m.getWeaponImage(a.weapon.id))
      }
    } catch { /* 图加载失败不影响排名 */ }
  }))

  // 排序 + 分页
  const key = opts.weighted ? 'weighted' : 'drive'
  rows.sort((a, b) => (b[key] - a[key]) || (b.rank - a.rank))
  const total = rows.length
  const page = rows.slice(offset, offset + limit).map((r, i) => ({
    no: offset + i + 1,
    uid: r.uid, qq: r.qq, name: r.name, rank: r.rank,
    skills: r.skills, weaponName: r.weaponName, weaponLevel: r.weaponLevel, weaponStar: r.weaponStar,
    score: Number(r[key]).toFixed(2),
    avatarUrl: r.avatarUrl, weaponUrl: r.weaponUrl,
  }))

  return {
    title: `#${charName}面板`,
    charName,
    overview: `${opts.weighted ? '加权分' : '面板分'}排行 · 共 ${total} 人参与 · 本群内`,
    rows: page,
    total,
    hasNext: offset + limit < total,
    nextCmd: `%${charName}排名 ${Math.floor(offset / limit) + 2}`,
    weighted: !!opts.weighted,
  }
}
