import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { COMMAND_PREFIX_SOURCE, commandRegExp, hasAllowedCommandPrefix } from '../lib/commandPrefix.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const allowedPrefixes = ['%', '#zzz', '#ZZZ', '#绝区零']
const deniedPrefixes = ['#', '#绝区', '/', '％', '']

function loadCommandRegExp(file, name) {
  const src = fs.readFileSync(path.join(root, file), 'utf8')
  const line = src.split('\n').find((x) => x.startsWith('const ' + name + ' = commandRegExp('))
  assert.ok(line, 'missing regex line: ' + file + ' ' + name)
  const arg = line.slice(line.indexOf('commandRegExp(') + 'commandRegExp('.length, -1)
  return commandRegExp(JSON.parse(arg))
}

test('command prefix: 唯一来源只接受 %、#zzz、#ZZZ、#绝区零', () => {
  assert.equal(COMMAND_PREFIX_SOURCE, '(?:%|#zzz|#ZZZ|#绝区零)')
  for (const p of allowedPrefixes) assert.equal(hasAllowedCommandPrefix(p + '艾莲图鉴'), true)
  for (const p of deniedPrefixes) assert.equal(hasAllowedCommandPrefix(p + '艾莲图鉴'), false)
  assert.equal(hasAllowedCommandPrefix('#刻晴图鉴'), false)
})

test('command prefix: 图鉴四条合法前缀命中，裸 #、/、％、#绝区、无前缀均不命中', () => {
  const reg = loadCommandRegExp('apps/guide.js', 'GUIDE_REG')
  for (const p of allowedPrefixes) assert.equal(reg.test(p + '艾莲图鉴'), true, p)
  for (const p of deniedPrefixes) assert.equal(reg.test(p + '艾莲图鉴'), false, p)
  assert.equal(reg.test('#刻晴图鉴'), false)
  assert.equal(reg.test('#zZz艾莲图鉴'), false)
})

test('command prefix: 所有 app 命令正则都以前缀唯一来源开头，旧可选前缀写法已无残留', () => {
  const literal = [
    ['apps/guide.js', 'GUIDE_REG'], ['apps/talent.js', 'TALENT_REG'], ['apps/talent.js', 'MINDSCAPE_REG'],
    ['apps/panelRank.js', 'RANK_REG'], ['apps/nanokaAssets.js', 'REG'],
  ]
  for (const [file, name] of literal) {
    const reg = loadCommandRegExp(file, name)
    assert.ok(reg.source.startsWith('^' + COMMAND_PREFIX_SOURCE), file + ' ' + name + ' -> ' + reg.source.slice(0, 60))
  }
  for (const file of fs.readdirSync(path.join(root, 'apps')).filter((n) => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(root, 'apps', file), 'utf8')
    assert.equal(src.includes('[#%％/]?'), false, 'legacy prefix remains in ' + file)
  }
  const wp = fs.readFileSync(path.join(root, 'apps/weaponGuide.js'), 'utf8')
  assert.ok(wp.includes("'^' + COMMAND_PREFIX_SOURCE + '(?:' +"))
  const mh = fs.readFileSync(path.join(root, 'apps/monthlyHijack.js'), 'utf8')
  assert.equal((mh.match(/\^\$\{COMMAND_PREFIX_SOURCE\}/g) || []).length >= 2, true)
  const gf = fs.readFileSync(path.join(root, 'apps/gachaFull.js'), 'utf8')
  assert.ok(gf.includes("const PREFIX = '^' + COMMAND_PREFIX_SOURCE"))
})
