// 自检状态：纯格式化/脱敏与可注入的只读线路探测；不写 data，不触发同步。
import { fetchWithTimeout } from './httpJson.js'
import { CONTRACT_VERSION, CAPABILITIES, CAPABILITY_LABELS } from './upstreamContract.js'

export function redactDiagnosticUrl(url) {
  try {
    const u = new URL(String(url))
    const auth = u.username || u.password ? '***@' : ''
    return u.protocol + '//' + auth + u.host + u.pathname.replace(/\/+$/, '') + (u.search ? '?…' : '')
  } catch { return '(地址无效)' }
}

function shortRev(rev) { return rev ? String(rev).slice(0, 12) : '—' }
function formatTime(ms) { if (!ms) return '—'; try { return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' (UTC+8)' } catch { return '—' } }

/** 只读 GET <base>/manifest.json 探测；每个请求独立超时、失败不影响其它线路。 */
export async function probeAssetBases({ bases, fetchImpl = globalThis.fetch, timeoutMs = 3000, localRevision = '' } = {}) {
  const list = Array.isArray(bases) ? bases.slice() : []
  return Promise.all(list.map(async (base) => {
    const shown = redactDiagnosticUrl(base)
    const started = Date.now()
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    try {
      const url = String(base).replace(/\/+$/, '') + '/manifest.json?t=' + Date.now()
      const res = await fetchImpl(url, { signal: ac.signal, headers: { 'User-Agent': 'Mozilla/5.0' } })
      const status = res?.status || 0
      const text = await res.text()
      const ms = Date.now() - started
      if (!(res.ok === true || (status >= 200 && status < 300))) return { url: shown, ok: false, status, ms, error: 'HTTP 状态异常' }
      let manifest = null; try { manifest = JSON.parse(text) } catch { /* not JSON */ }
      const revision = typeof manifest?.revision === 'string' ? manifest.revision : ''
      const schema = manifest?.schema
      const ok = schema === 2 && /^[0-9a-f]{64}$/.test(revision)
      return { url: shown, ok, status, ms, revision, sameAsLocal: !!revision && revision === localRevision, error: ok ? '' : '不是有效的 schema 2 清单' }
    } catch (e) {
      const ms = Date.now() - started
      const error = e?.name === 'AbortError' ? '超时' : (e?.cause?.code || e?.code || '网络错误')
      return { url: shown, ok: false, status: 0, ms, error }
    } finally { clearTimeout(timer) }
  }))
}

/** 把已收集的信息整理成可发给主人的状态文本；纯函数便于测试。 */
export function formatStatusReport(s) {
  const L = []
  const pkg = s.packageInfo || {}
  L.push(`zzz-gacha-full ${pkg.version || '未知版本'} 状态自检`)
  L.push(`运行环境：Node ${s.nodeVersion || '未知'}；契约 v${CONTRACT_VERSION}`)
  if (s.nodeOk === false) L.push(`⚠ Node 版本低于要求 ${s.enginesNode || '>=20'}，请升级运行环境。`)
  L.push('', '【ZZZ-Plugin 上游契约】')
  const ups = s.upstream || {}
  if (!ups.checkedAt) L.push('- 尚未检查（上游模块未访问）')
  else {
    for (const cap of Object.keys(CAPABILITIES)) {
      const c = ups.capabilities?.[cap]
      const label = CAPABILITY_LABELS[cap] || cap
      L.push(c?.ok ? `- ${label}：✓ 契约通过` : `- ${label}：✗ 不兼容 / 缺失 ${c?.missing?.length ? '（' + c.missing.slice(0, 3).join('、') + '）' : ''}`)
      if (c && !c.ok && c.message) L.push('    ' + String(c.message).slice(0, 180))
    }
    L.push('  详见 docs/compatibility.md；只影响标 ✗ 的能力，其余仍可用。')
  }
  L.push('', '【功能开关（当前 config.json 生效值）】')
  const cfg = s.config || {}
  const onOff = (v) => v === false ? '关闭' : '开启'
  L.push('- 抽卡补全：常开（不提供关闭项；写入前自动备份）')
  L.push(`- 劫持月报账本：${onOff(cfg.hijack?.ledger)}`)
  L.push(`- 劫持月报统计：${onOff(cfg.hijack?.collect)}`)
  L.push(`- 练度群排名：${onOff(cfg.panelRank?.enable)}（每页 ${Math.max(1, Math.min(15, Number(cfg.panelRank?.maxDisplay) || 15))} 人）`)
  L.push(`- 代理人/音擎图鉴：${onOff(cfg.guide?.enable)}`)
  L.push(`- 图鉴资源自动同步：${onOff(cfg.guide?.autoUpdateAssets)}`)
  L.push('', '【本地图鉴资源】')
  const a = s.asset || {}
  if (a.ready) L.push(`- 快照：✓ 就绪 · schema ${a.schema ?? '?'} · revision ${shortRev(a.revision)}${a.legacy ? '（旧布局只读兼容）' : ''}`)
  else L.push(`- 快照：✗ 尚未就绪${a.preparing ? '（正在后台准备）' : ''}`)
  if (a.preparing) L.push('- 后台同步：进行中')
  if (a.lastError) L.push(`- 最近错误：${a.lastError}（连续失败 ${a.failures || 0} 次）`)
  if (a.retryAt && a.retryAt > Date.now()) L.push(`- 下次重试：不早于 ${formatTime(a.retryAt)}`)
  L.push('', '【下载线路连通性（只读探测 manifest，不改快照）】')
  const probes = s.probes || []
  if (!probes.length) L.push('- 未执行探测')
  for (const p of probes) {
    if (p.ok) L.push(`- ${p.url} ✓ HTTP ${p.status} · ${p.ms}ms · 远端 ${shortRev(p.revision)}${p.sameAsLocal ? '（与本地相同）' : '（与本地不同，可手动 %更新图鉴资源）'}`)
    else L.push(`- ${p.url} ✗ ${p.error || '不可用'}${p.status ? ' · HTTP ' + p.status : ''} · ${p.ms}ms`)
  }
  L.push('', '只读诊断；不会写盘、触发同步或切换快照。代理地址已做脱敏。')
  return L.join('\n')
}
