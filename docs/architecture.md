# 架构与模块边界

本仓库是 ZZZ-Plugin 的模块化增强扩展，不修改上游源码。`index.js` 扫描 `apps/` 并注册指令；应用层只做消息/主人权限/回复格式，可测试的数据处理放在 `lib/`。图鉴资源由 `assets` 分支构建/发布，主代码树不包含大型静态数据。

## 模块分组

### 抽卡重建

| 文件 | 职责 |
| --- | --- |
| `apps/gachaFull.js` | 补全/官方重建/全部账号指令；主人级回滚列表、只读预览、安全恢复；一次用户动作只做一次写前备份 |
| `lib/reconstruct.js` | 按官方 S 级阶梯整池重建；补齐占位并标记 `is_placeholder`；缺失官方 S 时合成的记录标记 `is_synthetic` |
| `lib/fill.js`、`lib/offfill.js`、`lib/gachaFlags.js` | 明细补全与官方调配重建；校验读回形状，聚合到统一写入路径；绕过上游构造函数会丢未知字段的问题，保留占位/合成标记 |
| `lib/official.js` | 官方「调配统计」数据接口 |
| `lib/resolve.js` | 解析绑定/CK/UID 上下文 |
| `lib/gachaBackup.js`、`lib/gachaRestore.js` | 写前备份（每 UID 最近 10 份）、备份摘要、只读预览、恢复与失败回滚尝试 |

数据流：`指令 → apps/gachaFull → resolve → mods(cap=gacha) → 上游 getGachaLog/官方阶梯 → fill/offfill(reconstruct) → backupGacha → 上游 saveGachaLog → 回读/结果统计`。回滚走 `readBackup → backupGacha(安全备份) → saveGachaLog → 回读比对`，任何一步失败不静默覆盖。

### 月报劫持

| 文件 | 职责 |
| --- | --- |
| `apps/monthlyHijack.js` | 匹配 `%菲林`/`%月报`/`%收入`及统计，按 `hijack.*` 开关决定是否截停；无法处理时返回 `false` 交还上游 |
| `lib/monthlyView.js` | 月报数据整理、月参数解析、账本/统计视图模型 |
| `lib/resources.js` | 当前持有资源 `cur_tickets` 解析 |

数据流：`指令 → monthlyHijack → 校验开关/绑定 → mods(cap=monthly) → 并行 getMonthly/getMonthlyCollect 与 fetchCurResources → view 模型 → 模板 resources/index 或 resources/collect → 失败时纯文本兜底（仍不伪造缺失数据）`。

### 练度排行（可选，默认关闭）

| 文件 | 职责 |
| --- | --- |
| `apps/panelRank.js` | 默认 `panelRank.enable=false` 直接返回 false 交回 3.0；显式开启后匹配 `%<角色名>排名`/`排行榜`，调用 3.0 `getPanelRank` 并用同款版式出图 |
| `lib/panelRank.js` | 3.0 `getPanelRank` 的薄适配：别名解析、返回结构校验、透传 `total/mine/page/pages/theme/list`；不自算分或名单 |
| `lib/groupUid.js` | 本插件自有的群 UID↔QQ Hash（给旧补全/映射路径用）；3.0 已删 `rank.js:getUid2QQsMapping`，不再依赖 |

数据流：`启用时 指令 → panelRank app → mods(cap=panelRank) → charAliasToId → getPanelRank(e,id,page) → checkPanelRankShape → 模板 resources/rank → 回复`。关闭时不到这一步；参榜名单、隐藏与期望伤害/盘分排序都归 3.0。

### 图鉴资源

> 3.0 README「攻略、图鉴」明确建议使用第三方插件；本插件图鉴（guide/talent 55、weaponGuide 54）默认开启且先于上游 wiki 默认 70，wiki 仅为保底。

| 文件 | 职责 |
| --- | --- |
| `apps/guide.js`、`apps/talent.js`、`apps/weaponGuide.js` | 角色图鉴、天赋/命座、音擎/专武图鉴指令 |
| `apps/nanokaAssets.js` | `%更新图鉴资源` 手动同步指令 |
| `lib/nanoka.js` | Nanoka 静态数据读取、别名/图标缓存、渲染数据组装入口 |
| `lib/nanokaAssets.js` | `assets` 普通目录的 schema 2 manifest、文件级增量下载、校验、快照激活与回退 |
| `lib/guideView.js`、`lib/talentView.js`、`lib/weaponGuideView.js` | 各视图的数据汇总与展示模型 |
| `lib/imageSet.js`、`lib/roleArt.js`、`lib/renderOptions.js` | 图片去重内联、立绘选择、渲染参数 |
| `scripts/build-nanoka-assets.py`、`scripts/nanoka_presentation.py`、`.github/workflows/nanoka-assets.yml` | 每周从上游 Nanoka 构建资源、缩略图、写回 `assets` 分支普通目录 |

数据流（查询）：`指令 → alias 解析 → guideView/talentView/weaponGuideView → nanokaAssets 当前不可变快照 → imageSet 去重内联 → 模板渲染 → 回复`。查询只读本地；缺资源时最多短暂等待后台准备。

数据流（同步）：`启动/查询触发（guide.enable 且 autoUpdateAssets）或手动命令 → getAssetBases（配置代理优先，最后直连）→ manifest → 仅下载新增/变化文件到 staging → 大小/sha256 校验 → 原子切换 .current → 旧快照按保留策略清理`。`guide.enable=false` 同时禁用自动同步/重试；手动同步入口仍可用于预先准备资源。自动同步与渲染彼此隔离，失败保留旧快照并退避重试。

### 通用集成工具

| 文件 | 职责 |
| --- | --- |
| `index.js` | 并行加载 apps，注册导出；异步、只读且不阻塞的上游契约自检 |
| `lib/upstreamContract.js` | 纯数据契约：模块/导出清单、6 个能力依赖、错误类型、抽卡结构/getPanelRank 结构校验 |
| `lib/mods.js` | 按能力懒加载并缓存上游模块、校验后返回隔离对象；`checkUpstream()` 只读诊断；统一中文降级提示 |
| `lib/diagnostics.js`、`apps/status.js` | 纯状态格式化、URL 脱敏、限时并行只读探测；主人级 `%zzz补全状态`/`%补全状态` |
| `lib/commandPrefix.js` | 全部指令前缀唯一来源（`%`、`#zzz`、`#ZZZ`、`#绝区零`） |
| `lib/config.js`、`config/config.example.json`、`guoba.support.js` | 用户开关默认值、读写及锅巴面板映射 |
| `lib/httpJson.js` | 共享 fetch 超时/重试与官方 HTTP JSON 工具 |
| `lib/perf.js`、`lib/charAliases.js`、`lib/enumerate.js` | 不含用户文本的性能日志、别名与全部绑定账号枚举 |

依赖方向：`apps → lib 视图/业务 → mods(契约) → ZZZ-Plugin dist 及 genshin 的 NoteUser/UserDB`；`lib/upstreamContract.js`、`lib/reconstruct.js`、`lib/monthlyView.js`、`lib/diagnostics.js` 不依赖真实上游即可单测。`test/` 只放自造数据与注入替身，不访问真实账号，不向生产数据目录写入。

## 数据与权限边界

- 所有 `mods(cap)` 都只能拿到该能力声明的函数/常量；缺项抛 `UPSTREAM_INCOMPATIBLE`，不继续使用 `undefined` 调用。
- 写入抽卡记录前校验读回形状；每次用户可见的补全/官方重建/全部补全动作只做一次写前备份，不因明细+官方两阶段重复备份。
- 回滚、预览、状态自检仅主人；预览和状态绝不写数据或改快照。状态探测每个线路约 3 秒超时、并行且不改数据。
- 抽卡数据的附加说明字段与回滚行为见 [data-format.md](data-format.md)；上游已验证版本见 [compatibility.md](compatibility.md)。
