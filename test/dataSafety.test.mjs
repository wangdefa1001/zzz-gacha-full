import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { backupGacha } from '../lib/gachaBackup.js'
import { fetchWithTimeout, createHttpGetJson } from '../lib/httpJson.js'

test('data safety: backupGacha 只保留最近 10 份且内容为当次写入前快照', async () => {
  const tmpRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-data-safety')
  fs.mkdirSync(tmpRoot, { recursive: true })
  const tmp = fs.mkdtempSync(path.join(tmpRoot, 'case-'))
  try {
    const gdir = path.join(tmp, 'gacha'); fs.mkdirSync(gdir)
    const uid = '10001'; const file = path.join(gdir, uid + '.json')
    const made = []
    for (let i = 0; i < 12; i++) {
      fs.writeFileSync(file, JSON.stringify({ v: i }))
      const b = backupGacha({ dataPath: tmp }, uid); assert.ok(b); made.push(b)
      await new Promise((r) => setTimeout(r, 4))
    }
    const names = fs.readdirSync(gdir).filter((n) => n.startsWith(uid + '.json.bak.'))
    assert.equal(names.length, 10)
    assert.equal(names.includes(path.basename(made[0])), false)
    assert.equal(fs.readFileSync(made[11], 'utf8'), JSON.stringify({ v: 11 }))
    assert.equal(backupGacha({ dataPath: tmp }, 'missing'), null)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
  for (const f of ['fill.js', 'offfill.js']) {
    const src = fs.readFileSync(new URL('../lib/' + f, import.meta.url), 'utf8')
    assert.ok(src.includes("from './gachaBackup.js'"), f + ' uses shared backup')
    assert.equal(src.includes('function backupGacha'), false, f + ' keeps no duplicate')
  }
})

test('data safety: fetchWithTimeout 在超时后 abort 挂起的 fetch', async () => {
  let aborted = false
  const fake = (url, opts) => new Promise((res, rej) => {
    opts.signal.addEventListener('abort', () => { aborted = true; const e = new Error('aborted'); e.name = 'AbortError'; rej(e) })
  })
  const t0 = Date.now()
  await assert.rejects(() => fetchWithTimeout(fake, 'http://127.0.0.1/none', {}, 25))
  assert.equal(aborted, true)
  assert.ok(Date.now() - t0 < 1000)
})

test('data safety: createHttpGetJson 注入 fetch，带 Cookie 且 retcode 非 0 会重试', async () => {
  let calls = 0; let seenCookie = ''
  const fake = async (url, opts) => ({
    json: async () => { calls++; seenCookie = opts.headers.Cookie; return calls < 2 ? { retcode: -1, message: 'busy' } : { retcode: 0, data: { ok: 1 } } },
  })
  const h = createHttpGetJson({ base: 'http://x', headers: { 'User-Agent': 't' }, fetchImpl: fake, timeoutMs: 100, retries: 2, retryDelayMs: 1 })
  assert.deepEqual(await h('CK', '/p'), { ok: 1 })
  assert.equal(calls, 2)
  assert.equal(seenCookie, 'CK')
})
