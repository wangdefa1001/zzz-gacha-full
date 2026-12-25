import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const FIXTURE_SRC = path.join(here, 'fixtures', 'fixture-package')

function walk(root, rel = '') {
  let out = []
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name
    if (e.isDirectory()) out = out.concat(walk(root, r)); else out.push(r)
  }
  return out.sort()
}

/** 与 lib/nanokaAssets.js computeAssetRevision 完全相同的算法。 */
export function computeRevision(files) {
  const text = Object.keys(files).sort().map((p) => p + '\0' + files[p].size + '\0' + files[p].sha256).join('\n')
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

export function buildManifest(root) {
  const files = {}
  for (const rel of walk(root)) {
    if (rel === 'manifest.json') continue
    const b = fs.readFileSync(path.join(root, rel))
    files[rel] = { size: b.length, sha256: crypto.createHash('sha256').update(b).digest('hex') }
  }
  const chars = JSON.parse(fs.readFileSync(path.join(root, 'character.json'), 'utf8'))
  const weapons = JSON.parse(fs.readFileSync(path.join(root, 'weapon.json'), 'utf8'))
  const requiredJson = ['character.json', 'weapon.json', 'equipment.json', 'zh/item.json']
  for (const id of Object.keys(chars)) requiredJson.push('zh/character/' + id + '.json')
  for (const id of Object.keys(weapons)) requiredJson.push('zh/weapon/' + id + '.json')
  return {
    schema: 2, revision: computeRevision(files), files, sourceVersion: 'v1',
    requiredJson: [...new Set(requiredJson)].sort(),
    requiredUi: Object.keys(files).filter((p) => p.startsWith('ui/') && p.endsWith('.webp')).sort(),
    presentation: Object.keys(files).filter((p) => p.startsWith('presentation/') && p.endsWith('.webp')).sort(),
  }
}

export function writeManifest(root, manifest = buildManifest(root)) {
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest))
  return manifest
}

export function installFixturePayload(tmp) {
  const data = path.join(tmp, 'data', 'nanoka')
  fs.mkdirSync(data, { recursive: true })
  fs.cpSync(FIXTURE_SRC, data, { recursive: true })
  writeManifest(data)
  return data
}
export function createFixture(tmp) { fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true }); return installFixturePayload(tmp) }
export function copyFixture(dst) { fs.cpSync(FIXTURE_SRC, dst, { recursive: true }); writeManifest(dst); return dst }

function urlRel(url) {
  const s = String(url).split('?')[0]
  const i = s.indexOf('/assets/')
  return i >= 0 ? s.slice(i + 8).split('/').map(decodeURIComponent).join('/') : decodeURIComponent(s.slice(s.lastIndexOf('/') + 1))
}

/** In-memory assets "server" pointing at a flat directory; records which files were requested. */
export function transportFromDir(dir) {
  const stats = { manifest: 0, downloads: [] }
  const transport = async (url, opts = {}) => {
    const rel = urlRel(url)
    if (rel === 'manifest.json') { stats.manifest++; return fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8') }
    if (!opts.file) throw new Error('download target missing')
    stats.downloads.push(rel)
    fs.copyFileSync(path.join(dir, rel), opts.file)
    return opts.file
  }
  transport.stats = stats
  transport.resetStats = () => { stats.manifest = 0; stats.downloads.length = 0 }
  return transport
}

export function readFixtureFile(rel) { return fs.readFileSync(path.join(FIXTURE_SRC, rel)) }
