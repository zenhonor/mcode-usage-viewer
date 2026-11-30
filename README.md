# mcode-usage-viewer

> 给 [MiniMax Code](https://www.minimax.io) 桌面版加一条会话状态条：上下文占用、生成速度、本会话 token 用量与缓存命中率，以及**当前 provider 的套餐剩余额度**。

MiniMax Code 自带的控件只显示上下文占用和缓存命中率，不显示生成速度、累计用量，也不显示你订阅的套餐还剩多少。这个插件补上这些，并且会**按当前会话实际使用的 provider** 去查它自己的额度 —— 你切到哪家，它就查哪家，切换模型后最多 30 秒自动跟上。

---

## 功能

**输入框上方一行**（与内置控件并存，不替换它）：

```
[上下文 51%]  [TPS 115.2 t/s]  [输入 3.6M · 输出 24.1k]  [缓存 97%]  [5h 91%]  [周 80%]  ⟳  ⓘ
```

- **上下文占用** —— 最近一次请求的提示词占用量 ÷ 窗口大小；≥70% 提醒、≥90% 危险
- **生成速度** —— `TPS` = `Σ输出 ÷ Σ生成时长`（`decode_duration_ms`，不含 prefill 与排队）
- **累计用量** —— 本会话输入总量（缓存 + 非缓存）与输出总量，**含派出的子代理**
- **缓存命中率** —— 本会话 `cacheRead / (cacheRead + 非缓存输入)`
- **套餐额度** —— 当前 provider 的前两个额度窗口，剩余百分比；剩余 < 10% 升为警示态；余额型 provider 显示金额
- **右侧两个图标** —— ⟳ 立刻重取用量与额度（不必等下一拍）；ⓘ 打开详情页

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

**明确不做**：Claude / Codex / Gemini 的订阅额度（只能 OAuth 登录态）、智谱团队版（要组织与项目头）、api.zhipuai.cn（智谱另一个套餐域，端点与鉴权未验证，不做）、火山方舟（AK/SK 签名）、ZenMux（要用户自填 base_url，与「主机名写死」冲突）。未登记的 provider 不会显示额度段，也不会报错。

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
- 只在**本地会话**生效。Mini Chat、Home、Web、**SSH**、Remote Control 会话不会渲染任何插件界面 —— 这是平台限制，不是配置问题。

## 安装

插件包在本仓库的 `plugin/` 目录。

### 方式一：复制安装（长期使用）

```bash
# macOS / Linux
mkdir -p ~/.minimax/plugins
cp -r plugin ~/.minimax/plugins/mcode-usage-viewer
rm -rf ~/.minimax/plugins/mcode-usage-viewer/.minimax-plugin/types
```

```powershell
# Windows PowerShell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.minimax\plugins" | Out-Null
Copy-Item -Recurse -Force "plugin" "$env:USERPROFILE\.minimax\plugins\mcode-usage-viewer"
Remove-Item -Recurse -Force "$env:USERPROFILE\.minimax\plugins\mcode-usage-viewer\.minimax-plugin\types"
```

装好后重开一个会话即可看到状态条。

### 方式二：开发预览（改代码时用）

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

## 已知限制

- **子代理运行中不实时跳字**：状态条在主会话每轮结束时刷新，子代理正在跑的那几分钟里数字停在上一次合计，等到本轮结束才补上。
- **t/s 是生成速度，不是端到端吞吐**：`decode_duration_ms` 只覆盖首 token 到末 token，不含 prefill 与排队；端到端数字在详情页「会话用量」卡片里。
- **t/s 没有可用时长时保留 `—`**：没有生成时长的调用仍占一格，不隐藏、不补 0，免得同一行的标签数量忽多忽少；命中率不走这个例外。
- **未文档化端点**：OpenCode Go 的 `/zen/go/v1/usage` 是第一方但未公开的路由，曾经改过响应形态。解析器逐窗口容错，认不出来就隐藏，不会显示错数字。若哪天它变了，额度段会自己消失而不是崩掉。
- **智谱新版积分套餐**：某些套餐查询需要额外的组织 / 项目请求头，本版未实现；本账号直连可用。
- **套餐型只显示百分比，余额型只显示金额**：本版套餐型只解析并显示剩余比例；余额型（DeepSeek / SiliconFlow / OpenRouter / StepFun / Novita / Moonshot）只给可用金额，换算不出「用了套餐的百分之多少」。
- **智谱的工具调用窗口**按次数计（如 524/4000），不是 token；它排在 5 小时与周之后，只在详情页出现。

## 开发

```
plugin/
├── hooks/                 # 界面与接线（只读 state，不发请求）
│   ├── register.tsx       #   状态条层 + 详情页 + 钩子接线
│   ├── hud.ts             #   纯状态转换（可直接单测）
│   ├── format.ts          #   纯格式化与阈值
│   ├── state.ts           #   defineState
│   └── register.test.tsx  #   宿主渲染测试
├── server/                # 取数后端（纯 Node，零依赖，stdio MCP）
│   ├── hud-server.mjs     #   MCP 服务：session_stats / provider_quota / get_config / set_config
│   ├── stats.mjs          #   本地数据库读取与聚合
│   ├── providers.mjs      #   provider 注册表与三个适配器
│   ├── app-config.mjs     #   config.yaml 子集读取
│   └── config.mjs         #   插件自身配置
└── hud.mcp.json           # MCP 服务声明
```

**测试**

```bash
# 前端（宿主渲染）
extension { "action": "test", "pluginId": "mcode-usage-viewer" }

# 后端（零依赖，纯 node:test）
cd plugin/server && node --test stats.test.mjs providers.test.mjs app-config.test.mjs config.test.mjs server.test.mjs
```

**约定**（改代码前值得知道）

- `ctx` 不能作为值传递 —— 宿主的静态扫描会拒绝整个包，所有 `ctx.*` 调用必须完整写在钩子体内
- 绘图必须是纯读：只能读 `ctx.state` / `ctx.clock.now()`
- 状态条最多两行、三个按钮，只用 `sm` 字号，状态只能用 `Tag` 的 tone 表达
- 零第三方依赖，只能用 Node 内置模块

## 设计文档

- 设计说明与约束：[`docs/superpowers/specs/2026-11-29-session-hud-design.md`](docs/superpowers/specs/2026-11-29-session-hud-design.md)
- 实现计划：[`docs/superpowers/plans/2026-11-29-session-hud.md`](docs/superpowers/plans/2026-11-29-session-hud.md)

## 许可证

[MIT](LICENSE) © honamchen

---

<sub>Built for MiniMax Code. Not affiliated with MiniMax, OpenCode, or Z.ai.</sub>
