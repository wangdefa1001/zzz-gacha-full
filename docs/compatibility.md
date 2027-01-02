# 上游兼容性与降级说明

本插件不修改 ZZZ-Plugin 源码，而是在运行时按能力懒加载其 `dist` 内部模块。这些模块不是 ZZZ-Plugin 承诺稳定的公共 API，所以本插件用 `lib/upstreamContract.js` 明确定义所依赖的导出、类型和关键字段，并在启动时做一次只读、非阻塞的自检。

## 契约版本与已验证范围

| 项目 | 值 |
| --- | --- |
| 本插件上游契约 | `CONTRACT_VERSION = 2` |
| 核对版本 | ZZZ-Plugin `3.0.0`（`package.json`） |
| 核对 commit | `1d649136beb46631375cc384b97e135e8035c139`（官方 `main`，`feat/3.0.0` merge） |
| 上一轮实测基线 | `2.5.4` / `0dd0db4a7a2ae9683fe1b5826ffe8d42c9cdde8e`（契约 v1） |
| 本轮核对方式 | 从官方 codeload 下载 3.0.0 源码，对 `dist/**` 导出与 app 的正则/优先级做静态逐项对照；不修改生产 ZZZ 源码与数据 |

3.0.0 是一次跨版本的契约变更：`dist/lib/rank.js` 删除了旧导出，同时新增了完整的 `dist/lib/panelRank.js` 角色排名实现。因此 v1 的“已验证 2.5.4”不能外推到 3.0；本文件与 `lib/upstreamContract.js` 已升级到 v2。契约自检不访问网络、不写盘。上游之后升级、切换分支或自行修改 `dist` 后，请发送 `%zzz补全状态` 重新确认。

## 能力与所需导出

每个能力只装配自己声明的依赖；缺少某能力不会阻止其它能力加载。模块本身导入失败或导出类型不符，都归为 `UPSTREAM_INCOMPATIBLE`。

导入路径除 `genshin/model/mys/NoteUser.js` 与 `genshin/model/db/index.js` 两项来自 genshin 插件外，其余均在 ZZZ-Plugin 的 `dist/` 下；`import.meta` 相对解析，所以安装目录名须保持 `plugins/zzz-gacha-full`、`plugins/ZZZ-Plugin`、`plugins/genshin`。

| 能力（中文名） | 使用功能 | ZZZ-Plugin 3.0 `dist` 中的关键导出 |
| --- | --- | --- |
| `gacha` 抽卡补全 | `%抽卡补全` / 官方重建 / 回滚 | `lib/gacha/core.js:getZZZGachaLogByAuthkey`；`lib/gacha/const.js` 四个常量对象；`lib/db.js:getGachaLog/saveGachaLog`；`model/gacha.js:SingleGachaLog`；`utils/time.js:sleep`；`lib/path.js:dataPath` |
| `monthly` 月报账本/统计 | `%菲林`、`%收入统计` 等 | ZZZ-Plugin：`lib/monthly.js:getMonthly/getMonthlyCollect`、`lib/mysapi.js:default`、`lib/authkey.js:getAuthKey`；genshin：`model/mys/NoteUser.js:default` |
| `panelRank` 练度群排名（可选，默认关） | 开启后 `%<角色名>排名` / `%<角色名>排行榜` | `lib/panelRank.js:getPanelRank`（3.0 新增）；`lib/convert/char.js:nameToId/aliasToId` |
| `group` 群成员映射 | 绑定 UID 时写本插件映射、用 NoteUser 反查 | genshin `NoteUser`（不再依赖 3.0 已删除的 `lib/rank.js:getUid2QQsMapping`） |
| `enumerate` 全部账号补全 | 主人级 `%全部抽卡补全` | genshin：`model/mys/NoteUser.js:default`、`model/db/index.js:UserDB`；ZZZ-Plugin：`lib/path.js:dataPath` |
| `aliases` 角色别名解析 | 图鉴别名解析（可选能力） | `lib/convert/char.js:nameToId/aliasToId` |

字段检查：抽卡文件必须是「卡池名 → 记录数组」的对象，每条为对象，否则补全在**写盘前**拒绝；`getPanelRank` 返回值须有数值 `total/mine/page/pages`、非空 `list`，行须有 `position/uid/nickname/value/percentage` 与数值 `score`，否则抛 `UPSTREAM_INCOMPATIBLE`，不把缺字段当 0 分。`is_synthetic`、`is_placeholder` 是本插件附加的说明字段，详见 [数据格式说明](data-format.md)。

## 3.0.0 功能冲突审计（对照 2.5.4 → 3.0.0）

| 项目 | 3.0.0 事实 | 与本插件的关系与处置 |
| --- | --- | --- |
| 角色排名（新增，直接冲突） | `dist/apps/rank.js` 新增 `panelRankQuery`：`(?:群内?)?(?<name>.+?)(?:群内?)?(?:面板)?(?:排名\|排行榜?)\s*(?<page>\d*)$`，默认 priority 70、默认开启；`dist/lib/panelRank.js:getPanelRank` 负责名单与版面数据，主排序是主技能期望伤害、无伤害按驱动盘总分。 | 本插件 `apps/panelRank.js` 的 `RANK_REG` 更宽（含综合榜）且 priority 55、旧 `panelRank.enable` 默认 true，会先截走所有同名指令，3.0 的角色排名永远轮不到。**已处置：**默认 `panelRank.enable=false`，关闭时 `return false` 交回 3.0；显式开启后才用 3.0 `getPanelRank` 的数据按同款版式接管（优先级仍 55，会先于上游 70）。旧的 `%<角色名>综合榜`/加权分模式已移除。 |
| 旧契约导出被删（不是同名指令冲突，但会全局破坏） | 3.0 `dist/lib/rank.js` 不再导出 `getUid2QQsMapping`；新增 `lib/panelRank.js` 导出 `getPanelRank`。 | v1 把旧符号放进了 `rankLib`、`group` 与旧 `panelRank` 能力，升级后 `mods('group')` 会抛 `UPSTREAM_INCOMPATIBLE`，连带 `apps/gachaFull.js:82` 的 UID 解析与旧排行全挂。**已处置：**契约升 v2，删旧导出要求；`group` 只需 genshin `NoteUser`；排行改依赖 `getPanelRank`；`lib/groupUid.js` 只用自己的 UID↔QQ Hash（NoteUser 反查仍在），不再调用已删函数。 |
| 图鉴 / 天赋 / 命座（第三方扩展，非冲突） | 3.0 `README.md`「攻略、图鉴」原文：**“攻略、图鉴建议使用第三方插件，本插件的攻略功能是在没有专业插件的情况下的保底功能。”** 上游 wiki 的 `skillsCommand`/`cinemaCommand` 默认 priority 70，并新增 `%<角色名>影画图`。 | 本插件就是第三方图鉴扩展：`guide.enable` 保持默认 **true**，`apps/guide.js` / `apps/talent.js` priority 55、`apps/weaponGuide.js` 54，均在 wiki 默认 70 之前接管重叠写法；`%<角色名>影画图` 的末尾带“图”，`MINDSCAPE_REG` 的 `影画# 上游兼容性与降级说明

本插件不修改 ZZZ-Plugin 源码，而是在运行时按能力懒加载其 `dist` 内部模块。这些模块不是 ZZZ-Plugin 承诺稳定的公共 API，所以本插件用 `lib/upstreamContract.js` 明确定义所依赖的导出、类型和关键字段，并在启动时做一次只读、非阻塞的自检。

## 契约版本与已验证范围

| 项目 | 值 |
| --- | --- |
| 本插件上游契约 | `CONTRACT_VERSION = 2` |
| 核对版本 | ZZZ-Plugin `3.0.0`（`package.json`） |
| 核对 commit | `1d649136beb46631375cc384b97e135e8035c139`（官方 `main`，`feat/3.0.0` merge） |
| 上一轮实测基线 | `2.5.4` / `0dd0db4a7a2ae9683fe1b5826ffe8d42c9cdde8e`（契约 v1） |
| 本轮核对方式 | 从官方 codeload 下载 3.0.0 源码，对 `dist/**` 导出与 app 的正则/优先级做静态逐项对照；不修改生产 ZZZ 源码与数据 |

3.0.0 是一次跨版本的契约变更：`dist/lib/rank.js` 删除了旧导出，同时新增了完整的 `dist/lib/panelRank.js` 角色排名实现。因此 v1 的“已验证 2.5.4”不能外推到 3.0；本文件与 `lib/upstreamContract.js` 已升级到 v2。契约自检不访问网络、不写盘。上游之后升级、切换分支或自行修改 `dist` 后，请发送 `%zzz补全状态` 重新确认。

## 能力与所需导出

每个能力只装配自己声明的依赖；缺少某能力不会阻止其它能力加载。模块本身导入失败或导出类型不符，都归为 `UPSTREAM_INCOMPATIBLE`。

导入路径除 `genshin/model/mys/NoteUser.js` 与 `genshin/model/db/index.js` 两项来自 genshin 插件外，其余均在 ZZZ-Plugin 的 `dist/` 下；`import.meta` 相对解析，所以安装目录名须保持 `plugins/zzz-gacha-full`、`plugins/ZZZ-Plugin`、`plugins/genshin`。

| 能力（中文名） | 使用功能 | ZZZ-Plugin 3.0 `dist` 中的关键导出 |
| --- | --- | --- |
| `gacha` 抽卡补全 | `%抽卡补全` / 官方重建 / 回滚 | `lib/gacha/core.js:getZZZGachaLogByAuthkey`；`lib/gacha/const.js` 四个常量对象；`lib/db.js:getGachaLog/saveGachaLog`；`model/gacha.js:SingleGachaLog`；`utils/time.js:sleep`；`lib/path.js:dataPath` |
| `monthly` 月报账本/统计 | `%菲林`、`%收入统计` 等 | ZZZ-Plugin：`lib/monthly.js:getMonthly/getMonthlyCollect`、`lib/mysapi.js:default`、`lib/authkey.js:getAuthKey`；genshin：`model/mys/NoteUser.js:default` |
| `panelRank` 练度群排名（可选，默认关） | 开启后 `%<角色名>排名` / `%<角色名>排行榜` | `lib/panelRank.js:getPanelRank`（3.0 新增）；`lib/convert/char.js:nameToId/aliasToId` |
| `group` 群成员映射 | 绑定 UID 时写本插件映射、用 NoteUser 反查 | genshin `NoteUser`（不再依赖 3.0 已删除的 `lib/rank.js:getUid2QQsMapping`） |
| `enumerate` 全部账号补全 | 主人级 `%全部抽卡补全` | genshin：`model/mys/NoteUser.js:default`、`model/db/index.js:UserDB`；ZZZ-Plugin：`lib/path.js:dataPath` |
| `aliases` 角色别名解析 | 图鉴别名解析（可选能力） | `lib/convert/char.js:nameToId/aliasToId` |

字段检查：抽卡文件必须是「卡池名 → 记录数组」的对象，每条为对象，否则补全在**写盘前**拒绝；`getPanelRank` 返回值须有数值 `total/mine/page/pages`、非空 `list`，行须有 `position/uid/nickname/value/percentage` 与数值 `score`，否则抛 `UPSTREAM_INCOMPATIBLE`，不把缺字段当 0 分。`is_synthetic`、`is_placeholder` 是本插件附加的说明字段，详见 [数据格式说明](data-format.md)。

## 3.0.0 功能冲突审计（对照 2.5.4 → 3.0.0）

| 项目 | 3.0.0 事实 | 与本插件的关系与处置 |
| --- | --- | --- |
| 角色排名（新增，直接冲突） | `dist/apps/rank.js` 新增 `panelRankQuery`：`(?:群内?)?(?<name>.+?)(?:群内?)?(?:面板)?(?:排名\|排行榜?)\s*(?<page>\d*)$`，默认 priority 70、默认开启；`dist/lib/panelRank.js:getPanelRank` 负责名单与版面数据，主排序是主技能期望伤害、无伤害按驱动盘总分。 | 本插件 `apps/panelRank.js` 的 `RANK_REG` 更宽（含综合榜）且 priority 55、旧 `panelRank.enable` 默认 true，会先截走所有同名指令，3.0 的角色排名永远轮不到。**已处置：**默认 `panelRank.enable=false`，关闭时 `return false` 交回 3.0；显式开启后才用 3.0 `getPanelRank` 的数据按同款版式接管（优先级仍 55，会先于上游 70）。旧的 `%<角色名>综合榜`/加权分模式已移除。 |
| 旧契约导出被删（不是同名指令冲突，但会全局破坏） | 3.0 `dist/lib/rank.js` 不再导出 `getUid2QQsMapping`；新增 `lib/panelRank.js` 导出 `getPanelRank`。 | v1 把旧符号放进了 `rankLib`、`group` 与旧 `panelRank` 能力，升级后 `mods('group')` 会抛 `UPSTREAM_INCOMPATIBLE`，连带 `apps/gachaFull.js:82` 的 UID 解析与旧排行全挂。**已处置：**契约升 v2，删旧导出要求；`group` 只需 genshin `NoteUser`；排行改依赖 `getPanelRank`；`lib/groupUid.js` 只用自己的 UID↔QQ Hash（NoteUser 反查仍在），不再调用已删函数。 |
 不会吞它。**不是冲突，也不要建议关闭 guide.enable**；上游 wiki 保留为未装专业插件时的保底。 |
| 月报新简写（缺口，非冲突） | 3.0 `dist/lib/monthlyQuery.js` 的 `monthlyPattern` 支持 `%月报26-12`、`%月报26年12月`、`%菲林上` 等；我们的 `hijack.ledger/collect` 仍是有开关的有意劫持。 | 我们 `apps/monthlyHijack.js` 的 `MONTHLY_REG` 只认 4 位年 + 月，3.0 新简写不会被我们劫持，会自动落到上游。没有重叠拦截，属于后续可补的语法缺口；本轮不改月报解析。 |
| 其余新增 | 3.0 新增 `%插件状态`、`%设置角色排名每页20条`、`%关闭全局排名`、`%隐藏角色排名`、`%我的排名` 等。 | 未发现和本插件其它规则的同名冲突；这些上游管理命令在 `panelRank.enable=false` 时天然不经过本插件。显式开启时，`%关闭全局排名`/`%我的排名` 等名字不能解析成真实角色，`rankView` 返回 false 交回上游；`%设置角色排名每页20条` 因尾部不是纯数字而不命中。 |

优先级依据：已核对 3.0.0 的 `dist/apps/rank.js`、`dist/apps/wiki.js` 等规则默认 `priority: 70`，并允许上游 `priority.*` 配置覆盖。Yunzai 侧按 `priority` 升序先处理小者（`lib/plugins/pluginLoader.js` 的 `orderBy(...,"priority", "asc")` 与 `lib/plugins/handler.js` 的 `a.priority - b.priority`）。上游的 `rulePrefix = '^((#|%|/)?(zzz|ZZZ|绝区零))'` 有 zzz 段；与本插件 `COMMAND_PREFIX_SOURCE`（`%|#zzz|#ZZZ|#绝区零`）重叠的读法是 `#zzz/#ZZZ/#绝区零` 三种。

## 不兼容时会发生什么

- 启动自检由 `index.js` 以 `void` 异步执行，不阻塞其它插件，也不会因自检失败阻止本插件加载。正常时记一条 info；有缺失时按能力记 warn，不含任何 Cookie、token 或抽卡数据。
- 真正调用不兼容能力时，抛出带缺失清单与中文提示的 `UpstreamContractError`；各相应指令/写入入口捕获后回复原提示，不会继续写盘或生成错误分数。其它能力继续工作。
- 图鉴等可独立经 Nanoka 资源工作的功能，即使 `aliases` 能力不可用也尽量用本地数据；只有实际需要该能力时才会报错。
- `%zzz补全状态` / `%补全状态`（仅主人）会列出每项能力 ✓/✗、缺失项、当前开关、图鉴快照与各下载线路探测结果。

## 指令优先级与截停策略

| 本插件 app | 声明优先级 | 针对的指令 | 与上游关系 |
| --- | --- | --- | --- |
| `apps/gachaFull.js` | 60 | `%抽卡补全`等补全/回滚指令 | 本插件独有命名；不覆盖上游抽卡查询 |
| `apps/monthlyHijack.js` | 60 | `%菲林`/`%月报`/`%收入`及其统计 | 比上游月报默认 70 先运行；开关关闭、未绑定/无 CK 或无数据时返回 `false` 交回原插件 |
| `apps/nanokaAssets.js` | 56 | `%更新图鉴资源` | 本插件独有 |
| `apps/panelRank.js` | 55 | 开启时 `%<角色名>排名` / `%<角色名>排行榜`（含 `群内`/`面板`/页码） | **默认关闭**，`return false` 交回 3.0 自带角色排名；只有显式 `panelRank.enable=true` 才接管并与上游同名（3.0 默认 70） |
| `apps/guide.js`、`apps/talent.js` | 55 | 角色图鉴 / 天赋 / 命座 | 第三方图鉴扩展（3.0 README 明言图鉴建议用第三方，上游 wiki 为保底）；默认开启，55 早于 wiki 默认 70。共用 `guide.enable` |
| `apps/weaponGuide.js` | 54 | 音擎图鉴/专武图鉴 | 本插件独有；共用 `guide.enable` |
| `apps/status.js` | 54 | `%zzz补全状态`/`%补全状态` | 本插件独有诊断入口，仅主人 |

若上游修改优先级或新增同名指令，本插件没有自动适配的承诺：请先用状态自检确认契约，并通过上游配置让月报劫持继续生效；必要时关闭 `hijack.ledger` / `hijack.collect` 回到上游行为。

## 维护者核对步骤

1. 对照上表逐项确认 `dist` 路径与导出（`lib/mods.js` 会动态 `import`）。3.0 起只需 `lib/panelRank.js:getPanelRank`，不要再把已删除的 `lib/rank.js:getUid2QQsMapping` 加回契约。
2. 检查 `getPanelRank` 返回的字段仍符合 `checkPanelRankShape`、抽卡读写返回结构未变。
3. 运行 `npm test`（Node 20/24 矩阵亦在 CI 中执行），并至少在一个隔离环境做启动自检与图鉴实测。
4. 升级已验证版本/commit 时同步更新本文件与 `lib/upstreamContract.js` 的契约版本（如结构变更）。