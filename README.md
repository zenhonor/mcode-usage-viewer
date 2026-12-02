# mcode-usage-viewer

**中文** ｜ [English](README.en.md)

[![Platform](https://img.shields.io/badge/platform-MiniMax%20Code%20desktop-6f42c1?style=flat-square)](https://www.minimax.io)
[![Plugin size](https://img.shields.io/badge/plugin%20size-~200%20KB-blue?style=flat-square)](https://github.com/zenhonor/mcode-usage-viewer/tree/main/plugin)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2022.5-339933?style=flat-square)](https://nodejs.org/)
[![Runtime](https://img.shields.io/badge/runtime-local%20sessions-lightgrey?style=flat-square)](https://github.com/zenhonor/mcode-usage-viewer#%E7%8E%AF%E5%A2%83%E8%A6%81%E6%B1%82)
[![License](https://img.shields.io/badge/license-MIT-3DA639?style=flat-square)](https://github.com/zenhonor/mcode-usage-viewer/blob/main/LICENSE)

> 给 [MiniMax Code](https://www.minimax.io) 桌面版加一条会话状态条：上下文占用、本会话的输入/输出用量（含子代理）与**当前 provider 的套餐剩余额度**，和输入框下方的原生统计栏互补。

MiniMax Code 输入框下方的原生栏显示 TTFT、生成速度、总 token 与缓存命中率，但给不了输入/输出拆分（含派出的子代理），也不显示你订阅的套餐还剩多少。这个插件补上这些，并且会**按当前会话实际使用的 provider** 去查它自己的额度 —— 你切到哪家，它就查哪家，切换模型后最多 30 秒自动跟上。

---

## 目录

- [功能](#功能)
- [支持哪些 provider 的额度](#支持哪些-provider-的额度)
- [状态与降级](#状态与降级)
- [环境要求](#环境要求)
- [安装](#安装)
- [配置](#配置)
- [隐私与数据](#隐私与数据)
- [已知限制](#已知限制)
- [版本与发布](#版本与发布)
- [开发](#开发)
- [致谢](#致谢)
- [许可证](#许可证)

## 功能

**输入框上方一行**（与输入框下方的原生统计栏分工，不重复）：

![输入框上方的会话状态条](assets/status-band.png)

- **上下文占用** —— 最近一次请求的提示词占用量 ÷ 窗口大小；≥70% 提醒、≥90% 危险
- **累计用量** —— 本会话输入总量（缓存 + 非缓存）与输出总量，**含派出的子代理**
- **套餐额度** —— 当前 provider 的前两个额度窗口，剩余百分比；剩余 < 10% 升为警示态；余额型 provider 显示金额
- **右侧两个图标** —— ⟳ 立刻重取用量与额度（不必等下一拍）；ⓘ 打开详情页

> TTFT、生成速度、总 token 与缓存命中率由输入框下方的原生统计栏显示，插件条不再重复这两项；详情页仍保留速度、命中率与各自的统计口径。

**详情页**（点右侧的 ⓘ 图标打开，侧栏页签）：

- 会话用量：模型、轮次与调用次数、输入拆分（缓存 / 非缓存）、输出、命中率、生成速度与端到端吞吐
- 主会话与子代理：分别列出调用次数、输出与生成速度，以及合计（没有子代理时整张卡片不出现）
- 上下文：占用量 / 窗口与百分比，以及系统提示 / 记忆 / 工具 / 技能 / 消息 / 其他六类构成（0 token 的类不占行）
- 套餐额度：provider 名称与档位（有则显示）、每个窗口的「剩余 X%，Y 后重置」、最近查询时间
- 最近 5 次调用：时间、输入 / 缓存 / 输出、生成速度，子代理的调用带「子」标记
- MiniMax 订阅 Key 设置（仅在确实需要时才出现）

## 支持哪些 provider 的额度

**自动识别**：插件按 `model` 前缀读 `~/.minimax/config.yaml` 里该段的 `options.baseURL`，用**域名**判断是哪一家（段名与显示名只作兜底）。你给自定义 provider 起什么名字都不影响。

**套餐型（窗口 + 百分比）**

| provider | 额度窗口 | 端点 |
| --- | --- | --- |
| MiniMax（含 `minimax` 与 `custom_provider`） | 5 小时 / 周 | `token_plan/remains` 与 `openplatform/coding_plan/remains`，两个都试 |
| 智谱 / Z.ai coding plan（`open.bigmodel.cn`、`api.z.ai`） | 5 小时 / 周 / 工具 | `/api/monitor/usage/quota/limit`；国内站用裸 Key，国际站用 Bearer |
| Kimi 编程套餐（`api.kimi.com`） | 5 小时 / 7 天 / 月 | `/coding/v1/usages`，新老两套字段都认 |
| OpenCode Go（`opencode.ai` 的 `/zen/go` 或 `/inference/go`） | 5 小时 / 周 / 月 | `/zen/go/v1/usage` 与 `/inference/go/v1/usage` |
| 小米 MiMo Token Plan | 套餐窗口 | `/v1/platform/token_plan`（形态未实测，认不出就隐藏） |

**余额型（只有金额）**

DeepSeek、SiliconFlow、OpenRouter、StepFun、Novita、Moonshot。状态条显示「余额 ¥/＄金额」，详情页给出币种与查询时间。

未登记的 provider 不会显示额度段，也不会报错 —— 其余功能（上下文、速度、用量、命中率）照常工作。

## 状态与降级

插件遵循「宁可少显示，也不显示错的」：

| 情况 | 表现 |
| --- | --- |
| 会话还没产生任何一轮 | 只显示刷新与详情两个图标，不画数字 |
| 额度请求失败，但之前成功过 | 保留上次百分比并标「额度过期」 |
| Key 失效 / 过期 | 显示红色「Key 失效」，并让设置表单重新可用 |
| 未配置 Key | 额度段整段隐藏（不是显示 0%） |
| 没有相关 provider | 整段隐藏 |
| MCP / 数据库异常 | 保留上次数值标「过期」；从未成功过则显示 `—` |

## 环境要求

- **MiniMax Code 桌面版**
- **Node.js ≥ 22.5**（插件自带的取数服务用 `node:sqlite` 读本地数据库）
- **git**（仅一键安装脚本与手动 clone 需要；也可以直接下载仓库压缩包）
- 只在**本地会话**生效。Mini Chat、Home、Web、**SSH**、Remote Control 会话不会渲染任何插件界面 —— 这是平台限制，不是配置问题。
- 无第三方依赖：不需要 `npm install`，不需要构建步骤。

## 安装

插件包在本仓库的 `plugin/` 目录，安装目标固定为 `~/.minimax/plugins/mcode-usage-viewer`（Windows 为 `%USERPROFILE%\.minimax\plugins\mcode-usage-viewer`）。

### 方式一：一键脚本（推荐）

脚本会取仓库里的 `plugin/` 目录、逐文件复制到插件目录，并检查 Node 版本；已装过则直接覆盖更新。

**macOS / Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/zenhonor/mcode-usage-viewer/main/install.sh | bash
```

**Windows（PowerShell）**

```powershell
irm https://raw.githubusercontent.com/zenhonor/mcode-usage-viewer/main/install.ps1 | iex
```

已经 clone 过仓库的话，在仓库根目录直接跑脚本，用本地文件、不联网：

```bash
./install.sh
```

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

自定义安装位置或分支：

```bash
# macOS / Linux
./install.sh --dest /path/to/plugins/mcode-usage-viewer --branch main
```

```powershell
# Windows
.\install.ps1 -Destination "D:\mcode-plugins\mcode-usage-viewer" -Branch main
```

### 方式二：手动复制

```bash
# macOS / Linux
git clone --depth 1 https://github.com/zenhonor/mcode-usage-viewer.git
mkdir -p ~/.minimax/plugins
cp -R mcode-usage-viewer/plugin ~/.minimax/plugins/mcode-usage-viewer
```

```powershell
# Windows PowerShell
git clone --depth 1 https://github.com/zenhonor/mcode-usage-viewer.git
New-Item -ItemType Directory -Force "$env:USERPROFILE\.minimax\plugins" | Out-Null
Copy-Item -Recurse -Force ".\mcode-usage-viewer\plugin" "$env:USERPROFILE\.minimax\plugins\mcode-usage-viewer"
```

只需复制 `plugin/` 这一层。`.minimax-plugin/types/` 是开发预览时生成的类型缓存，不需要复制（一键脚本会自动跳过它）。

### 方式三：让 agent 帮你装

把下面这段提示词发给 MiniMax Code 或任何能执行命令的 agent：

```text
帮我在这台机器上安装 MiniMax Code 插件 mcode-usage-viewer：

1. 把 https://github.com/zenhonor/mcode-usage-viewer 浅克隆到临时目录（git clone --depth 1），只需要其中的 plugin/ 目录。
2. 把 plugin/ 里的文件复制到 ~/.minimax/plugins/mcode-usage-viewer/，保持目录结构；如果目标已存在，覆盖同名文件。
3. 不要复制 .minimax-plugin/types/（如果存在）；不要修改 ~/.minimax/config.yaml；不要读取或回显任何 API Key。
4. 确认 node --version 不低于 22.5，并列出安装后目录里的文件数。
5. 告诉我结果，并提醒我重开一个本地会话才能看到状态条。
```

### 确认装好了

1. 重开一个**本地会话**（状态条只在这个会话类型里渲染）。
2. 输入框上方出现一行状态条；点 ⓘ 能打开详情页。
3. 插件列表里出现 `mcode-usage-viewer`，`source: local`、`enabled: true`。若没出现，重启桌面应用再看。

### 更新

自动检查在成功后 24 小时内不重复请求；失败后 15 分钟内跳过自动检查（没有会话内重试），下次启动会话时再试。手动点「检查更新」会立即请求，不受这条退避限制。发现新版时，输入框上方的状态条会出现 `新版 x.y.z` 标签，详情页最后一张「版本与更新」卡片给出更新说明、`安装` 与 `回滚` 按钮。安装前会自动备份当前版本，写入失败会恢复原版本。

- 检查和下载都走 `api.github.com` 的 Release 接口（按资产 id 取 `version.json` / `update.json`），`github.com` 本身连不上时也能用。
- 自动检查默认开启，可在详情页关闭；关闭后仍可手动点「检查更新」。
- 安装完成后需要重启 MiniMax Code 才会加载新代码；只重开一个本地会话是否生效取决于宿主缓存。
- 开发预览（`extension preview`）不参与自动更新，避免覆盖工作区。
- **从 0.1.2 升级到 0.2.0 需要重跑一次安装脚本**：0.1.2 还没有更新器，脚本会写入安装标记，之后才能自动更新。
- fork 或本地改过代码的安装建议关闭自动检查：自动检查只会增加「新版」提示，关闭可避免误点安装覆盖本地改动。

GitHub 无法访问时，重跑一次安装脚本即可手动更新。

### 卸载

在插件列表里禁用或删除该插件；或直接删除 `~/.minimax/plugins/mcode-usage-viewer` 目录，然后重启应用。

### 开发预览（改代码时用）

把本仓库的 `plugin/` 目录作为预览源加载即可，修改后无需重新安装：

```text
extension { "action": "preview", "pluginId": "mcode-usage-viewer", "sourcePath": "<仓库>/plugin" }
```

## 配置

**多数情况下不需要配置。** 除 MiniMax 之外，所有 provider 的 Key 都直接从 MiniMax Code 自己的 provider 配置里读取（`~/.minimax/config.yaml` 该段的 `apiKey` 或 `options.apiKey`）：你已经在用哪家，插件就查哪家。

只有 **MiniMax 套餐额度**需要在详情页填一次订阅 Key（`sk-…` 或 `sk-cp-…`）。填错 provider 的 Key 会被前缀校验挡下并提示，不会静默写入。

> 注意：MiniMax 的套餐额度查询需要的是**订阅 Key**，不是按量付费的 API Key。

## 隐私与数据

- 本地数据库**只读**打开（`readOnly`），不加写锁、不做任何写入
- provider 的 Key 只从 `~/.minimax/config.yaml` 读取**当前 provider 的那一把**，并且只发给该 provider 自己的额度端点；主机名是写死的常量；SiliconFlow / Moonshot 这类有国际站的，只在该家的白名单域名之间选，配置里的 `baseURL` 只用来识别，不直接作为请求地址
- MiniMax 订阅 Key 存在 `~/.minimax/v2/plugin-data/mcode-usage-viewer/config.json`（属主可读），界面只显示掩码
- 任何 Key 都不会进入日志、错误信息、toast、界面文本或会话正文
- 自动检查更新成功后 24 小时内不再向 GitHub 发请求；发生失败后 15 分钟内跳过自动检查，下次启动会话时重试；手动点「检查更新」会立即请求。只取公开的版本文件，请求不带 Key、会话内容或用户标识（GitHub 可见请求 IP）。可在详情页关闭。

## 已知限制

- **子代理运行中不实时跳字**：状态条在主会话每轮结束时刷新，子代理正在跑的那几分钟里数字停在上一次合计，等到本轮结束才补上。
- **t/s 是生成速度，不是端到端吞吐**：`decode_duration_ms` 只覆盖首 token 到末 token，不含 prefill 与排队；端到端数字在详情页「会话用量」卡片里。
- **t/s 没有可用时长时保留 `—`**：没有生成时长的调用仍占一格，不隐藏、不补 0，免得同一行的标签数量忽多忽少；命中率不走这个例外。
- **未文档化端点**：OpenCode Go 的 `/zen/go/v1/usage` 是第一方但未公开的路由，曾经改过响应形态。解析器逐窗口容错，认不出来就隐藏，不会显示错数字。若哪天它变了，额度段会自己消失而不是崩掉。
- **智谱新版积分套餐**：某些套餐查询需要额外的组织 / 项目请求头，本版未实现；本账号直连可用。
- **套餐型只显示百分比，余额型只显示金额**：本版套餐型只解析并显示剩余比例；余额型（DeepSeek / SiliconFlow / OpenRouter / StepFun / Novita / Moonshot）只给可用金额，换算不出「用了套餐的百分之多少」。
- **智谱的工具调用窗口**按次数计（如 524/4000），不是 token；它排在 5 小时与周之后，只在详情页出现。
- **更新后需重启**：更新器替换磁盘文件，正在运行的扩展与 MCP 进程仍执行旧代码。
- **GitHub 不可达时静默降级**：详情页会显示检查失败；用量与额度不受影响。
- **开发预览不参与自动更新**：预览直接加载仓库目录，写入会覆盖工作区，因此被 `dev-mode` 拒绝。
- **0.1.2 无法自举**：需要重跑一次安装脚本装到 0.2.0。
- **极端中断**：写入阶段进程被强杀或断电可能留下混合文件；重跑安装脚本可恢复，备份目录也会保留。

## 版本与发布

1. 修改 `plugin/.minimax-plugin/plugin.json` 的 `version`。
2. 在 `CHANGELOG.md` 写同名小节（CI 会校验，缺失则失败）。
3. 提交后打 tag 并推送：`git tag v0.2.0 && git push origin v0.2.0`。
4. GitHub Actions 会跑服务端测试、生成 `version.json` / `update.json`、先建 draft Release、上传附件后再发布。

发布顺序按 SemVer 递增。检查地址取 GitHub 的 latest release；回填发布旧版本会让已在新版本上的用户收不到提示。

## 开发

```text
mcode-usage-viewer/
├── install.sh             # 一键安装（macOS / Linux）
├── install.ps1            # 一键安装（Windows PowerShell）
├── CHANGELOG.md           # 版本说明（每个版本一个小节）
├── scripts/
│   └── build-release.mjs  # 从 plugin/ 生成 version.json 与 update.json
├── .github/
│   └── workflows/
│       └── release.yml    # 打 tag 后测试、构建并发布 Release
└── plugin/                # 插件包（只有这一层需要装到 ~/.minimax/plugins/）
    ├── hooks/             # 界面与接线（只读 state，不发请求）
    │   ├── register.tsx   #   状态条层 + 详情页 + 钩子接线
    │   ├── update.ts      #   更新流程的纯状态转换
    │   ├── update.test.tsx #   更新状态转换单测
    │   ├── hud.ts         #   纯状态转换（可直接单测）
    │   ├── format.ts      #   纯格式化与阈值
    │   ├── state.ts       #   defineState
    │   └── register.test.tsx  # 宿主渲染测试
    ├── server/            # 取数后端（纯 Node，零依赖，stdio MCP）
    │   ├── hud-server.mjs #   MCP 服务：session_stats / provider_quota / get_config / set_config / update_status / check_update / install_update / rollback_update
    │   ├── stats.mjs      #   本地数据库读取、聚合与会话树
    │   ├── providers.mjs  #   provider 识别、额度与余额适配器
    │   ├── app-config.mjs #   config.yaml 子集读取
    │   ├── version.mjs    #   版本比较与发布清单校验
    │   ├── updater.mjs    #   检查更新、备份、写入与回滚
    │   └── config.mjs     #   插件自身配置
    └── hud.mcp.json       # MCP 服务声明
```

**测试**

```bash
# 前端（宿主渲染）
extension { "action": "test", "pluginId": "mcode-usage-viewer" }

# 后端（零依赖，纯 node:test）
cd plugin/server && node --test stats.test.mjs providers.test.mjs app-config.test.mjs config.test.mjs version.test.mjs updater.test.mjs server.test.mjs
# 发布构建（回到仓库根目录）
cd ../.. && node --test scripts/build-release.test.mjs
```

**约定**（改代码前值得知道）

- `ctx` 不能作为值传递 —— 宿主的静态扫描会拒绝整个包，所有 `ctx.*` 调用必须完整写在钩子体内
- 绘图必须是纯读：只能读 `ctx.state` / `ctx.clock.now()`
- 状态条最多两行、三个按钮，只用 `sm` 字号，状态用 tone 表达；正文项与输入框下方的原生栏同款（次要色纯文本 + `·` 分隔），只有告警才染色
- 零第三方依赖，只能用 Node 内置模块

## 致谢

部分套餐与余额的查询方案参考自 [cc-switch](https://github.com/farion1231/cc-switch)，感谢其作者与贡献者。

## 许可证

[MIT](LICENSE) © zenhonor

---

<sub>Built for MiniMax Code. Not affiliated with MiniMax, OpenCode, or Z.ai.</sub>
