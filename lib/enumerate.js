import { mods } from './mods.js'

export async function listAllZzzTargets() {
  const m = await mods('enumerate')
  const users = await m.UserDB.findAll()
  const out = []
  const seen = new Set()
  for (const u of users) {
    let nu
    try { nu = await m.NoteUser.create(u.id) } catch { continue }
    let list
    try { list = nu.getUidList('zzz') || [] } catch { list = [] }
    for (const ds of list) {
      if (!ds || !ds.uid) continue
      const key = String(ds.uid)
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ uid: String(ds.uid), ltuid: ds.ltuid, ownerQq: String(u.id) })
    }
  }
  return out
}
