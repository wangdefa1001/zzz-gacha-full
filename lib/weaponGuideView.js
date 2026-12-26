// 代理人「音擎图鉴」数据层：与角色图鉴共用 Nanoka 缓存与黑黄口径，图片全内联 data URI。
import { getJson, isBossSheet, resolveCharId, artPathFor, getCurrentRevision, localUi } from './nanoka.js'
import { ImageSet } from './imageSet.js'
import { perfNow, roundMs } from './perf.js'

const SUB_LABELS = {
  'CRIT Rate': '暴击率', 'CRIT DMG': '暴击伤害', 'ATK': '攻击力',
  'ATK%': '攻击力%', 'HP%': '生命值%', 'DEF%': '防御力%',
  'Anomaly Mastery': '异常掌控', 'Anomaly Proficiency': '异常精通',
  'DEF': '防御力', 'HP': '生命值',
  'Impact': '冲击力', 'Energy Regen': '能量自动回复', 'PEN Ratio': '穿透率',
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 保留 Nanoka 的颜色高亮，过滤调试占位并转义 */
function rich(s) {
  const raw = layoutText(s)
    .replace(/<Term:(\d+)>/g, '[$1]')
    .replace(/<IconMap:[^>]*>/g, '')
  let out = ''
  let last = 0
  const re = /<color=(#[0-9a-fA-F]{6})>([\s\S]*?)<\/color>/g
  let m
  while ((m = re.exec(raw)) !== null) {
    out += esc(raw.slice(last, m.index))
    out += `<span class="hl" style="color:${m[1]}">${esc(m[2])}</span>`
    last = re.lastIndex
  }
  out += esc(raw.slice(last))
  return out.replace(/\r?\n/g, '<br>')
}

function clean(s) {
  return String(s || '')
    .replace(/<color=[^>]*>/g, '')
    .replace(/<\/color>/g, '')
    .replace(/<IconMap:[^>]*>/g, '')
    .replace(/<Term:(\d+)>/g, '[$1]')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
}
function layoutText(s) {
  return String(s || '')
    .replace(/\{LAYOUT_CONSOLECONTROLLER[^}]*\}\{LAYOUT_FALLBACK#([^}]+)\}/g, '$1')
    .replace(/\{(?:LAYOUT_CONSOLE|LAYOUT_FALLBACK)[^}]*\}/g, '')
}

function fmtQty(id, qty) {
  return String(id) === '10' ? Number(qty).toLocaleString('en-US') : String(qty)
}

/** 与 Nanoka 前端一致的突破阶段：每 10 级晋升一次（0~5） */
function stageOf(level) {
  return Number(level) >= 50 ? '5'
    : Number(level) >= 40 ? '4'
      : Number(level) >= 30 ? '3'
        : Number(level) >= 20 ? '2'
          : Number(level) >= 10 ? '1' : '0'
}

/** 按 Nanoka 前端 kt() 公式计算主/副属性：主属性随等级 rate + 晋升 star_rate，副属性随晋升 rand_rate */
function calcStat(prop, level, d) {
  const v = Number(prop?.value ?? 0)
  const fmt = String(prop?.format ?? '')
  const st = d?.stars?.[stageOf(level)] || {}
  const rate = Number(d?.level?.[String(level)]?.rate ?? 0)
  const main = v + v * rate / 1e4 + v * Number(st.star_rate ?? 0) / 1e4
  const sub = v + v * Number(st.rand_rate ?? 0) / 1e4
  const fmtVal = (x) => fmt.includes('%') ? (Math.floor(x) / 100 + '%') : String(Math.floor(x))
  return { main: fmtVal(main), sub: fmtVal(sub) }
}

function norm(s) {
  return String(s || '').trim().toLowerCase().replace(/[「」『』【】\s·\-_]/g, '')
}

/** 把 R1~R5 描述里逐级变化的绿色数值按位置合并成「25% / 31.5% / ...」 */
function mergeRefineDescs(rawList) {
  const list = rawList.filter(Boolean)
  if (!list.length) return ''
  if (list.length === 1) return rich(list[0])
  const re = /<color=(#[0-9a-fA-F]{6})>([\s\S]*?)<\/color>/g
  const slots = list.map((raw) => {
    const vals = []
    for (const m of String(raw).matchAll(re)) {
      if (m[1].toUpperCase() === '#2BAD00') vals.push(m[2])
    }
    return vals
  })
  const n = Math.min(...slots.map((s) => s.length))
  if (!n) return rich(list.at(-1))
  let i = 0
  const merged = String(list[0]).replace(re, (full, hex, inner) => {
    if (hex.toUpperCase() !== '#2BAD00' || i >= n) return full
    const vals = slots.map((s) => s[i]).join(' / ')
    i++
    return `<color=${hex}>${vals}</color>`
  })
  return rich(merged)
}

/** 音擎名 -> 武器 ID */
async function resolveWeaponByName(name) {
  const key = norm(name)
  if (!key) return null
  const ws = await getJson('weapon.json')
  if (/^\d{4,6}$/.test(key) && ws?.[key]) return key
  // 精确匹配中文名 / 英文名 / 别名
  for (const [id, w] of Object.entries(ws || {})) {
    const zh = typeof w.zh === 'string' ? w.zh : (w.zh?.name || '')
    const cands = [zh, w.en, w.name, w.code_name].filter(Boolean)
    if (cands.some((x) => norm(x) === key)) return String(id)
  }
  // 去引号后的包含匹配（如输入带「」或不带「」）
  for (const [id, w] of Object.entries(ws || {})) {
    const zh = typeof w.zh === 'string' ? w.zh : (w.zh?.name || '')
    if (norm(zh) && (norm(zh).includes(key) || key.includes(norm(zh)))) return String(id)
  }
  return null
}

/** 角色名（含外号） -> 专武 ID：按 Nanoka 图标 Weapon_<S|A>_<角色ID> 精确匹配 */
async function resolveWeaponByChar(charName) {
  const id = await resolveCharId(charName)
  if (!id) return null
  const ws = await getJson('weapon.json')
  for (const [wid, w] of Object.entries(ws || {})) {
    const m = /Weapon_[SA]_(\d{4})$/i.exec(String(w?.icon || ''))
    if (m && m[1] === String(id)) return String(wid)
  }
  return null
}

/**
 * 构建音擎图鉴视图。
 * @param query 角色名或音擎名
 * @param byChar 是否按「角色专武」解析
 */
export async function buildWeaponGuideView(query, byChar = false) {
  const t0 = perfNow()
  const images = new ImageSet()
  const wid = byChar ? await resolveWeaponByChar(query) : await resolveWeaponByName(query)
  if (!wid) {
    return { notFound: true, error: byChar ? `未找到「${query}」的专属音擎` : `未找到音擎「${query}」，请检查名字` }
  }
  let d, ws, chars, items
  try {
    [d, ws, chars, items] = await Promise.all([
      getJson(`zh/weapon/${wid}.json`),
      getJson('weapon.json'),
      getJson('character.json'),
      // 物品中文名表较大（1.2MB），拉取失败时降级为 ID 显示，不阻断整张图鉴
      getJson('zh/item.json').catch(() => ({})),
    ])
  } catch (e) {
    return { error: `音擎资料获取失败：${e.message || e}` }
  }
  if (!d || !d.name) return { error: `音擎「${query}」的资料暂不可用` }

  const w = ws?.[wid] || {}
  const icons = new Set()
  const iconName = (field) => {
    const n = String(field || '').split('/').pop().replace(/\.(png|webp)$/i, '')
    if (n) icons.add(n)
    return n
  }
  const artFile = artPathFor({ kind: 'weapon', icon: iconName(d.code_name || w.icon) })
  const artUrl = images.addFile(artFile)

  // 稀有度、类型、专属代理人
  const rarity = Number(d.rarity || w.rank)
  const rankLabel = rarity === 4 ? 'S 级音擎' : rarity === 3 ? 'A 级音擎' : 'B 级音擎'
  const typeLabel = Object.values(d.weapon_type || {})[0] || ''
  const ownerId = /Weapon_[SA]_(\d{4})$/i.exec(String(d.code_name || w.icon || ''))?.[1] || ''
  // 保留旧版的显示名：角色资料中的全名优先，轻量的 character.json 仅作后备。
  let ownerName = ''
  if (ownerId) {
    try {
      const oc = await getJson(`zh/character/${ownerId}.json`)
      ownerName = oc?.partner_info?.full_name || ''
    } catch { /* 使用轻量索引的字面名 */ }
  }
  if (!ownerName) ownerName = chars?.[ownerId]?.zh || chars?.[ownerId]?.name || ''

  // 基础 / 满级属性（按 Nanoka 突破公式）
  const baseAtk = calcStat(d.base_property, 0, d).main
  const maxAtk = calcStat(d.base_property, 60, d).main
  const randProp = d.rand_property || {}
  const randName = randProp.name || SUB_LABELS[w.sub] || w.sub || ''
  const randStages = [0, 10, 20, 30, 40, 50].map((lv) => ({ lv: String(lv), val: calcStat(randProp, lv, d).sub }))
  const randDisplay = randName ? `${randName} ${randStages.map((s) => s.val).join(' / ')}` : ''

  // 音擎效果（talents 1-5 合并为一段，逐级数值用 / 分隔）
  const tKeys = Object.keys(d.talents || {}).sort((a, b) => Number(a) - Number(b))
  const skillName = tKeys.length ? clean(d.talents[tKeys.at(-1)]?.name) : ''
  const effectDesc = mergeRefineDescs(tKeys.map((k) => d.talents[k]?.desc))

  // 背景故事
  const story = String(d.desc || '').split(/\n\n+/).map(clean).filter(Boolean)
  const brief = clean(d.desc3 || d.desc2 || '')

  // 突破材料按等级分开（5 段依次对应 20 / 30 / 40 / 50 / 60 级突破）
  const stageLevels = ['20', '30', '40', '50', '60']
  const matStages = String(d.materials || '').split('|').map((stage, idx) => {
    const totals = {}
    for (const pair of stage.split(',')) {
      const [k, q] = pair.split(':')
      if (k && Number(q) > 0) totals[k] = (totals[k] || 0) + Number(q)
    }
    return {
      level: stageLevels[idx] || String((idx + 2) * 10),
      coin: fmtQty('10', totals['10'] || 0),
      items: Object.keys(totals).filter((k) => k !== '10').sort((a, b) => Number(a) - Number(b)).map((k) => {
        const field = items?.[k]?.icon || ''
        return {
          name: items?.[k]?.name || k,
          qty: fmtQty(k, totals[k]),
          icon: iconName(field),
          boss: isBossSheet(field),
        }
      }),
    }
  })

  const urlOf = (n) => {
    if (!n) return ''
    const p = localUi(n)
    if (p) return images.addFile(p)
    images.missing.add(n)
    return ''
  }
  for (const n of icons) urlOf(n)

  return {
    diagnostics: { images: images.count, imageBytes: images.bytes, missingIcons: images.missing.size, assetRevision: getCurrentRevision(), buildMs: roundMs(perfNow() - t0) },
    iconCss: images.css,
    name: d.name,
    shortName: ownerName ? String(ownerName).split('·')[0].split(' ')[0] : '',
    artUrl,
    rankLabel,
    typeLabel,
    ownerName,
    baseAtk,
    maxAtk,
    randName,
    randDisplay,
    randStages,
    brief,
    story,
    skillName,
    effectDesc,
    matStages: matStages.map((s) => Object.assign({}, s, {
      items: s.items.map((m) => Object.assign({}, m, { url: urlOf(m.icon) })),
    })),
  }
}
