import test from 'node:test'
import assert from 'node:assert/strict'
import { redactDiagnosticUrl, probeAssetBases, formatStatusReport } from '../lib/diagnostics.js'
import { CONTRACT_VERSION } from '../lib/upstreamContract.js'

test('diagnostics: 脱敏代理 URL（用户信息、query）并保留主机与路径', () => {
  assert.equal(redactDiagnosticUrl('https://user:pass@proxy.example:8443/https://raw.githubusercontent.com/a/b/assets/?token=secret'), 'https://***@proxy.example:8443/https://raw.githubusercontent.com/a/b/assets?…')
  assert.equal(redactDiagnosticUrl('https://ghproxy.mihomo.me/'), 'https://ghproxy.mihomo.me')
  assert.equal(redactDiagnosticUrl('not a url'), '(地址无效)')
})

test('diagnostics: 探测各线路独立超时/失败，成功识别 schema2 revision 并比对本地', async () => {
  const rev = 'a'.repeat(64)
  const calls = []
  const fake = async (url, opts) => {
    calls.push(url)
    if (url.includes('good.example')) return { ok: true, status: 200, text: async () => JSON.stringify({ schema: 2, revision: rev }) }
    if (url.includes('slow.example')) return await new Promise((res, rej) => { opts.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e) }) })
    if (url.includes('badstatus.example')) return { ok: false, status: 503, text: async () => '' }
    return { ok: true, status: 200, text: async () => 'not json' }
  }
  const t0 = Date.now()
  const out = await probeAssetBases({ bases: ['https://good.example/', 'https://slow.example/', 'https://badstatus.example/', 'https://bogus.example/'], fetchImpl: fake, timeoutMs: 25, localRevision: rev })
  assert.ok(Date.now() - t0 < 2000)
  assert.equal(out.length, 4)
  assert.equal(out[0].ok, true); assert.equal(out[0].sameAsLocal, true); assert.equal(out[0].url, 'https://good.example')
  assert.equal(out[1].ok, false); assert.equal(out[1].error, '超时')
  assert.equal(out[2].ok, false); assert.equal(out[2].status, 503)
  assert.equal(out[3].ok, false); assert.match(out[3].error, /schema 2/); assert.equal(out[3].revision, '')
})

test('diagnostics: 状态报告包含契约/开关/图鉴/探测且不回显密钥', () => {
  const rev = 'b'.repeat(64)
  const text = formatStatusReport({
    packageInfo: { version: '1.0.1', engines: { node: '>=20' } }, nodeVersion: 'v24.0.0', nodeOk: true, enginesNode: '>=20',
    upstream: { checkedAt: 'now', ok: false, capabilities: { gacha: { ok: true }, monthly: { ok: false, missing: ['monthly.getMonthly'], message: 'ZZZ-Plugin 依赖契约不兼容（影响：月报账本/统计）' }, panelRank: { ok: true }, group: { ok: true }, enumerate: { ok: true }, aliases: { ok: true } } },
    config: { hijack: { ledger: true, collect: false }, panelRank: { enable: false }, guide: { enable: true, autoUpdateAssets: false } },
    asset: { ready: true, revision: rev, legacy: false, schema: 2, lastError: 'ASSET_BAD_HASH', failures: 2, retryAt: 0 },
    probes: [{ url: 'https://proxy.example', ok: true, status: 200, ms: 12, revision: rev, sameAsLocal: true }],
  })
  assert.match(text, /zzz-gacha-full 1\.0\.1/); assert.match(text, new RegExp('契约 v' + CONTRACT_VERSION))
  assert.match(text, /月报账本\/统计：✗/); assert.match(text, /抽卡补全：✓/)
  assert.match(text, /劫持月报账本：开启/); assert.match(text, /劫持月报统计：关闭/); assert.match(text, /练度群排名（可选，3.0 已自带角色排名）：关闭/); assert.match(text, /分页跟随 3.0 设置/) 
  assert.match(text, /图鉴资源自动同步：关闭/); assert.match(text, /schema 2 · revision bbbbbbbbbbbb/); assert.match(text, /ASSET_BAD_HASH/); assert.match(text, /与本地相同/)
  assert.equal(text.includes('user:pass'), false)
})
