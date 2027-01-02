// 练度群排名数据层：ZZZ-Plugin 3.0 已自带角色排名（dist/lib/panelRank.js:getPanelRank）。
// 本插件只在 panelRank.enable 开启时做薄适配，复用它的参榜名单、隐藏/权限与期望伤害口径；
// 排名数据之外，再从原始面板补回旧版六项技能等级，合并两边长处。
import { mods } from './mods.js'
import { checkPanelRankShape, UpstreamContractError } from './upstreamContract.js'

export const SKILL_LABELS = Object.freeze(['普攻', '闪避', '支援', '特殊', '连携', '核心'])
const NO_SKILLS = Object.freeze(['—', '—', '—', '—', '—', '—'])

/**
 * 对某一行的原始面板计算六项技能等级。3.0 的 skillLevels 已处理 skill_type 顺序与旧存档兼容。
 * 原始面板缺失或个别存档损坏时只回退六个“—”，不影响整张排名。
 */
export function skillLevelsFor(raw, skillLevels) {
  try {
    const levelFn = typeof skillLevels === 'function' ? skillLevels : null
    if (!levelFn) return [...NO_SKILLS]
    if (!raw || !Array.isArray(raw.skills)) return [...NO_SKILLS]
    const levels = levelFn(raw.skills)
    if (Array.isArray(levels) && levels.length === SKILL_LABELS.length) {
      return levels.map((x) => (x === undefined || x === null || x === '' ? '—' : x))
    }
  } catch { /* 行级技能数据坏掉时仍保留排名 */ }
  return [...NO_SKILLS]
}

/** 给 getPanelRank 的当前页 list 每一行补 skills（不修改 getPanelRank 返回的原对象）。 */
export function addPanelSkills(view, targetId, m) {
  const list = view.list.map((row) => {
    let raw = null
    try {
      const panels = m.getPanelData(String(row.uid))
      if (Array.isArray(panels)) raw = panels.find((item) => String(item?.id) === String(targetId)) || null
    } catch { /* 读不到原始面板只用占位 */ }
    return { ...row, skills: skillLevelsFor(raw, m.skillLevels) }
  })
  return { ...view, list }
}

/** @param e Yunzai 事件 @param charName 角色名/别名 @param page 1 起始页码 */
export async function buildPanelRank(e, charName, page = 1, modLoader = mods) {
  const m = await modLoader('panelRank')
  const name = String(charName || '').trim()
  if (!name) return { notFound: true, error: '缺少角色名' }
  const targetId = m.charAliasToId(name) || m.charNameToId(name)
  if (!targetId) return { notFound: true, error: `未找到角色「${name}」，请检查名字或别名` }
  const pageNo = Math.max(1, Math.trunc(Number(page)) || 1)
  const rawView = await m.getPanelRank(e, targetId, pageNo)
  if (!rawView) {
    return {
      empty: true, name,
      message: `本群暂无「${name}」的角色排名数据。请群友先在本群发送 %更新面板 或 %更新展柜面板 后再试。`,
    }
  }
  const shape = checkPanelRankShape(rawView)
  if (!shape.ok) {
    throw new UpstreamContractError(['panelRank'], ['getPanelRank 返回结构: ' + shape.reason],
      'ZZZ-Plugin 3.0 的 getPanelRank 返回结构不兼容（' + shape.reason + '），已停止排名，未生成错误数据。')
  }
  return { ...addPanelSkills(rawView, targetId, m), name }
}

/** 渲染失败时的纯文本回退。 */
export function panelRankText(view) {
  const metric = view.skill ? '期望伤害 · ' + view.skill : '驱动盘总分'
  const lines = [
    `${view.title} · 群内角色排名 · ${metric}`,
    `参榜账号 ${view.total} · 我的名次 ${view.mine ? '#' + view.mine : '未上榜'} · PAGE ${view.page} / ${view.pages}`,
  ]
  for (const r of view.list) {
    const skills = Array.isArray(r.skills) ? ' ｜ 技能 ' + r.skills.join('/') : ''
    lines.push(`${r.position}. ${r.nickname || r.user || ''}  UID ${r.uid}  ${r.value}${skills}`)
  }
  lines.push('在本群发送 %更新面板 或 %更新展柜面板 即可参与')
  if (view.pages > 1) lines.push((view.page === view.pages ? '首页：%' : '下一页：%') + view.name + '排名' + (view.page === view.pages ? '' : view.page + 1))
  return lines.join('\n')
}
