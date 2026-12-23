// 群成员 UID→QQ 映射：ZZZ 只在深渊/危局等挑战指令里登记 UID2QQS，
// 只查面板/月报/抽卡补全的群友不会进榜。本模块自行维护一份映射，
// 与 ZZZ 映射合并，并在群排名查询时用 NoteUser 反查兜底。不改 ZZZ 源码。
import { mods } from './mods.js'

const PREFIX = 'ZZZ:GACHA_FULL:UID2QQS:'

/** 登记某群内 UID 与 QQ 的关系（触发本插件指令时调用） */
export async function setUidAndQQ(groupId, uid, qq) {
  if (!groupId || !uid || !qq) return
  try {
    await redis.set(`${PREFIX}${groupId}:${uid}:${qq}`, 1)
  } catch { /* ignore */ }
}

/** 读取本插件维护的映射 { uid: [qq, ...] } */
async function readOwnMapping(groupId) {
  const out = {}
  try {
    const keys = await redis.keys(`${PREFIX}${groupId}:*`)
    for (const key of keys) {
      const parts = key.split(':')
      if (parts.length !== 6) continue
      const uid = parts[4], qq = parts[5]
      if (!out[uid]) out[uid] = []
      if (!out[uid].includes(qq)) out[uid].push(qq)
    }
  } catch { /* ignore */ }
  return out
}

/** 合并本插件映射 + ZZZ 映射 */
export async function getUid2QQsMapping(groupId) {
  const m = await mods()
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
  const m = await mods()
  const cacheKey = `ZZZ:GACHA_FULL:UID2QQS_SYNC:${groupId}`
  let lastSync = 0
  try { lastSync = Number(await redis.get(cacheKey)) || 0 } catch { /* ignore */ }
  if (Date.now() - lastSync < cacheTtlMs) return map

  const qqs = Array.from(memberQqs)
  // 只反查尚未在映射里的群成员，且限制并发/数量，避免大群卡顿
  const todo = qqs.filter((qq) => !Object.values(map).some((list) => list.includes(String(qq)))).slice(0, 120)
  await Promise.all(todo.map(async (qq) => {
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
  }))
  try { await redis.set(cacheKey, Date.now(), { EX: Math.ceil(cacheTtlMs / 1000) }) } catch { /* ignore */ }
  return map
}
