# zzz-gacha-full

TRSS-Yunzai（云崽）《绝区零》增强插件：**全量抽卡记录补全** + **`%菲林` 显示当前资源**。

> 本插件不修改 `ZZZ-Plugin` 任何源码，只在运行时复用其 `dist` 模块与数据，安全无侵入。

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

### 2. `%菲林` 显示当前资源
劫持原本的 `%菲林`（ZZZ 月报），改为展示账号**当前持有资源**（菲林、加密母带、原装母带、邦布券、复色菲林），并生成资源卡片图。数据来自官方抽卡记录接口的 `cur_tickets` 字段。

- `%菲林` → 当前资源卡片 + 文字汇总（数量为 0 的项自动隐藏）
- `%菲林9月` / `%菲林统计` / `%月报` / `%收入` → 仍为 ZZZ 原月报（不劫持）

## 安装

1. 把本仓库克隆/放入 Yunzai 的 `plugins/` 目录：
   ```bash
   cd Yunzai/plugins
   git clone https://github.com/wangdefa1001/zzz-gacha-full.git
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

## 目录结构

```
index.js              插件入口（扫描 apps/*，打印加载横幅）
apps/gachaFull.js     %抽卡补全 系列指令
apps/monthlyHijack.js %菲林 → 当前资源
lib/official.js       官方「调配统计」接口
lib/reconstruct.js    按 S 阶梯整池重建
lib/fill.js           明细补全（authkey 接口）
lib/offfill.js        官方重建写盘（含备份）
lib/resources.js      当前资源 cur_tickets 解析
lib/resolve.js        CK/绑定解析
lib/mods.js           惰性复用 ZZZ-Plugin 模块
resources/resources/  资源卡片模板/CSS/图标
```

## 免责
仅调用米哈游公开的官方数据接口用于个人数据展示，请合理使用，遵守游戏与平台条款。

## License
MIT
