// 群成员 UID→QQ 映射：ZZZ 只在深渊/危局等挑战指令里登记 UID2QQS，
// 只查面板/月报/抽卡补全的群友不会进榜。本模块自行维护一份映射，
// 与 ZZZ 映射合并，并在群排名查询时用 NoteUser 反查兜底。不改 ZZZ 源码。
import { mods } from './mods.js'

const PREFIX = 'ZZZ:GACHA_FULL:UID2QQS:'
const HASH_PREFIX = 'ZZZ:GACHA_FULL:UID2QQS:H:'
const hashKey = (groupId) => HASH_PREFIX + groupId

async function readHash(groupId) {
  const hk = hashKey(groupId)
  let raw = null
  if (typeof redis.hgetall === 'function') raw = await redis.hgetall(hk)
  else if (typeof redis.hGetAll === 'function') raw = await redis.hGetAll(hk)
  else return null
  if (!raw) return {}
  if (raw instanceof Map) return Object.fromEntries(raw)
  if (Array.isArray(raw)) { const o = {}; for (let i = 0; i + 1 < raw.length; i += 2) o[raw[i]] = raw[i + 1]; return o }
  return raw
}
async function writeHashField(groupId, field) {
  const hk = hashKey(groupId)
  if (typeof redis.hset === 'function') return redis.hset(hk, field, '1')
  if (typeof redis.hSet === 'function') return redis.hSet(hk, field, '1')
  throw new Error('redis hset unavailable')
}

/** 登记某群内 UID 与 QQ 的关系（触发本插件指令时调用）。新版按群一个 Hash：field=uid:qq。 */
export async function setUidAndQQ(groupId, uid, qq) {
  if (!groupId || !uid || !qq) return
  const field = String(uid) + ':' + String(qq)
  try { await writeHashField(groupId, field); return } catch { /* fall back to legacy key */ }
  try { await redis.set(PREFIX + groupId + ':' + uid + ':' + qq, 1) } catch { /* ignore */ }
}

/** 读取本插件维护的映射 { uid: [qq, ...] }：优先 Hash；旧版散 key 首次读取时迁移进 Hash 并删除。 */
async function readOwnMapping(groupId) {
  const out = {}
  const addField = (field) => {
    const i = String(field).indexOf(':')
    if (i < 1) return
    const uid = String(field).slice(0, i), qq = String(field).slice(i + 1)
    if (!uid || !qq) return
    if (!out[uid]) out[uid] = []
    if (!out[uid].includes(qq)) out[uid].push(qq)
  }
  let hash = null
  try { hash = await readHash(groupId) } catch { /* ignore */ }
  if (hash && Object.keys(hash).length) { for (const field of Object.keys(hash)) addField(field); return out }
  let keys = []
  try { keys = await redis.keys(PREFIX + groupId + ':*') } catch { /* ignore */ }
  const migrated = []
  for (const key of keys) {
    const parts = key.split(':')
    if (parts.length !== 6) continue
    const uid = parts[4], qq = parts[5]
    if (!uid || !qq) continue
    addField(uid + ':' + qq)
    migrated.push([key, uid + ':' + qq])
  }
  for (const [, field] of migrated) { try { await writeHashField(groupId, field) } catch { /* ignore */ } }
  if (typeof redis.del === 'function') for (const [key] of migrated) { try { await redis.del(key) } catch { /* ignore */ } }
  return out
}
/** 合并本插件映射 + ZZZ 映射 */
export async function getUid2QQsMapping(groupId) {
  const m = await mods('group')
  let zzzMap = {}
  try { zzzMap = await m.getUid2QQsMapping(groupId) || {} } catch { /* ignore */ }
  const own = await readOwnMapping(groupId)
  const merged = {}
  for (const [uid, qqs] of Object.entries(zzzMap)) {
    merged[uid] = Array.from(new Set(Array.isArray(qqs) ? qqs : [qqs]))
  }
  for (const [uid, qqs] of Object.entries(own)) {
    merged[uid] = Array.from(new Set([...(merged[uid] || []), ...qqs]))
  }
  return merged
}

/** 群成员反查兜底：用 NoteUser 查每个群成员绑定的 zzz UID 并登记（有缓存，避免频繁扫） */
export async function syncFromGroupMembers(e, memberQqs, map, cacheTtlMs = 10 * 60 * 1000) {
  const groupId = String(e?.group_id || '')
  if (!groupId || !memberQqs?.size) return map
  const m = await mods('group')
  const cacheKey = `ZZZ:GACHA_FULL:UID2QQS_SYNC:${groupId}`
  let lastSync = 0
  try { lastSync = Number(await redis.get(cacheKey)) || 0 } catch { /* ignore */ }
  if (Date.now() - lastSync < cacheTtlMs) return map

  const qqs = Array.from(memberQqs)
  // 只反查尚未在映射里的群成员，且限制并发/数量，避免大群卡顿
  const todo = qqs.filter((qq) => !Object.values(map).some((list) => list.includes(String(qq)))).slice(0, 120)
  let nextIdx = 0
  const worker = async () => {
    while (true) {
      const i = nextIdx++
      if (i >= todo.length) return
      const qq = todo[i]
      try {
        const user = await m.NoteUser.create(qq)
        const uid = user?.getUid?.('zzz')
        if (uid) {
          const s = String(uid)
          await setUidAndQQ(groupId, s, String(qq))
          if (!map[s]) map[s] = []
          if (!map[s].includes(String(qq))) map[s].push(String(qq))
        }
      } catch { /* ignore */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, todo.length) }, () => worker()))
  try { await redis.set(cacheKey, Date.now(), { EX: Math.ceil(cacheTtlMs / 1000) }) } catch { /* ignore */ }
  return map
}
