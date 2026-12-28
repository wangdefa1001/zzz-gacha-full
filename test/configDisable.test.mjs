import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cfgFile = path.join(root, 'config', 'config.json')

test('guide.enable=false 禁用自动检查与重试；autoUpdateAssets=false 也只关自动同步', async () => {
  const had = fs.existsSync(cfgFile)
  const old = had ? fs.readFileSync(cfgFile) : null
  const na = await import('../lib/nanokaAssets.js')
  try {
    const writeCfg = (guide) => { fs.mkdirSync(path.dirname(cfgFile), { recursive: true }); fs.writeFileSync(cfgFile, JSON.stringify({ guide })) }
    let calls = 0
    const transport = async () => { calls++; throw new Error('network must not be touched while automatic sync is disabled') }
    writeCfg({ enable: false, autoUpdateAssets: true, assetProxy: '' })
    na._resetForTests()
    na.autoCheckAssets({ fresh: true, transport })
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(calls, 0); assert.equal(na._getSyncState().failures, 0); assert.equal(na.getAssetStatus().preparing, false)
    writeCfg({ enable: true, autoUpdateAssets: false, assetProxy: '' })
    na.autoCheckAssets({ fresh: true, transport })
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(calls, 0); assert.equal(na.getAssetStatus().preparing, false)
    const src = fs.readFileSync(path.join(root, 'lib/nanokaAssets.js'), 'utf8')
    assert.ok(src.includes('function scheduleRetry() {\n  if (_retryTimer || getConfig().guide?.autoUpdateAssets === false || getConfig().guide?.enable === false) return'))
    assert.ok(src.includes('if (getConfig().guide?.autoUpdateAssets !== false && getConfig().guide?.enable !== false) void startBackground'))
  } finally {
    na._resetForTests()
    if (had) fs.writeFileSync(cfgFile, old); else fs.rmSync(cfgFile, { force: true })
  }
})
