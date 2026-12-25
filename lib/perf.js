// 低敏性能埋点：只记录类别、版本、耗时和大小，不写消息内容、令牌或图片数据。
import { performance } from 'node:perf_hooks'

export function perfNow() { return performance.now() }
export function roundMs(value) { return Math.round(Math.max(0, Number(value) || 0) * 10) / 10 }

export function logPerf(event, fields = {}) {
  try {
    const safe = { event, at: Date.now() }
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined || v === null) continue
      safe[k] = typeof v === 'number' ? roundMs(v) : v
    }
    globalThis.logger?.info?.(`[zzz-gacha-full][perf] ${JSON.stringify(safe)}`)
  } catch { /* 埋点不能影响出图 */ }
}

export function viewStats(view) {
  const d = view?.diagnostics || {}
  return {
    images: Number(d.images) || 0,
    imageBytes: Number(d.imageBytes) || 0,
    missingIcons: Number(d.missingIcons) || 0,
    assetRevision: String(d.assetRevision || d.assetVersion || ''),
  }
}

/** 仅统计实际回复的图片大小；runtime.render 的 boolean 成功返回值不是图片。 */
export function resultBytes(result) {
  if (result == null) return 0
  if (typeof result === 'string') return Buffer.byteLength(result)
  if (Buffer.isBuffer(result) || result instanceof Uint8Array) return result.byteLength
  if (result instanceof ArrayBuffer) return result.byteLength
  if (Array.isArray(result)) return result.reduce((n, item) => n + resultBytes(item), 0)
  if (typeof result === 'object') {
    let total = 0
    for (const k of ['img', 'image', 'buffer', 'data']) if (k in result) total += resultBytes(result[k])
    return total
  }
  return 0
}

/** 入口耗时从 started 计，renderMs 只覆盖实际截图调用；outcome / error 不影响计时口径。 */
export function logQuery({ kind, buildMs, started, renderMs, result, view, outcome = 'ok', error }) {
  const totalMs = started !== undefined ? perfNow() - started : Number(renderMs) || 0
  logPerf('guide_query', {
    kind,
    outcome: error ? 'error' : outcome,
    ...(error ? { errorCode: error.code || error.name || 'Error' } : {}),
    buildMs: buildMs ?? 0,
    renderMs: renderMs ?? 0,
    totalMs,
    ...viewStats(view),
    resultBytes: resultBytes(result),
  })
}
