// 惰性加载 ZZZ-Plugin / genshin 的模块（运行时导入，避免插件加载顺序问题）
let _cache = null

export async function mods() {
  if (_cache) return _cache
  const zzz = '../../ZZZ-Plugin/dist'
  const [core, consts, db, model, time, mysapi, pathm, authkey, noteUser, gjdb, monthlyLib, avatar, download, charConvert, rankLib] = await Promise.all([
    import(`${zzz}/lib/gacha/core.js`),
    import(`${zzz}/lib/gacha/const.js`),
    import(`${zzz}/lib/db.js`),
    import(`${zzz}/model/gacha.js`),
    import(`${zzz}/utils/time.js`),
    import(`${zzz}/lib/mysapi.js`),
    import(`${zzz}/lib/path.js`),
    import(`${zzz}/lib/authkey.js`),
    import('../../genshin/model/mys/NoteUser.js'),
    import('../../genshin/model/db/index.js'),
    import(`${zzz}/lib/monthly.js`),
    import(`${zzz}/model/avatar.js`),
    import(`${zzz}/lib/download.js`),
    import(`${zzz}/lib/convert/char.js`),
    import(`${zzz}/lib/rank.js`),
  ])
  _cache = {
    getZZZGachaLogByAuthkey: core.getZZZGachaLogByAuthkey,
    gacha_type_meta_data: consts.gacha_type_meta_data,
    gacha_type_meta_data_ck: consts.gacha_type_meta_data_ck,
    item_type_ck: consts.item_type_ck,
    rarity_ck: consts.rarity_ck,
    getGachaLog: db.getGachaLog,
    saveGachaLog: db.saveGachaLog,
    SingleGachaLog: model.SingleGachaLog,
    sleep: time.sleep,
    MysZZZApi: mysapi.default,
    get dataPath() { return pathm.dataPath },
    getAuthKey: authkey.getAuthKey,
    NoteUser: noteUser.default,
    UserDB: gjdb.UserDB,
    getMonthly: monthlyLib.getMonthly,
    getMonthlyCollect: monthlyLib.getMonthlyCollect,
    // 练度群排名复用
    getPanelData: db.getPanelData,
    ZZZAvatarInfo: avatar.ZZZAvatarInfo,
    getSquareAvatar: download.getSquareAvatar,
    getSmallSquareAvatar: download.getSmallSquareAvatar,
    getWeaponImage: download.getWeaponImage,
    charNameToId: charConvert.nameToId,
    charAliasToId: charConvert.aliasToId,
    getUid2QQsMapping: rankLib.getUid2QQsMapping,
    isUserRankAllowed: rankLib.isUserRankAllowed,
  }
  return _cache
}
