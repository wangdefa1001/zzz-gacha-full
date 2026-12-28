// 抽卡记录的说明字段：上游 SingleGachaLog 构造器只复制已知官方字段，直接 new 会丢掉本插件附加标记。
// 两条写入路径（明细补全、官方重建）必须统一通过这里构造/回填，保证标记在真实上游写盘后仍保留。
export const GACHA_MARKER_KEYS = ['is_placeholder', 'is_synthetic']

/** 新建上游记录实例，并保留本插件已声明的说明字段（只接受严格 true）。 */
export function toSingleGachaLog(Model, data) {
  const inst = new Model(data)
  for (const k of GACHA_MARKER_KEYS) if (data && data[k] === true) inst[k] = true
  return inst
}

