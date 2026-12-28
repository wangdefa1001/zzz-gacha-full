# 上游兼容性与降级说明

本插件不修改 ZZZ-Plugin 源码，而是在运行时按能力懒加载其 `dist` 内部模块。这些模块不是 ZZZ-Plugin 承诺稳定的公共 API，所以本插件用 `lib/upstreamContract.js` 明确定义所依赖的导出、类型和关键字段，并在启动时做一次只读、非阻塞的自检。

## 契约版本与已验证范围

| 项目 | 值 |
| --- | --- |
| 本插件上游契约 | `CONTRACT_VERSION = 1` |
| 实测 ZZZ-Plugin 版本 | `2.5.4`（`package.json`） |
| 实测 commit | `0dd0db4a7a2ae9683fe1b5826ffe8d42c9cdde8e` |
| 实测运行环境 | TRSS-Yunzai（手机容器内隔离副本）；Linux aarch64，Node `v24.22.3` |
| 实测方式 | 隔离副本加载本插件，契约自检、状态指令与四类图鉴出图；不改生产 ZZZ 源码与数据 |

这里的版本/commit 是从隔离手机环境的实际 ZZZ-Plugin 安装读出的**已验证点**，不是对所有 2.x 版本的兼容承诺。ZZZ-Plugin 升级、切换分支或自行修改 `dist` 后，请发送 `%zzz补全状态` 重新确认。契约自检不访问网络、不写盘。

## 能力与所需导出

每个能力只装配自己声明的依赖；缺少某能力不会阻止其它能力加载。模块本身导入失败或导出类型不符，都归为 `UPSTREAM_INCOMPATIBLE`。

导入路径以仓库旧版 `mods.js` 的实际复用为准：除 `genshin/model/mys/NoteUser.js` 与 `genshin/model/db/index.js` 两项来自 genshin 插件外，其余均在 ZZZ-Plugin 的 `dist/` 下；`import.meta` 相对解析，所以安装目录名须保持 `plugins/zzz-gacha-full`、`plugins/ZZZ-Plugin`、`plugins/genshin`。

| 能力（中文名） | 使用功能 | ZZZ-Plugin `dist` 中的关键导出 |
| --- | --- | --- |
| `gacha` 抽卡补全 | `%抽卡补全` / 官方重建 / 回滚 | `lib/gacha/core.js:getZZZGachaLogByAuthkey`；`lib/gacha/const.js` 四个常量对象；`lib/db.js:getGachaLog/saveGachaLog`；`model/gacha.js:SingleGachaLog`；`utils/time.js:sleep`；`lib/path.js:dataPath` |
| `monthly` 月报账本/统计 | `%菲林`、`%收入统计` 等 | ZZZ-Plugin：`lib/monthly.js:getMonthly/getMonthlyCollect`、`lib/mysapi.js:default`、`lib/authkey.js:getAuthKey`；genshin：`model/mys/NoteUser.js:default` |
| `panelRank` 练度群排名 | `%角色名排名` / 综合榜 | ZZZ-Plugin：`lib/db.js:getPanelData`、`lib/rank.js:getUid2QQsMapping/isUserRankAllowed`、`lib/convert/char.js:nameToId/aliasToId`、`model/avatar.js:ZZZAvatarInfo`、`lib/download.js` 三个头像/音擎函数；genshin：`NoteUser` |
| `group` 群成员映射 | 绑定 UID 时写群映射、解析指令 UID | genshin `NoteUser`；ZZZ-Plugin `lib/rank.js:getUid2QQsMapping` |
| `enumerate` 全部账号补全 | 主人级 `%全部抽卡补全` | genshin：`model/mys/NoteUser.js:default`、`model/db/index.js:UserDB`；ZZZ-Plugin：`lib/path.js:dataPath` |
| `aliases` 角色别名解析 | 图鉴别名解析（可选能力） | `lib/convert/char.js:nameToId/aliasToId` |

字段检查：抽卡文件必须是「卡池名 → 记录数组」的对象，每条为对象，否则补全在**写盘前**拒绝；面板头像必须同时有非空 `id` 与有限数值的 `proficiency_score`，否则停止该次排行，不把坏数据静默当作 0 分。`is_synthetic`、`is_placeholder` 是本插件附加的说明字段，详见 [数据格式说明](data-format.md)。

## 不兼容时会发生什么

- 启动自检由 `index.js` 以 `void` 异步执行，不阻塞其它插件，也不会因自检失败阻止本插件加载。正常时记一条 info；有缺失时按能力记 warn，不含任何 Cookie、token 或抽卡数据。
- 真正调用不兼容能力时，抛出带缺失清单与中文提示的 `UpstreamContractError`；各相应指令/写入入口捕获后回复原提示，不会继续写盘或生成错误分数。其它能力继续工作。
- 图鉴等可独立经 Nanoka 资源工作的功能，即使 `aliases` 能力不可用也尽量用本地数据；只有实际需要该能力时才会报错。
- `%zzz补全状态` / `%补全状态`（仅主人）会列出每项能力 ✓/✗、缺失项、当前开关、图鉴快照与各下载线路探测结果。

## 指令优先级与截停策略

下表只记录代码里**实际声明**的优先级与已验证上游的默认声明，不推断或伪造上游行为。已核对隔离环境 ZZZ-Plugin 2.5.4：`dist/apps/rank.js`、`dist/apps/monthly.js`、`dist/apps/gachalog.js` 的 `priority` 默认均为 `70`，并允许由上游 `priority.monthly` 等设置覆盖。Yunzai 侧实际按 `priority` 升序排序后依次处理（`lib/plugins/pluginLoader.js` 的 `orderBy(..."priority"..., "asc")` 与 `lib/plugins/handler.js` 的 `a.priority - b.priority`）。

| 本插件 app | 声明优先级 | 针对的指令 | 与上游关系 |
| --- | --- | --- | --- |
| `apps/gachaFull.js` | 60 | `%抽卡补全`等补全/回滚指令 | 本插件独有命名；不覆盖上游抽卡查询 |
| `apps/monthlyHijack.js` | 60 | `%菲林`/`%月报`/`%收入`及其统计 | 比上游月报默认 70 先运行；开关关闭、未绑定/无 CK 或无数据时返回 `false` 交回原插件 |
| `apps/nanokaAssets.js` | 56 | `%更新图鉴资源` | 本插件独有 |
| `apps/panelRank.js` | 55 | `%<角色名>排名`/综合榜 | 本插件自补的练度排行，不占用上游玩法排名名称 |
| `apps/guide.js`、`apps/talent.js` | 55 | 角色图鉴/天赋/命座 | 本插件独有；共用 `guide.enable` |
| `apps/weaponGuide.js` | 54 | 音擎图鉴/专武图鉴 | 本插件独有；共用 `guide.enable` |
| `apps/status.js` | 54 | `%zzz补全状态`/`%补全状态` | 本插件独有诊断入口，仅主人 |

若上游修改优先级或新增同名指令，本插件没有自动适配的承诺：请先用状态自检确认契约，并通过上游配置让月报劫持继续生效；必要时关闭 `hijack.ledger` / `hijack.collect` 回到上游行为。上游优先级和指令匹配来自 2.5.4 隔离环境实际 `dist` 源码。

## 维护者核对步骤

1. 对照上表逐项确认 `dist` 路径与导出（`lib/mods.js` 会动态 `import`）。
2. 检查 `proficiency_score` 仍为可计算的数值属性、抽卡读写返回结构未变。
3. 运行 `npm test`（Node 20/24 矩阵亦在 CI 中执行），并至少在一个隔离环境做启动自检与四类图鉴实测。
4. 升级已验证版本/commit 时同步更新本文件与 `lib/upstreamContract.js` 的契约版本（如结构变更）。
