import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = path.dirname(fileURLToPath(import.meta.url))
export const FIXTURE_SRC = path.join(here, 'fixtures', 'fixture-package')

export function createFixture(tmp, opts = {}) {
  fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true }); installFixturePayload(tmp, opts)
}
export function installFixture(tmp, opts = {}) { createFixture(tmp, opts) }
export function installFixturePayload(tmp, { version = 'v1' } = {}) {
  const data = path.join(tmp, 'data', 'nanoka')
  fs.mkdirSync(data, { recursive: true })
  fs.cpSync(FIXTURE_SRC, data, { recursive: true })
  if (version !== 'v1') {
    fs.renameSync(path.join(data, 'v1'), path.join(data, version))
    const mf = path.join(data, 'manifest.json')
    const m = JSON.parse(fs.readFileSync(mf, 'utf8'))
    m.version = version
    m.requiredJson = m.requiredJson.map((x) => x.replace(/^v1\//, version + '/'))
    fs.writeFileSync(mf, JSON.stringify(m))
  }
  // Always normalize the test `.version` to the version requested (fixture JSON may be v1).
  const pkg = JSON.parse(fs.readFileSync(path.join(data, 'version.json'), 'utf8'))
  pkg.version = version
  fs.writeFileSync(path.join(data, '.version'), JSON.stringify(pkg))
  return data
}

export function readFixtureFile(rel) { return fs.readFileSync(path.join(FIXTURE_SRC, rel)) }
export function fixtureVersion() { return JSON.parse(fs.readFileSync(path.join(FIXTURE_SRC, 'version.json'), 'utf8')) }
export function makePackage(version = 'v1') { const tmp = path.join(here, '.pkg-' + version); fs.rmSync(tmp, { recursive: true, force: true }); const data = installFixturePayload(tmp, { version }); const tar = packDir(data, ['manifest.json', 'ui', 'presentation', version]); fs.rmSync(tmp, { recursive: true, force: true }); return tar }

export function packDir(root, names) {
  const entries = []
  function add(base, rel) {
    const st = fs.statSync(base)
    if (st.isDirectory()) { for (const n of fs.readdirSync(base).sort()) add(path.join(base, n), rel + '/' + n) }
    else entries.push({ name: rel, data: fs.readFileSync(base), type: '0' })
  }
  for (const n of names) add(path.join(root, n), n)
  return makeTarGz(entries)
}

export function makeTarHeader(name, size, type = '0') {
  const h = Buffer.alloc(512, 0)
  h.write(name, 0, 100, 'utf8')
  h.write('0000644\0', 100, 8, 'ascii')
  h.write('0000000\0', 108, 8, 'ascii')
  h.write('0000000\0', 116, 8, 'ascii')
  h.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
  h.write('00000000000\0', 136, 12, 'ascii')
  h.fill(0x20, 148, 156)
  h.write(type, 156, 1, 'ascii')
  h.write('ustar\0', 257, 6, 'ascii')
  h.fill(0x30, 148, 156)
  let sum = 0; for (const b of h) sum += b
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return h
}

export function makeTarGz(entries) {
  const parts = []
  for (const e of entries) {
    const data = Buffer.from(e.data || '')
    parts.push(makeTarHeader(e.name, data.length, e.type || '0'), data, Buffer.alloc((512 - data.length % 512) % 512, 0))
  }
  parts.push(Buffer.alloc(1024, 0))
  return require('node:zlib').gzipSync(Buffer.concat(parts))
}

const require = createRequire(import.meta.url)