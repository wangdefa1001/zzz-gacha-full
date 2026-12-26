// 共享的 JSON GET 小工具：带 AbortController 超时，避免官方接口卡住整条消息处理。
// 不静态依赖 node-fetch，由调用方把已导入的 fetch 实现传进来。
export const DEFAULT_HTTP_TIMEOUT_MS = 15000

export async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = DEFAULT_HTTP_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try { return await fetchImpl(url, Object.assign({}, options, { signal: controller.signal })) }
  finally { clearTimeout(timer) }
}

export function createHttpGetJson({ base, headers, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_HTTP_TIMEOUT_MS, retries = 2, retryDelayMs = 400 }) {
  return async function httpGetJson(ck, pathq, retryCount = retries) {
    let lastErr
    for (let a = 0; a <= retryCount; a++) {
      try {
        const r = await fetchWithTimeout(fetchImpl, base + pathq, { headers: Object.assign({}, headers, { Cookie: ck }) }, timeoutMs)
        const j = await r.json()
        if (j && j.retcode === 0 && j.data) return j.data
        lastErr = new Error('retcode=' + (j && j.retcode) + ' ' + (j && (j.message || j.msg)))
      } catch (e) { lastErr = e }
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
    }
    throw lastErr || new Error('官方接口请求失败')
  }
}
