import fs from 'node:fs'
import path from 'node:path'
import { mods } from './mods.js'
import { backupGacha } from './gachaBackup.js'
import { checkGachaLogShape, UpstreamContractError } from './upstreamContract.js'
import { toSingleGachaLog } from './gachaFlags.js'

function ckItemToLog(uid, item) {
  const d = item.date
  const p2 = (n) => String(n).padStart(2, '0')
  return {
    uid,
    gacha_id: '0',
    gacha_type: '2',
    item_id: item.item_id,
    count: '1',
    time: `${d.year}-${p2(d.month)}-${p2(d.day)} ${p2(d.hour)}:${p2(d.minute)}:${p2(d.second)}`,
    name: item.item_name,
    lang: 'zh-cn',
    item_type: null,
    rank_type: null,
    id: item.id,
    square_icon: '',
  }
}

export async function fillOne(ctx, opts = {}) {
  const m = await mods('gacha')
  const { uid, ckType, api, deviceFp, authKey, region, gameBiz } = ctx
  if (ckType === 'ck' && (!api || !deviceFp)) throw new Error('CK 抓取上下文不完整')

  const saved = m.getGachaLog(uid) || {}
  const shape = checkGachaLogShape(saved)
  if (!shape.ok) throw new UpstreamContractError(['gacha'], ['抽卡JSON: ' + shape.reason], 'ZZZ-Plugin 的抽卡记录格式与契约不兼容（' + shape.reason + '），已停止补全，未写入任何数据。')
  const typeMap = ckType === 'ck' ? m.gacha_type_meta_data_ck : m.gacha_type_meta_data
  if (!typeMap || typeof typeMap !== 'object' || !Object.keys(typeMap).length) throw new UpstreamContractError(['gacha'], ['抽卡枚举为空'], 'ZZZ-Plugin 的抽卡枚举为空或格式不兼容，已停止补全，未写入任何数据。')
  const out = {}
  const stat = {}

  for (const name of Object.keys(typeMap)) {
    const existing = (saved[name] || []).map(i => toSingleGachaLog(m.SingleGachaLog, i))
    const seen = new Set(existing.map(i => `${i.uid}:${i.id}`))
    const added = []
    if (opts.onProgress) opts.onProgress({ uid, pool: name, stage: 'pool-start' })

    for (const type of typeMap[name]) {
      let page = 1
      let endId = '0'
      while (true) {
        let list
        if (ckType === 'ck') {
          const raw = await api.getFinalData('zzzGacha_Record', { deviceFp, type, endId })
          if (!Array.isArray(raw?.gacha_item_list)) throw new Error('抽卡记录接口返回格式异常')
          list = raw.gacha_item_list.map(it => {
            const o = ckItemToLog(uid, it)
            o.item_type = m.item_type_ck[it.item_type]
            o.rank_type = m.rarity_ck[it.rarity]
            return o
          })
        } else {
          const log = await m.getZZZGachaLogByAuthkey(authKey, type, type[0], page, endId, region, gameBiz)
          list = log.list
        }

        if (opts.onProgress) opts.onProgress({ uid, pool: name, stage: 'page', page, got: list.length, endId })
        if (!list.length) break

        for (const item of list) {
          if (String(item.uid) !== String(uid)) throw new Error('抽卡记录与绑定角色不一致')
          const k = `${item.uid}:${item.id}`
          if (!seen.has(k)) {
            seen.add(k)
            added.push(toSingleGachaLog(m.SingleGachaLog, item))
          }
        }

        const nextId = list[list.length - 1]?.id
        if (!nextId || String(nextId) === String(endId)) throw new Error('抽卡分页异常，已中止')
        endId = nextId
        page++
        await m.sleep(1000)
      }
    }

    const merged = [...added, ...existing].sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0))
    out[name] = merged
    stat[name] = {
      added: added.length,
      total: merged.length,
      existingEarliest: existing.length ? existing[existing.length - 1].time : null,
      fullEarliest: merged.length ? merged[merged.length - 1].time : null,
    }
  }

  if (!opts.dry && !opts.skipWrite) {
    if (!opts.skipBackup) backupGacha(m, uid)
    m.saveGachaLog(uid, out)
  }
  return stat
}