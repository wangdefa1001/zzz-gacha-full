import fetch from 'node-fetch'
import { mods } from './mods.js'

const FALLBACK_FP_CN = '38d805c20d53d'
const FALLBACK_FP_OLD = '38d7f4c72b736'

async function getDeviceFp(m, api, ltuid, uid) {
  const key = `ZZZ:DEVICE_FP:${ltuid}:FP`
  try {
    const cached = await redis.get(key)
    if (cached) return cached
  } catch { /* ignore */ }
  try {
    const sdk = api.getUrl('getFp', {})
    if (sdk) {
      const res = await fetch(sdk.url, { headers: sdk.headers, method: 'POST', body: sdk.body })
      const j = await res.json()
      const fp = j?.data?.device_fp
      if (fp) {
        try { await redis.set(key, fp, { EX: 86400 * 7 }) } catch { /* ignore */ }
        return fp
      }
    }
  } catch { /* fall through to fallback */ }
  return /^(1[0-9])[0-9]{8}/i.test(String(uid)) ? FALLBACK_FP_OLD : FALLBACK_FP_CN
}

export async function resolveBinding(e, uid, ownerQq) {
  const m = await mods('monthly')
  const qq = String(ownerQq ?? e?.user_id ?? '')
  if (!qq) throw new Error('无法确定绑定账号的 QQ')

  const user = await m.NoteUser.create(qq)
  const uidData = user.getUidData(uid, 'zzz')
  if (!uidData || !uidData.ltuid) throw new Error(`UID ${uid} 未在 QQ ${qq} 下绑定`)
  const ltuid = uidData.ltuid
  const rec = user.mysUsers?.[ltuid]

  let region = 'prod_gf_cn'
  let gameBiz = 'nap_cn'
  try {
    const probe = new m.MysZZZApi(uid, '')
    region = probe.server || region
    gameBiz = probe?.apiTool?.gameBiz || gameBiz
  } catch { /* keep defaults */ }

  const ck = rec?.ck
  if (ck) {
    const ckObj = { default: { ck, uid, qq: '', ltuid, device_id: rec?.device } }
    const api = new m.MysZZZApi(uid, ckObj, { handler: e?.runtime?.handler || {}, e: e || {} })
    const deviceFp = await getDeviceFp(m, api, ltuid, uid)
    return { uid: String(uid), ltuid, ownerQq: qq, ckType: 'ck', ck, api, deviceFp, region, gameBiz }
  }

  let authKey
  try {
    const r = await m.getAuthKey({ user_id: qq }, user, uid)
    authKey = r.authKey
  } catch (err) {
    throw new Error(`UID ${uid} 既无可用 Cookie，也无法获取 AuthKey：${err.message}`)
  }
  return { uid: String(uid), ltuid, ownerQq: qq, ckType: 'authkey', authKey, region, gameBiz }
}
