# zzz-gacha-full

TRSS-Yunzai（云崽）《绝区零》模块化增强插件：以独立指令扩展 ZZZ-Plugin 的能力，不修改上游源码。运行环境：**Node.js >= 20**；仅在重建图鉴资源时需要 **Python >= 3.12 + Pillow**。

> 所有命令只接受四种前缀：`%`、`#zzz`、`#ZZZ`、`#绝区零`；不再接受 `/`、`％`、裸 `#` 或省略前缀。

> 本插件定位为 **ZZZ-Plugin 的扩展插件**：提供全量抽卡补全、菲林账本/收入统计深色面板与可选的同款练度群排名等扩展，不修改 `ZZZ-Plugin` 任何源码，只在运行时复用其 `dist` 模块与数据，安全无侵入。
>
> 已适配 **锅巴面板**：可在面板「插件配置 → 绝区零插件扩展」里用开关控制是否劫持 ZZZ 月报指令，无需重启、即时生效。

## 模块一览

- **抽卡重建**：全量明细补全、官方调配统计重建、占位/合成标记、写前备份与主人级回滚。
- **月报劫持**：`%菲林` 账本与 `%收入统计` 的深色面板；`hijack.ledger` / `hijack.collect` 默认开启，可即时关闭交回上游。
- **练度排行（可选）**：ZZZ-Plugin 3.0 已自带角色排名；本插件同名版式**默认关闭**（`panelRank.enable=false`），开启后复用 3.0 的 `getPanelRank` 数据与同款版面。
- **图鉴资源**：角色图鉴、天赋/命座、音擎/专武图鉴与普通目录 `assets` 增量快照；`guide.enable` 与 `guide.autoUpdateAssets` 默认开启，`guide.assetProxy` 默认 `https://ghproxy.mihomo.me/`。
- **通用集成工具**：上游契约自检与能力隔离降级、统一命令前缀、主人级 `%zzz补全状态` 只读诊断、备份工具、共享超时 HTTP。

详细边界与数据流见 [架构文档](docs/architecture.md)，已验证上游版本/commit 与降级策略见 [兼容性说明](docs/compatibility.md)，抽卡附加字段与回滚前必读见 [数据格式说明](docs/data-format.md)。

## 安装

1. 把本仓库克隆/放入 Yunzai 的 `plugins/` 目录：
   ```bash
   cd Yunzai/plugins
   git clone --depth=1 https://github.com/wangdefa1001/zzz-gacha-full.git
   ```
2. 依赖：需已安装 **ZZZ-Plugin**（提供抽卡数据与渲染）与 **genshin** 插件、**miao-plugin** 资源。
3. 如缺依赖，在 Yunzai 根目录执行 `pnpm i`。
4. 重启 bot。

## 更新

```bash
cd Yunzai/plugins/zzz-gacha-full
git pull
```
然后重启 bot。

## 功能

### 1. 抽卡记录全量补全
官方抽卡页只保留有限历史，本插件通过「官方调配统计」接口把每个卡池按 S 级出货阶梯**整池重建**，补全历史段，使 `#zzz抽卡分析` 图表的 pity、总抽数、早期 S（如 1.0 艾莲）与官方一致。

命令（前缀 `%`）：
| 命令 | 说明 |
| --- | --- |
| `%抽卡补全` | 补全当前绑定账号（明细 + 官方调配统计重建，会写盘，先自动备份） |
| `%抽卡补全预览` | 预览，不写盘 |
| `%抽卡补全官方` / `%抽卡补全官方预览` | 仅用官方调配统计重建（预览不写盘） |
| `%全部抽卡补全`（及 `预览`/`官方`/`官方预览`） | 对本机所有已绑定账号执行（**仅主人**） |

#### 备份与回滚

每次 `%抽卡补全`、`%抽卡补全官方`、`%全部抽卡补全` 这类会写入的用户动作，只在第一次写盘前自动备份一次（每个 UID 保留最近 10 份）；预览不写盘、不备份。

| 命令 | 说明 |
| --- | --- |
| `%抽卡回滚` | **仅主人**：按最新在前列出备份序号、时间、总条数、占位/合成 S 数量和分池条数 |
| `%抽卡回滚预览 <序号>` | **仅主人**：只读对比当前记录与目标备份；不写入、不建备份 |
| `%抽卡回滚 <序号>` | **仅主人**：先自动保存恢复前状态为安全备份，再通过上游 `saveGachaLog` 写入并回读核验；失败会尝试自动还原，并告知安全备份序号以便撤销 |

重建的合成 S 带 `is_synthetic: true`，占位带 `is_placeholder: true`；这些是本插件的附加说明字段，不是 UIGF/SRGF 字段。**UIGF/SRGF 导入导出兼容尚未实现**；外部工具可能误计数或丢标记，详见 [数据格式说明](docs/data-format.md)。

### 2. `%菲林` 菲林账本 / 收入统计（全部劫持 ZZZ 月报）
劫持 ZZZ 原月报的全部指令，改为黑黄风格的「菲林账本 / 收入统计」卡片图，数据来自米游社官方「零号账本」接口 + 抽卡记录接口。

| 命令 | 界面 | 内容 |
| --- | --- | --- |
| `%菲林` / `%月报` / `%收入` / `%菲林9月` / `%菲林上月` / `%菲林2025年9月` | 菲林账本 | 当月/指定月收入预览（菲林/母带/邦布券）+ 菲林收入组成（各来源占比进度条）+ 当前持有资源 |
| `%菲林统计` / `%月报统计` / `%收入统计` 等 | 收入统计 | 全量累计收入 + 每月细则（每页 6 个月，`%菲林统计 2` 翻页） |

- 关键词 `monthly / 菲林 / 邦布券 / 收入 / 月报` 均支持；命令前缀只接受 `%`、`#zzz`、`#ZZZ`、`#绝区零`。
- **母带口径**：收入侧「母带」= 加密母带 + 原装母带合计（官方 `MatserTapeData`，复用 ZZZ 原月报合并图标）；当前持有侧仍分开显示两项。
- 未绑定 / 无 CK / 数据拉取失败时交回原插件，保持原体验；月报与当前持有任一成功即出图。
- 统计拉取全部历史月份，单个请求失败自动跳过该月。

### 3. 练度群排名（可选，默认关闭）

ZZZ-Plugin 3.0 已自带**角色排名**：按主技能期望伤害排序，没有伤害数据时按驱动盘总分，同分按盘分、再按 UID 升序；参榜资格来自本群成功 `%更新面板` / `%更新展柜面板` 的账号。本插件的同名实现现在只作可选替代版：**`panelRank.enable` 默认 false**，关闭时交回 3.0 原生排名；开启后才用 3.0 的 `getPanelRank` 数据，按 3.0 同款版式渲染。

| 命令 | 说明 |
| --- | --- |
| `%艾莲排名` / `%艾莲排行榜` | 开启后按 3.0 的角色排名数据展示群内排行（可带 `群内`/`面板`） |
| `%艾莲排名 2` | 第 2 页（页码由 3.0 `getPanelRank` 处理） |

- **版式对齐 3.0**：顶部角色横幅与 `AGENT RANKING` 标识、角色名+元素、`期望伤害 · 技能名` 或 `驱动盘总分` 指标；摘要条显示参榜账号、我的名次、`PAGE 页/总页`；列序为 名次｜绳匠｜影画｜音擎｜驱动盘总分或套装｜期望伤害或驱动盘总分，行内有名次徽章、头像（无图用首字）、`我` 标记、影画/等级、音擎图标与阶级、评级、套装、数值和相对进度条，本人与前几名高亮。
- **数据与参榜**：完全由 3.0 `dist/lib/panelRank.js:getPanelRank` 返回的 `total/mine/page/pages/theme/list` 等字段驱动，不自算加权分；服从 3.0 的全局/群开关、隐藏设置和官方参榜名单（同群成功更新面板后才进入）。
- **分页**：跟随 3.0 的共享设置 `%设置角色排名每页20条`（默认 15、范围 1~30）；本插件不再保留旧 `maxDisplay` 配置。
- **默认与接管**：`panelRank.enable` 默认 false，3.0 原版排名不受影响。显式开启后，本插件 priority 55 会先于上游同名默认 70 接管 `%<角色名>排名`；把开关关掉即可回到 3.0。旧 `%艾莲综合榜` 与自造加权分口径已移除。

### 4. 代理人图鉴 / 天赋 / 命座（第三方扩展，默认开启）

> ZZZ-Plugin 3.0 的 README「攻略、图鉴」明确写：**攻略、图鉴建议使用第三方插件**，上游 wiki 是没有专业插件时的保底。因此本插件作为第三方图鉴扩展，`guide.enable` 保持默认 **true**，`apps/guide.js` / `apps/talent.js` priority 55、`apps/weaponGuide.js` 54 仍排在 wiki 默认 70 之前。详见 [兼容性说明](docs/compatibility.md)。

一图流角色资料卡，包含基础/进阶属性、角色介绍、装束头像、常用音擎、驱动盘推荐组合与词条、突破/技能材料总量、技能升级优先级、招式列表和意象影画；配套独立的「技能与倍率」及「意象影画」界面。

| 命令 | 说明 |
| --- | --- |
| `%艾莲图鉴` / `%艾莲资料` / `%艾莲档案` | 查看艾莲图鉴 |
| `%图鉴 艾莲` | 同上，角色名后置 |
| `%艾莲天赋` / `%艾莲技能` / `%天赋 艾莲` | 技能与倍率（角色介绍 + 按类别列出招式详情、核心被动等级成长） |
| `%艾莲命座` / `%艾莲影画` / `%命座 艾莲` | 意象影画 1-6（角色介绍 + 效果 + 故事） |
| `%深海访客图鉴` / `%图鉴 深海访客` | 音擎图鉴（基础攻击力、副词条 0~50 级晋升数值、音擎效果 R1~R5 数值 `/` 分隔、突破材料按 20~60 级分段、音擎故事） |
| `%艾莲专武图鉴` / `%艾莲音擎图鉴` / `%艾莲专武` / `%专武 艾莲` | 按代理人查其专属音擎图鉴（角色名同样支持外号） |

- 角色名支持常用别名与外号，例如 `%鲨鱼妹图鉴`、`%鲨鱼妹天赋`、`%星见雅命座`、`%鲨鱼妹专武图鉴`、`%11号图鉴` 均可触发。
- 资料与图标来自 Nanoka 静态数据，放在本仓库 `assets` 分支的**普通目录**（不进主代码树）：根下是 `manifest.json`、`character.json` / `weapon.json` / `equipment.json`、`zh/`、`ui/`、`presentation/`，没有 tar 包、没有版本目录也没有 `version.json`。可在 GitHub 上直接浏览、单独替换某个文件；客户端经国内代理取 `manifest.json`，再按其中每个文件的 `size`+`sha256` 只下载新增或变化的文件到 `plugins/zzz-gacha-full/data/nanoka/.store/<revision>/`。之后查询全本地读盘，不连 Cloudflare、不需要手动放缓存。
- **新角色自动更新**：GitHub Actions 每周日检查 Nanoka `manifest.json` 的 `zzz.latest`（仅作构建触发源/溯源，不进文件名、路径或快照名），自动把结果同步到 `assets` 分支的同一套普通目录；Git 只提交新增/变化文件。机器人启动后与查询新角色时自动检查资源 `revision`，只下载新增或变化文件。即使本地别名表还没收录新角色，也会从 `zh/character/*.json` 直接匹配中文名。
- 下载代理可在**锅巴面板**修改（见第 5 节），支持多个代理逗号/换行分隔，失败自动回退 GitHub 直连；也可发 `%更新图鉴资源` 立即按新代理同步。
- 所有图片内联为 data URI，不依赖渲染 base 路径；Boss 掉落材料图集按首帧裁切显示。
- 常用音擎取专武（按 Nanoka 图标名 `Weapon_<S|A>_<角色ID>` 精确匹配），驱动盘组合按 Nanoka 的「4件套 + 2件套」口径展示。
- 音擎图鉴与意象影画采用 640px 单列手机长图排版，角色图鉴与天赋页保持 900px 双栏。
- 天赋 / 命座 / 音擎图鉴与代理人图鉴共用 `guide.enable` 开关。

#### 图鉴资源更新与自检

- `assets` 分支是普通文件夹：`manifest.json` 的 `files` 记录每个列的相对路径的 `size`+`sha256`，`revision` 是这些条目按排序计算的内容摘要。它不是游戏版本号——资源内容不变，`revision` 就不变；只加一两个新角色时只有相关文件改变。
- 本地快照在 `data/nanoka/.store/<revision>/`，`data/nanoka/.current` 指向当前 `revision`。同步时逐个文件对比：覆盖的 `sha256` 相同就从旧快照 hard-link 复用，缺失/变化才下载；全部文件的 `size` 和 `sha256` 都通过后才把 staging 原子改名为新快照并切 `.current`。中途失败会清 staging、保留旧快照并按退避重试；渲染固定开始时的 `revision`，不会拆开同一次出图。旧版 `data/nanoka/<版本>/` 布局和上一版 schema 1 快照可以只读兼容，首次新同步能复用其中内容相同的文件。
- 资源就绪时查询只读本地并去重内联图片；首次缺资源最多等 1 秒给后台准备，仍未完成会提示稍后重试。`%更新图鉴资源` 会重新检查 `manifest.json`，默认的 `guide.autoUpdateAssets` 开关控制自动检查。
- 构建器会为角色头像、音擎图与元素图标生成 `presentation/` 预览缩略图（只等比缩小，不放大也不加透明留白）；同名图标重复引用只编码一份。`scripts/build-nanoka-assets.py` 输出平铺目录与 schema 2 manifest，不再写 tar 或 `version.json`；workflow 用 rsync 写回 `assets` 的同一套目录，文件没变就不提交。`sourceVersion` 只供构建器跳过无变化的抓取，不参与资源标识。
- 四个图鉴出图向 Runtime 的截图参数传 `quality:82`（见 `lib/renderOptions.js`），保持原尺寸、布局与默认格式；本插件旧配置/渲染器默认质量 90 的部署会得到更小的文件。若使用了会在 `imgType:'png'` 时忽略 quality 的渲染器，输出仍为原样；别的动作不使用此参数。
- 上游 Nanoka 文本含 `{LAYOUT_CONSOLECONTROLLER#…}{LAYOUT_FALLBACK#摇杆}`，三个文本清洗入口保留可读的「摇杆」并移除内部标记。
- 出图排查可搜日志 `[zzz-gacha-full][perf]`：`guide_query` 记录视图构建 `buildMs`（含该次视图数据解析与组装）、真正截图调用区间 `renderMs`（含模板写入、截图与消息出口等待）和从处理入口到结束的 `totalMs`，三者不是互斥分段，不改用它们推算网络下载耗时。另记录唯一内嵌图片数、CSS 图片字节、缺失图标数和资源摘要 `assetRevision`；`asset_sync` 记录后台结果的耗时、revision、下载/复用数与错误代码，`guide_dispatch` 记录未出图的分发路径。不记录用户消息、令牌或图片数据。
- 契约、回滚、诊断、图鉴视图与下载同步的行为测试在 `test/`，只使用自造数据与注入替身，不访问真实账号/Nanoka 数据。在插件根目录运行 `npm test`（即 `node test/run-tests.mjs`，需 Node >= 20）；它使用进程内测试并隔离临时数据目录，不需要 `npm install`。

### 5. 状态自检（仅主人）

| 命令 | 说明 |
| --- | --- |
| `%zzz补全状态` / `%补全状态` | 输出插件与 Node 版本、6 项上游契约逐项结果、生效中的开关与默认值、图鉴资源快照/revision/最近错误、各下载线路的只读连通性探测 |

状态命令只读：不写 `data`、不触发同步、不切换快照。代理主机与路径外的凭据/query 会脱敏；每个线路约 3 秒超时、并行探测，全部失败也不影响其它结果。逐项开关的默认值与修改方法见下节。

### 6. 锅巴面板配置

安装锅巴面板后，在「插件配置 → 绝区零插件扩展」里可开关以下项（**即时生效，无需重启**）：

| 配置项 | 默认 | 说明 |
| --- | --- | --- |
| 劫持账本 | 开 | 关掉后 `%菲林` / `%月报` / `%收入` 等恢复 ZZZ-Plugin 原月报 |
| 劫持统计 | 开 | 关掉后 `%菲林统计` 等恢复 ZZZ-Plugin 原统计 |
| 启用练度群排名 | 关 | ZZZ-Plugin 3.0 已自带角色排名；开启后本插件才用 3.0 的 `getPanelRank` 数据以同款版式接管同名指令 |
| 启用代理人图鉴 | 开 | 关掉后 `%<角色名>图鉴` / `%<角色名>天赋` / `%<角色名>命座` / `%<角色名>专武图鉴` 不再响应 |
| 自动更新图鉴资源 | 开 | 启动后、查询新角色时自动检查 `assets` 分支的 `manifest.json` 并只取新增/变化文件；关掉后仅 `%更新图鉴资源` 手动更新 |
| 图鉴资源下载代理 | `https://ghproxy.mihomo.me/` | 可填多个代理，逗号或换行分隔，按顺序尝试，失败回退 GitHub 直连；留空则直连 |

也可手动编辑 `config/config.json`（格式见 `config/config.example.json`）；该文件不纳入 git，更新插件不会被覆盖。

## 运行环境、CI 与兼容性

- **Bot 运行**：Node.js >= 20（`package.json` 的 `engines.node`）；需已安装 ZZZ-Plugin、genshin 与 miao-plugin 资源。Bot 本身不需要 Python，也不需要运行 `npm install`。
- **图鉴资源重建脚本**：Python >= 3.12，`python -m pip install -r scripts/requirements.txt` 安装 Pillow。普通查询只读已发布快照，不需要 Python。
- **测试**：`npm test` 不联网、使用隔离临时目录；CI（`.github/workflows/ci.yml`）在 push、PR、手动触发时运行 Node 20 与 Node 24 两档 `npm test`，并用 Python 3.12 安装 `scripts/requirements.txt` 后对资源构建脚本执行 `py_compile`（缓存放临时目录），权限只读 `contents`。
- **上游兼容**：契约 v2 的核对基线为 ZZZ-Plugin **3.0.0 / commit `1d649136beb46631375cc384b97e135e8035c139`**；自检不兼容时按能力给出中文降级提示，其它能力不受影响。3.0 的冲突审计、范围、导出清单与指令优先级见 [docs/compatibility.md](docs/compatibility.md)。

## 目录结构

```
index.js              插件入口（import.meta 定位目录，扫描 apps/*）
guoba.support.js      锅巴面板适配（扩展插件信息 + 劫持开关等配置）
apps/gachaFull.js     %抽卡补全 系列指令
apps/monthlyHijack.js %菲林 系列月报劫持（账本/统计，读开关）
apps/panelRank.js     %<角色名>排名 可选练度群排名指令（默认关）
apps/guide.js         %<角色名>图鉴 代理人图鉴指令
apps/talent.js        %<角色名>天赋 / %<角色名>命座 指令
apps/weaponGuide.js   %<音擎名|角色名专武>图鉴 音擎图鉴指令
apps/nanokaAssets.js  %更新图鉴资源 手动同步指令
apps/status.js        %zzz补全状态 / %补全状态 只读自检（仅主人）
lib/commandPrefix.js  命令前缀唯一来源（% / #zzz / #ZZZ / #绝区零）
lib/panelRank.js      可选练度群排名数据层（薄封装 3.0 getPanelRank）
lib/nanoka.js         Nanoka 静态数据与图标缓存层
lib/nanokaAssets.js   图鉴资源目录（assets 分支）代理可配的增量同步层
lib/guideView.js      代理人图鉴数据汇总（含 data URI 内联）
lib/talentView.js     技能与倍率 / 意象影画数据汇总
lib/weaponGuideView.js 音擎图鉴数据汇总
lib/reconstruct.js    按 S 阶梯整池重建
lib/gachaFlags.js     经上游 SingleGachaLog 重建记录时保留占位/合成标记
lib/official.js       官方「调配统计」接口
lib/resources.js      当前资源 cur_tickets 解析
lib/httpJson.js       共享 HTTP JSON 超时/重试封装
lib/gachaBackup.js    抽卡记录写前备份（保留最近 10 份）
lib/gachaRestore.js   备份摘要、只读预览与安全恢复/撤销
lib/upstreamContract.js 纯上游契约声明、能力隔离与字段校验
lib/diagnostics.js    状态文本格式化、URL 脱敏与限时线路探测
lib/groupUid.js       群成员 UID→QQ 映射（Redis Hash）
lib/imageSet.js       图片去重内联
lib/perf.js           出图耗时统计
lib/fill.js / lib/offfill.js  明细补全 / 官方重建写盘
lib/monthlyView.js    月报数据整理（收入组成/母带口径/年月解析）
lib/config.js         插件自有配置读写（config/config.json）
lib/mods.js           按能力惰性加载并校验 ZZZ-Plugin 模块；启动自检
lib/resolve.js        CK/绑定解析
lib/roleArt.js        立绘随机/按编号取图（内联 data URI）
lib/renderOptions.js  图鉴渲染参数
lib/charAliases.js / lib/enumerate.js  别名与枚举辅助
config/config.json    用户实际配置（锅巴面板写入，不入库）
scripts/build-nanoka-assets.py  按 Nanoka 上游数据构建平铺目录 + manifest
scripts/nanoka_presentation.py  预览缩略图生成
.github/workflows/nanoka-assets.yml  每周日同步普通资源目录到 assets 分支
.github/workflows/ci.yml              Node 20/24 测试 + Python 3.12 脚本语法检查
docs/architecture.md  模块分组、依赖方向与数据流
docs/compatibility.md 上游契约、已验证版本/commit、降级与优先级
docs/data-format.md   抽卡附加字段、备份/回滚与 UIGF/SRGF 兼容警告
resources/common/     锅巴面板插件图标
resources/resources/  账本+统计+群排名+图鉴卡片模板/CSS/图标
test/                 自造数据的行为测试（node test/run-tests.mjs）
```

## 免责
仅调用米哈游公开的官方数据接口用于个人数据展示，请合理使用，遵守游戏与平台条款。

## License
MIT
