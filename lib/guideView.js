// 代理人图鉴数据层：从本地快照汇总角色资料，图片按唯一 CSS 类引用。
// 口径与预览版 v9 一致：单图一图流，不做分页。
import { mods } from './mods.js'
import {
  getJson, uiFromField, isBossSheet, resolveCharId, artPathFor, localUi, getCurrentRevision, isPresentationArt,
} from './nanoka.js'
import { ImageSet } from './imageSet.js'
import { perfNow, roundMs } from './perf.js'

const ROLE_LABELS = {
  1: '强攻', 2: '击破', 3: '异常', 4: '支援', 5: '防护', 6: '命破', 7: '锋御',
}
const ELEMENT_LABELS = {
  200: '物理', 201: '火', 202: '冰', 203: '电', 204: '风', 205: '以太', 300: '流明',
}
const CAMP_LABELS = {
  1: '狡兔屋', 2: '维多利亚家政', 3: '白祇重工', 4: '六分街', 5: '奥波勒斯小队',
  6: '对空六课', 7: '刑侦特勤组', 8: '天琴座', 9: '反舌鸟', 10: '云岿山', 11: '怪啖屋',
}
const SUB_LABELS = {
  'CRIT Rate': '暴击率', 'CRIT DMG': '暴击伤害', 'ATK': '攻击力',
  'ATK%': '攻击力%', 'HP%': '生命值%', 'DEF%': '防御力%',
  'Anomaly Mastery': '异常掌控', 'Anomaly Proficiency': '异常精通',
  'DEF': '防御力', 'HP': '生命值',
  'Impact': '冲击力', 'Energy Regen': '能量自动回复', 'PEN Ratio': '穿透率',
}
// 与 Nanoka 前端 nodes/9.* 的 ho 表一致
const PRIO_SKILL = {
  0: ['普通攻击', 'Icon_Normal'],
  1: ['特殊技', 'IconRoleSkillKeySpecialV2'],
  2: ['闪避', 'Icon_Evade'],
  3: ['连携技', 'Icon_UltimateReady'],
  5: ['核心技能', 'Icon_CoreSkill'],
  6: ['支援攻击', 'Icon_Switch'],
}
const KEY_LABELS = {
  Icon_Normal: '普攻',
  Icon_Evade: '闪避',
  Icon_Special: '特殊技',
  Icon_SpecialReady: '强化特殊技',
  Icon_QTE: '连携技',
  Icon_UltimateReady: '终结技',
  Icon_Switch: '切换角色',
}

/**  去掉上游的布局占位标记；摇杆说明只保留一个可读文本，不能把内部标签带到图片上。 */
function layoutText(s) {
  return String(s || '')
    .replace(/\{LAYOUT_CONSOLECONTROLLER[^}]*\}\{LAYOUT_FALLBACK#([^}]+)\}/g, '$1')
    .replace(/\{(?:LAYOUT_CONSOLE|LAYOUT_FALLBACK)[^}]*\}/g, '')
}

function clean(s) {
  return layoutText(s)
    .replace(/<color=[^>]*>/g, '')
    .replace(/<\/color>/g, '')
    .replace(/<IconMap:[^>]*>/g, '')
    .replace(/<Term:(\d+)>/g, '[$1]')
    .replace(/\{LAYOUT_CONSOLE[^}]*\}/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

function fmtQty(id, qty) {
  return String(id) === '10' ? Number(qty).toLocaleString('en-US') : String(qty)
}

/** 把 <IconMap:...>（条件）转换成例图风格的按键标签 */
function moveKeys(desc) {
  const parts = []
  for (const seg of layoutText(desc).split(';')) {
    const m = /^\s*<IconMap:([^>]+)>(.*)$/.exec(seg.trim())
    if (!m) continue
    const tag = KEY_LABELS[m[1]] || m[1]
    parts.push('【' + tag + '】' + m[2].trim())
  }
  return parts.join('；')
}

/** 汇总材料总量并按「丁尼 + 其他」输出 */
async function materialChips(tot, items, icons) {
  const keys = Object.keys(tot || {})
  const out = []
  for (const k of keys) {
    if (String(k) === '10') continue // 丁尼单独在行首标总量
    const field = items?.[k]?.icon || ''
    const iconName = String(field).split('/').pop().replace(/\.(png|webp)$/i, '')
    if (iconName) icons.add(iconName)
    out.push({
      id: k,
      name: items?.[k]?.name || k,
      qty: fmtQty(k, tot[k]),
      icon: iconName,
      boss: isBossSheet(field),
    })
  }
  // 丁尼排最前，其余按 ID 排，保证多角色顺序稳定
  out.sort((a, b) => (a.id === '10' ? -1 : b.id === '10' ? 1 : Number(a.id) - Number(b.id)))
  return out
}

/**
 * 构建代理人图鉴视图。
 * @param charName 角色名/别名
 * @returns { error } 或完整的图鉴模板数据
 */
export async function buildGuideView(charName) {
  const t0 = perfNow()
  const id = await resolveCharId(charName)
  if (!id) return { notFound: true, error: `未找到角色「${charName}」，请检查名字或别名` }
  const images = new ImageSet()

  let d, chars, weapons, equipment, items
  try {
    [d, chars, weapons, equipment, items] = await Promise.all([
      getJson(`zh/character/${id}.json`),
      getJson('character.json'),
      getJson('weapon.json'),
      getJson('equipment.json'),
      // 物品中文名表较大（1.2MB），拉取失败时降级为 ID 显示，不阻断整张图鉴
      getJson('zh/item.json').catch(() => ({})),
    ])
  } catch (e) {
    return { error: `图鉴数据获取失败：${e.message || e}` }
  }
  if (!d || !d.partner_info) return { error: `角色「${charName}」的图鉴资料暂不可用` }

  const meta = chars?.[id] || {}
  const icons = new Set()
  const addIcon = (field) => {
    const name = String(field || '').split('/').pop().replace(/\.(png|webp)$/i, '')
    if (name) icons.add(name)
  }

  // 角色框：基础信息 + 基础属性 + 进阶属性
  const pi = d.partner_info || {}
  const st = d.stats || {}
  const infoRows = [
    ['特性', ROLE_LABELS[meta.type] || ''],
    ['属性', ELEMENT_LABELS[meta.element] || ''],
    ['生日', pi.birthday || ''],
    ['归属', CAMP_LABELS[meta.camp] || ''],
    ['身高', pi.stature ? pi.stature + 'cm' : ''],
    ['性别', pi.gender || ''],
  ].filter(([, v]) => v)
  const baseRows = [
    ['基础生命', st.hp_max], ['基础攻击', st.attack], ['基础防御', st.defence],
  ].filter(([, v]) => v !== undefined && v !== null)
  const extraRows = [
    ['基础冲击力', st.break_stun],
    ['基础暴击率', st.crit !== undefined ? (st.crit / 100).toFixed(1) + '%' : ''],
    ['基础暴击伤害', st.crit_damage !== undefined ? (st.crit_damage / 100).toFixed(1) + '%' : ''],
    ['基础能量自动回复', st.sp_recover],
  ].filter(([, v]) => v !== undefined && v !== null && v !== '')

  // 角色介绍（分段）
  const introParas = String(pi.profile_desc || '').split(/\n\n+/).map(clean).filter(Boolean)
  const intro = introParas.map((p) => ({ text: p, think: p.startsWith('思考：') }))

  // 装束头像标
  const skins = []
  for (const s of Object.values(d.skin || {})) {
    const img = String(s.image || '')
    const circle = img.replace(/^IconRole/, 'IconRoleCircle')
    addIcon(circle)
    addIcon(img)
    skins.push({
      name: String(s.name || '').split(': ').pop(),
      icon: circle,
      fallback: img,
    })
  }

  // 常用音擎：Nanoka 专武图标名固定为 Weapon_<S|A>_<角色ID>，按 ID 精确匹配；
  // 个别新角色暂无对应图标时，退回英文描述中出现角色 code 的条目。
  const code = String(meta.code || d.code_name || '').toLowerCase()
  let weaponEntry = null
  for (const [wid, wv] of Object.entries(weapons || {})) {
    const m = /Weapon_[SA]_(\d{4})$/i.exec(String(wv?.icon || ''))
    if (m && m[1] === String(id)) { weaponEntry = [wid, wv]; break }
  }
  if (!weaponEntry) {
    const candidates = Object.entries(weapons || {}).filter(([, w]) =>
      code && String(w?.desc || '').toLowerCase().includes(code))
    candidates.sort((a, b) => (Number(b[1]?.rank) || 0) - (Number(a[1]?.rank) || 0))
    weaponEntry = candidates[0] || null
  }
  let weapon = null
  if (weaponEntry) {
    const [wid, wv] = weaponEntry
    addIcon(wv.icon)
    const rank = Number(wv.rank)
    weapon = {
      id: wid,
      name: typeof wv.zh === 'string' ? wv.zh : (wv.zh?.name || wv.name || wv.en || ''),
      icon: String(wv.icon || '').split('/').pop().replace(/\.(png|webp)$/i, ''),
      atk: wv.atk || '',
      sub: SUB_LABELS[wv.sub] || wv.sub || '',
      rank: rank === 4 ? 'S 级专武' : rank === 3 ? 'A 级专武' : 'B 级音擎',
    }
  }

  // 常用驱动盘：按「4件套 + 2件套」组合
  const f = d.fairy_recommend || {}
  const combos = []
  const suitName = (sid) => equipment?.[String(sid)]?.zh?.name || String(sid)
  const suitIcon = (sid) => {
    const field = equipment?.[String(sid)]?.icon || ''
    addIcon(field)
    return String(field).split('/').pop().replace(/\.(png|webp)$/i, '')
  }
  const addCombo = (tag, sids, pcs) => {
    if (!sids || sids.length < 2) return
    combos.push({
      tag,
      suits: sids.map((sid, i) => ({
        name: suitName(sid),
        icon: suitIcon(sid),
        pieces: pcs[i],
      })),
    })
  }
  if (f.slot4 && f.slot2) addCombo('主推', [f.slot4, f.slot2], [4, 2])
  for (const b of f.alt_build || []) {
    const sl = b?.suit_list || []
    if (sl.length >= 2) addCombo('备选', [sl[0], sl[1]], [4, 2])
  }

  // 推荐驱动盘词条
  const propMap = {}
  for (const p of [f.part4, f.part5, f.part6, f.part_sub]) {
    if (p?.prop) propMap[p.prop] = p.name
  }
  const slotRows = [['4号位', f.part4], ['5号位', f.part5], ['6号位', f.part6]]
    .filter(([, p]) => p)
    .map(([no, p]) => {
      addIcon(p.icon)
      return { no, name: p.name, icon: String(p.icon || '').split('/').pop().replace(/\.(png|webp)$/i, '') }
    })
  const subProps = (f.part_sub_list || []).map((x) => propMap[x] || String(x))

  // 材料总量（突破 / 技能）
  const lvTotal = {}, skTotal = {}
  for (const lv of Object.values(d.level || {})) {
    for (const [k, q] of Object.entries(lv?.materials || {})) lvTotal[k] = (lvTotal[k] || 0) + q
  }
  for (const mats of Object.values(d.passive?.materials || {})) {
    for (const [k, q] of Object.entries(mats || {})) skTotal[k] = (skTotal[k] || 0) + q
  }
  const lvMats = await materialChips(lvTotal, items, icons)
  const skMats = await materialChips(skTotal, items, icons)

  // 技能升级优先级（带图标）
  const prio = (d.skill_priority || [])[0] || {}
  const prioGroups = []
  for (const [label, key] of [['第一优先', 'first_priority'], ['第二优先', 'second_priority'], ['第三优先', 'third_priority']]) {
    const list = (prio[key] || []).map((i) => PRIO_SKILL[i]).filter(Boolean)
    if (!list.length) continue
    icons.add(list[0][1])
    prioGroups.push({ label, skills: list.map(([name, icon]) => ({ name, icon })) })
  }

  // 招式列表（skill_list）
  const moves = Object.values(d.skill_list || {}).map((m) => ({
    name: m.name || '',
    keys: moveKeys(m.desc),
  })).filter((m) => m.name)

  // 意象影画（1-6）：Nanoka 里是 {'1': {...}, ...}，也可能是数组
  const talentVals = Array.isArray(d.talent)
    ? d.talent
    : Object.keys(d.talent || {}).sort((a, b) => Number(a) - Number(b)).map((k) => d.talent[k])
  const talents = talentVals.map((t, i) => ({
    no: i + 1,
    name: clean(t?.name),
    desc: clean(t?.desc).slice(0, 240),
  })).filter((t) => t.name || t.desc)

  // 展示图走新包的预生成缩略图；旧包 / 缺失时才回退。
  // 不再让 ZZZ-Plugin 的原始立绘进入 HTML。
  const artIcon = String(meta.icon || d.icon || '').split('/').pop().replace(/\.(png|webp)$/i, '')
  const artFile = artPathFor({ icon: artIcon, id, roleId: id })
  const artClass = images.addFile(artFile)
  const urlOf = (name) => {
    if (!name) return ''
    const hit = localUi(name)
    if (hit) return images.addFile(hit)
    images.missing.add(name)
    return ''
  }
  for (const name of icons) urlOf(name)
  const artUrl = artClass

  return {
    diagnostics: { images: images.count, imageBytes: images.bytes, missingIcons: images.missing.size, assetRevision: getCurrentRevision(), buildMs: roundMs(perfNow() - t0) },
    iconCss: images.css,
    name: pi.full_name || d.name || charName,
    shortName: String(pi.full_name || d.name || charName).split('·')[0].split(' ')[0],
    version: meta.code || d.code_name || '',
    artUrl,
    artExtra: isPresentationArt(artFile) ? 'wide' : '',
    infoRows,
    baseRows,
    extraRows,
    intro,
    skins: skins.map((s) => ({
      name: s.name,
      url: urlOf(s.icon) || urlOf(s.fallback),
    })).filter((s) => s.url),
    weapon: weapon ? Object.assign({}, weapon, { url: urlOf(weapon.icon) }) : null,
    combos: combos.map((c) => ({
      tag: c.tag,
      suits: c.suits.map((s) => Object.assign({}, s, { url: urlOf(s.icon) })),
    })),
    slotRows: slotRows.map((s) => Object.assign({}, s, { url: urlOf(s.icon) })),
    subProps,
    lvCoin: fmtQty('10', lvTotal['10'] || 0),
    skCoin: fmtQty('10', skTotal['10'] || 0),
    lvMats: lvMats.map((x) => Object.assign({}, x, { url: urlOf(x.icon) })),
    skMats: skMats.map((x) => Object.assign({}, x, { url: urlOf(x.icon) })),
    prioGroups: prioGroups.map((g) => ({
      label: g.label,
      skills: g.skills.map((s) => Object.assign({}, s, { url: urlOf(s.icon) })),
    })),
    moves,
    talents,
  }
}

export { clean, PRIO_SKILL, KEY_LABELS }
