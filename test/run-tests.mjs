import nodeTest from 'node:test'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
const here = path.dirname(fileURLToPath(import.meta.url))
process.env.NO_NANOKA_AUTO_SYNC = '1'
process.env.ZZZ_GACHA_DATA_DIR = path.join(here, '.tmp-nanoka-test', 'data', 'nanoka')
await import('./nanoka.test.mjs')
await import('./commandPrefix.test.mjs')
await import('./reconstruct.test.mjs')
await import('./dataSafety.test.mjs')
await import('./upstreamContract.test.mjs')
await import('./gachaRestore.test.mjs')
await import('./diagnostics.test.mjs')
await import('./gachaFlags.test.mjs')
await import('./configDisable.test.mjs')
await import('./panelRank.test.mjs')
