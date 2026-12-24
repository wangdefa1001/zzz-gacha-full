// 代理人「天赋（技能与倍率）」与「命座（意象影画）」数据层。
// 与图鉴共用 Nanoka 缓存与黑黄口径，所有图片内联为 data URI。
import { getJson, getUi, toDataUri, resolveCharId } from './nanoka.js'
import { PRIO_SKILL, KEY_LABELS } from './guideView.js'

const SKILL_GROUPS = [
  ['basic', '普通攻击'],
  ['dodge', '闪避'],
  ['special', '特殊技'],
  ['chain', '连携技'],
  ['assist', '支援技'],
]
const PRIO_LABELS = ['第一优先', '第二优先', '第三优先']

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 把 Nanoka 富文本转成安全 HTML：保留颜色高亮与按键标签，去掉调试占位 */
function rich(s) {
  const raw = String(s || '')
    .replace(/\{LAYOUT_CONSOLE[^}]*\}/g, '')
    .replace(/<Term:(\d+)>/g, '[$1]')
  let out = ''
  let last = 0
  const re = /<color=(#[0-9a-fA-F]{6})>([\s\S]*?)<\/color>|<IconMap:([^>]+)>/g
  let m
  while ((m = re.exec(raw)) !== null) {
    out += esc(raw.slice(last, m.index))
    if (m[1]) out += `<span class="hl" style="color:${m[1]}">${esc(m[2])}</span>`
    else out += `<span class="key">【${esc(KEY_LABELS[m[3]] || m[3])}】</span>`
    last = re.lastIndex
  }
  out += esc(raw.slice(last))
  return out.replace(/\r?\n/g, '<br>')
}

/** 去掉富文本标签的纯文本，用于数值提取 */
function plain(s) {
  return String(s || '')
    .replace(/<color=[^>]*>/g, '')
    .replace(/<\/color>/g, '')
    .replace(/<IconMap:[^>]*>/g, '')
    .replace(/<Term:(\d+)>/g, '[$1]')
    .replace(/\{LAYOUT_CONSOLE[^}]*\}/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

async function loadBase(charName) {
  const id = await resolveCharId(charName)
  if (!id) return { error: `未找到角色「${charName}」，请检查名字或别名` }
  let d, chars
  try {
    [d, chars] = await Promise.all([
      getJson(`zh/character/${id}.json`),
      getJson('character.json'),
    ])
  } catch (e) {
    return { error: `资料获取失败：${e.message || e}` }
  }
  if (!d || !d.partner_info) return { error: `角色「${charName}」的资料暂不可用` }

  const pi = d.partner_info || {}
  const meta = chars?.[id] || {}
  const artFile = await getUi(String(d.icon || '').split('/').pop().replace(/\.(png|webp)$/i, ''))
  const artUrl = toDataUri(artFile)

  // 技能升级优先级（与 Nanoka 前端同一套索引映射）
  const prio = (d.skill_priority || [])[0] || {}
  const prioGroups = PRIO_LABELS.map((label, i) => {
    const key = ['first_priority', 'second_priority', 'third_priority'][i]
    const skills = (prio[key] || [])
      .map((idx) => PRIO_SKILL[idx])
      .filter(Boolean)
      .map(([name]) => name)
    return { label, text: skills.join(' > ') }
  }).filter((g) => g.text)

  const name = pi.full_name || d.name || charName
  return {
    id, d, meta, pi, name,
    shortName: String(name).split('·')[0].split(' ')[0],
    artUrl,
    prioGroups,
  }
}

/** %<角色名>天赋：技能与倍率 */
export async function buildTalentView(charName) {
  const base = await loadBase(charName)
  if (base.error) return base
  const { d, meta, artUrl, prioGroups, shortName, name } = base

  const groups = []
  for (const [key, label] of SKILL_GROUPS) {
    const items = (d.skill?.[key]?.description || [])
      .filter((it) => plain(it?.desc).length > 0)
      .map((it) => ({ name: plain(it.name), desc: rich(it.desc) }))
    if (items.length) groups.push({ label, items })
  }

  // 核心被动：取满级完整描述，并提取各等级绿色高亮数值作为成长一览
  const pLevels = Object.values(d.passive?.level || {}).sort((a, b) => (a.level || 0) - (b.level || 0))
  let passive = null
  if (pLevels.length) {
    const last = pLevels[pLevels.length - 1]
    const nums = pLevels.map((v) => {
      const m = String(v.desc?.[0] || '').match(/<color=#2BAD00>([^<]+)<\/color>/)
      return m ? m[1] : ''
    }).filter(Boolean)
    passive = {
      name: plain(last.name?.[0] || ''),
      desc: rich(last.desc?.[0] || ''),
      extraName: plain(last.name?.[1] || ''),
      extraDesc: rich(last.desc?.[1] || ''),
      growth: nums.length > 1 ? `等级成长：${nums.join(' → ')}` : '',
    }
  }

  return {
    kind: 'talent',
    name,
    shortName,
    artUrl,
    metaLine: `代理人天赋 · ${meta.code || d.code_name || ''}`,
    prioGroups,
    groups,
    passive,
  }
}

/** %<角色名>命座：意象影画 1-6 */
export async function buildMindscapeView(charName) {
  const base = await loadBase(charName)
  if (base.error) return base
  const { d, meta, artUrl, prioGroups, shortName, name } = base

  const talents = Object.entries(d.talent || {})
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([k, t]) => ({
      no: Number(t.level || k),
      name: plain(t.name),
      desc: rich(t.desc),
      story: plain(t.desc2),
    }))

  return {
    kind: 'mindscape',
    name,
    shortName,
    artUrl,
    metaLine: `意象影画 · ${meta.code || d.code_name || ''}`,
    prioGroups,
    talents,
  }
}
