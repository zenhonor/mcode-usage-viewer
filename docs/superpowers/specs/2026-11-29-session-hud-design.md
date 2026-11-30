# mcode-usage-viewer（会话状态条）设计

日期：2026-11-29（v3 增量：2026-11-30）
状态：待评审

## 1. 背景

MiniMax Code 在输入框上方有一行内置控件，显示缓存命中率与上下文占用。它不可配置，也没有扩展点。用户想要的是它没有的数据：**本会话的逐轮用量（缓存 / 非缓存输入、输出、综合 TPS）** 与 **MiniMax 套餐的 5 小时 / 周额度**。

平台的扩展只能绘制两个位置：`above-prompt`（输入框上方的一层状态条）与 `pane`（会话侧栏的一个页签）。无法修改或隐藏内置控件。

v1 只覆盖**本地桌面会话**。原因见第 3 节。

## 2. 目标与非目标

**目标**

1. 本地会话输入框上方多出一行：缓存命中率、综合 t/s、本会话累计输入 / 输出、套餐 5h / 周剩余。
2. 点这一行右侧的「详情」打开一个侧栏页签：逐轮明细、额度重置倒计时、订阅 Key 设置。
3. 数字与已安装的 `mcode-usage-monitor` 看板口径一致，允许四舍五入差。

**非目标**

- SSH / Web / Mini Chat / Remote Control 会话：平台不渲染任何扩展 UI，v1 不覆盖。
- 上下文占用百分比与六段构成：内置控件已有，不重复。
- 套餐挡位名称（Go / Explore / Build）：`token_plan/remains` 不返回，不做推断。
- 修改、隐藏、替换内置控件。
- 跨会话或历史维度的统计：那是看板的职责。

## 3. 平台约束（事实，非选择）

| 约束 | 影响 |
| --- | --- |
| 只有 `above-prompt` 与 `pane` 两个 site | 没有别的落点，也不能改内置 UI |
| `above-prompt` 在 Mini Chat / Home / Web / SSH / Remote Control 会话**从不渲染**；`pane` 只在本地桌面会话出现 | 决定了 v1 的范围 |
| 插件运行时没有 DOM、Node API、网络、`setTimeout` | 一切外部数据必须经 `ctx.mcp.call` 走自带 MCP server |
| 绘图必须是纯读取，只能读 `ctx.state` / `ctx.store` 与 `ctx.clock.now()` | 取数发生在 hook 里，绘图只读结果（`now()` 只用于渲染倒计时） |
| 状态条每个插件最多两行、三个按钮、只用 `sm` 文本、不允许实心彩色按钮 | 决定了「一行四个数字 + 一个按钮」的形状 |
| 状态一律用 `Tag` 表达，不给 `Text` 上色 | 达标 / 告警都用 Tag tone |

## 4. 架构

一个插件包，三部分：

```
hooks/register.tsx        状态条层 + 详情页
hooks/state.ts            状态声明（数值快照、加载态、错误）
hud.mcp.json              MCP server 声明（放包根；args 指向 server/hud-server.mjs）
server/hud-server.mjs     取数后端（纯 Node，零依赖）
```

数据流：

```
turn.complete ──► refreshStats() ──► ctx.mcp.call('hud','session_stats',{sessionId})
                                            │
                                   hud-server.mjs
                                            │  sqlite 只读快照（backup → 内存/临时库）
                                            ▼
                        runtime-state.sqlite  (local_runtime_message_rows.data_json)

ctx.clock.every(5min) ──► refreshQuota() ──► ctx.mcp.call('hud','plan_quota')
                                            │
                                            ▼
                        GET https://api.minimaxi.com/v1/token_plan/remains
                            Authorization: Bearer <sk-cp-...>

写 ctx.state ──► 触发重绘 ──► 绘图只读 state
```

职责边界：`hud-server.mjs` 是唯一碰文件与网络的地方；`register.tsx` 不理解 SQL，只消费结构化数字；`state.ts` 只描述形状。

**为什么不复用看板的进程**：`mcode-usage-monitor` 是另一个插件的私有 Python 实现，依赖它等于依赖「那个插件已安装 + 机器有 Python 3」，卸载即失效；它每次调用起新进程（几十到几百毫秒），跟不上逐轮刷新；它的 HTTP 服务只在页面打开时存活，端口由 Host 动态分配。因此**复用口径与 SQL 思路，不复用运行时**。

## 5. 数据契约

### 5.1 MCP 工具：`session_stats`

入参：`{ sessionId: string }`

出参（成功）：

```json
{
  "ok": true,
  "sessionId": "mvs_...",
  "model": "deepseek-v4.1-flash",
  "turns": 12,
  "input": 24428,
  "cacheRead": 88192,
  "output": 1204,
  "hitRate": 78.3,
  "tps": 12.4,
  "durationMs": 97000,
  "lastTurn": { "input": 24428, "cacheRead": 3456, "output": 58, "tps": 6.9, "atMs": 1795957238729 },
  "recent": [
    { "atMs": 1795957238729, "input": 24428, "cacheRead": 3456, "output": 58, "tps": 6.9 }
  ]
}
```

`recent` 最多 5 条，按时间倒序，供详情页「最近 5 轮」使用。`tps` 在 `Σ request_duration_ms` 为 0 或缺字段时为 `null`（不是 0）。

出参（失败）：`{ "ok": false, "reason": "db-missing" | "db-busy" | "parse" | "unsupported-runtime" }`

计算口径（与看板一致）：

| 量 | 公式 |
| --- | --- |
| 非缓存输入 | `Σ json_extract(data_json,'$.usage.input_tokens')` |
| 缓存读 | `Σ json_extract(data_json,'$.usage.cache_read')`（缺字段按 0） |
| 输出 | `Σ json_extract(data_json,'$.usage.output_tokens')` |
| 缓存命中率 | `cacheRead / (cacheRead + input) × 100`；当 `input > 0` 时封顶 99.99（防止四舍五入成 100%） |
| 综合 t/s | `Σ output / (Σ request_duration_ms / 1000)`；**包含 prefill**，与看板同一口径 |
| 去重 | 按 `msg_id` 去重（会话重建会把历史复制进新会话） |

数据源：`<dataDir>/v2/sqlite/runtime-state.sqlite` 的 `local_runtime_message_rows`，只取 `json_extract(data_json,'$.usage') IS NOT NULL` 的行，按 `session_id` 过滤。`dataDir` = `MINIMAX_DATA_DIR` 或 `~/.minimax`。

读取方式：优先用只读连接（`new DatabaseSync(path, { readOnly: true })`，已在本机对运行中的 WAL 库实测通过，不阻塞写入）；打开或查询失败再回退到「复制 `.sqlite` + `-wal` + `-shm` 到临时目录后打开」。**绝不直接写库、绝不在主库上加写锁**。

### 5.2 MCP 工具：`plan_quota`

入参：`{}`

出参：

```json
{
  "ok": true,
  "fiveHour": { "remainingPercent": 62, "resetAtMs": 1795960000000 },
  "weekly": { "remainingPercent": 83, "resetAtMs": 1796400000000 },
  "fetchedAtMs": 1795959000000,
  "endpoint": "cn"
}
```

失败：`{ "ok": false, "reason": "no-key" | "unauthorized" | "network" | "parse" }`

实现：`GET {cn: https://api.minimaxi.com, global: https://api.minimax.io}/v1/token_plan/remains`，Header `Authorization: Bearer <key>`。优先读 `model_remains[0]` 的 `current_interval_remaining_percent` / `current_weekly_remaining_percent` / `*_end_time`；字段缺失时回退 `data.*`，再回退按 `used/total` 自算。

**未验证**：以上字段名来自公开文档与第三方客户端，尚未用真实订阅 Key 打通；实现必须先按真实响应打印一次原始 JSON 再定稿解析。

### 5.3 MCP 工具：`get_config` / `set_config`

- `set_config({ subscriptionKey?, region? })` → `{ ok: true, hasKey: true, region: "cn" }`
- `get_config({})` → `{ ok: true, hasKey: true, region: "cn", keyHint: "sk-cp-…4f2a" }`

**Key 永不回显、永不进日志**，只回 `hasKey` 与末四位。

配置文件：`<dataDir>/v2/plugin-data/mcode-usage-viewer/config.json`，属主可读。放在插件数据目录而非插件安装目录，因为安装目录在升级/预览切换时会被替换。

## 6. UI 规格

### 6.1 状态条

单个 `Box({ direction: 'row', wrap: true, gap: '2', align: 'center' })`：

```
[缓存 78%]  [12.4 t/s]  [入 1.24M · 出 45.2k]  [5h 62% · 周 83%]     ⟨详情⟩
```

- 前四个是 `Tag`（无 tone，中性标签）；「详情」是 `Button({ variant: 'plain', icon: 'chart' })`。
- 「入」= 总量 = 非缓存输入 + 缓存读，与「出」同一量级比较；两者的拆分只在详情页出现。
- 数字格式：token 用 `1.24M` / `45.2k` / `980`；t/s 一位小数；百分比整数。
- 阈值：命中率 < 30% → `Tag(tone:'warning')`；任一额度 < 10% → 该项 `Tag(tone:'warning')`。其余保持中性。
- 未配置订阅 Key 时，**额度这一段整块不渲染**（不是显示 `—` 或 `0%`），因为当前默认模型是 custom provider，显示额度反而误导。

状态由 `ctx.state` 的一个 `status` 字段驱动，分支互斥：

| `status` | 含义 | 绘制 |
| --- | --- | --- |
| `idle` | 从未取过数（刚激活） | 不画任何数字，**只保留「详情」按钮**，否则新会话里没有入口去配置 Key |
| `ok` | 有有效数据 | 如上 |
| `stale` | 曾经成功，本次失败 | 保留上次数值，末尾追加 `Tag('过期')` |
| `failed` | 尝试过但从未成功 | 只画一个 `Tag('—')` + 详情按钮 |

边界：新会话首轮之前 `turns === 0`，一律按 `idle` 处理，避免画出一排 `0` 噪声。

`await next()` 必须是最后一个子节点，保证其他插件继续绘制。

### 6.2 详情页（`pane`，id `mcode-usage-viewer`）

只在点「详情」时打开，不做常驻。骨架按官方规范：标题 → 一行描述 → 分组卡片。

1. **会话用量**：模型 / provider、轮次数、输入总量（其中缓存 X + 非缓存 Y）、输出、命中率、综合 t/s、累计整轮耗时。
2. **套餐额度**：5 小时与周各一行「剩余百分比 + 重置倒计时」；底部一行「最近查询 HH:MM」与一个刷新按钮。未配置 Key 时改为一句说明 + 一个 `Input`（label「订阅 Key」）+ 保存按钮。
3. **最近 5 轮**：时间 / 输入 / 缓存 / 输出 / t/s，逐行。

加载态用 `Spinner`，空态与错误态按官方规范给一句话 + 一个可执行的按钮。

## 7. 刷新策略

| 触发 | 动作 | 说明 |
| --- | --- | --- |
| `turn.complete` | `session_stats` | 每轮一次；server 内部 500ms 节流合并抖动 |
| `ctx.clock.every(5min)` | `plan_quota` | 额度变化慢，避免白耗请求配额 |
| 详情页「刷新」 | 两者立即执行 | 用户显式动作，忽略节流 |
| 保存 Key 后 | `plan_quota` 立即一次 | 给即时反馈 |

失败退避：额度查询失败后 5 → 10 → 20 分钟，上限 30 分钟；成功后回到 5 分钟。会话统计失败不退避（下一轮自然重试）。

## 8. 错误与降级

| 场景 | 行为 |
| --- | --- |
| 数据库不存在 | 状态条只显示 `—`；详情页说明「本机还没有运行时数据」 |
| 数据库被占 / backup 失败 | 回退复制快照；仍失败则标记过期，下一轮重试 |
| `node:sqlite` 不可用（Node < 22.5） | `session_stats` 返回 `{ok:false,reason:'unsupported-runtime'}`；状态条显示 `—`，详情页给一句明确原因 |
| 未配置订阅 Key | 隐藏额度段，其余正常 |
| Key 无效 (401) | 额度段显示 `Tag('Key 失效', danger)`，详情页给重试入口 |
| 网络失败 | 保留上次额度，过期标记；按退避重试 |
| MCP 调用抛错 | 捕获，不冒泡到绘图；保留上次状态 |

任何情况下状态条都不能崩、不能闪烁、不能把消息框顶下去。

## 9. 安全与隐私

- 订阅 Key 只写入 `<dataDir>/v2/plugin-data/mcode-usage-viewer/config.json`，不回显、不进日志、不进会话正文。
- **例外（本版明确定义的唯一一处）**：详情页输入框需要一个能跨重绘存活的草稿值，因此用户正在键入的原文会短暂存在于 `ctx.state.keyInput`。该值的约束是：只由 `onInput` 写入；保存成功后立即清空；`session.start` 时无条件清空；绝不写入 `ctx.store`（那一层才可能落盘）；**除输入框自身的 `value` 之外**，绝不被渲染为任何文本或标签（界面其余部分只显示服务端返回的掩码）；绝不进入 toast 或错误文案。除以上各条之外，Key 不得出现在 `ctx.state` 的任何其他键里。
- 只向 `api.minimaxi.com` / `api.minimax.io` 发送 `Authorization` 头。
- 数据库一律只读快照，不写、不加写锁。
- MCP server 只暴露上面四个工具，不接受任意 SQL 或任意 URL。

## 10. 测试

- `hooks/register.test.tsx`（`mount({ site:'above-prompt' })`）：
  - 无数据时不渲染可见元素；
  - 有数据时出现四个 Tag 与详情按钮；
  - 无 Key 时不出现额度 Tag；
  - 命中率 < 30% 与额度 < 10% 时切到 warning tone；
  - 失败后保留旧值并出现「过期」。
- `server/hud-server.test.mjs`（`node --test`）：
  - 用构造的 fixture 库验证求和、命中率封顶、按 msg_id 去重、缺 `cache_read` 按 0、缺 `request_duration_ms` 时 tps 为 null；
  - key 缺失 / 401 / 网络错误 / 字段缺失各返回对应 reason。

## 11. 验收标准

1. `preview` 后本地会话的输入框上方出现这一行，且内置那行照常显示（两者并存）。
2. 同一会话下，`session_stats` 的输入 / 缓存 / 输出 / 命中率 / t/s 与看板 `api.py --range all --sessions <id>` 的对应值一致（t/s 允许 0.1 的舍入差）。
3. 未配置 Key 时不出现额度段，且不产生任何错误提示。
4. 详情页能保存 Key，保存后额度立刻出现；重开会话后 Key 仍在。
5. 拔掉数据库、断网、Key 填错三种情况下，状态条都不崩且给出可理解的降级。
6. 状态条高度不超过一行（窄窗时允许换行到第二行，但不出现滚动）。

## 12. 未验证项（实现顺序上先解决）

1. **`token_plan/remains` 的真实响应**：字段名、`model_remains` 结构、百分比是否已含 `weekly_boost_permille`。做法：先用一次性脚本打真实 Key，打印原始 JSON，再定解析。
2. **`node:sqlite` 在本机之外的可移植性**：本机 Node v24.14 可用（已实测），但插件在某些环境可能用更旧的 Node。降级路径必须先定。
3. **插件 id 与显示名**：v1 暂定 `session-hud`；v3 起 id 改为 `mcode-usage-viewer`（与项目同名），显示名仍是「会话状态」。

---

# 附：v2 增量 —— 多 provider 额度（2026-11-30）

v1 只认 MiniMax 套餐。本文档追加 v2 的目标：**按当前会话的 provider 自动查它自己的套餐额度，零配置**。

## v2-1 背景与实测依据

三个 provider 的额度端点都用本机 config.yaml 里的真实 key **实测通过**（2026-11-30 01:45），响应形状如下，实现必须按此解析。

**opencode-go**：`GET https://opencode.ai/zen/go/v1/usage`，`Authorization: Bearer <oc_sk_…>`

```json
{"usage":{
  "rolling":{"status":"ok","percent":9,"resetsAt":"2026-11-29T17:56:51.000Z"},
  "weekly":{"status":"ok","percent":20,"resetsAt":"2026-11-30T00:00:00.000Z"},
  "monthly":{"status":"ok","percent":10,"resetsAt":"2026-12-26T14:20:32.000Z"}}}
```

`percent` 是**已用**百分比；三个窗口对应官方口径的 5 小时 / 周 / 月。该路由**未文档化**，2026-08-11 改过一次形态，必须逐窗口容错：解析不出的窗口跳过，不整体失败；`percent === 0` 时 `resetsAt` 是占位值，丢弃倒计时。

**zai（Z.ai 国际站）**：`GET https://api.z.ai/api/monitor/usage/quota/limit`，`Authorization: Bearer <key>`

```json
{"code":200,"msg":"Operation successful","data":{
  "limits":[
    {"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":9,"nextResetTime":1795983855911},
    {"type":"TOKENS_LIMIT","unit":6,"number":1,"percentage":93,"nextResetTime":1796178699984},
    {"type":"TIME_LIMIT","unit":5,"number":1,"usage":4000,"currentValue":524,"remaining":3476,"percentage":13,"nextResetTime":1797174108984}],
  "level":"max"}}
```

`unit:3` = 5 小时窗，`unit:6` = 周窗，`unit:5` = 月度工具调用额度；`percentage` 是**已用**；`level` 即档位名（实测 `max`）。本账号用裸 Bearer 即可，无需 `type`/组织/项目头；但某些新版套餐需要，解析层要对缺字段容错。

**minimax**：沿用 v1 的 `/v1/token_plan/remains`。注意 `provider.minimax.apiKey` 在本机是占位符（`sk-xxx`，6 字符），**因此 minimax 仍用详情页存储的 Key**，不能改成读 config。

## v2-2 provider 识别

`ctx.session.model` 是 `provider/model`。按**第一个 `/`** 切分得到 provider 标识（实测 `custom_provider:opencode-go/deepseek-v4.1-flash` → `custom_provider:opencode-go`）。查 config.yaml 时去掉 `custom_provider:` 前缀，得到段名 `opencode-go`。

注册表（未注册的 provider：额度段整段隐藏，不显示 `—`）：

| provider 标识 | config 段 | 端点 | 窗口 |
| --- | --- | --- | --- |
| `minimax` | `provider.minimax` | v1 端点 | 5h / 周 |
| `custom_provider:opencode-go` | `custom_provider.opencode-go` | `/zen/go/v1/usage` | 5h / 周 / 月 |
| `custom_provider:zai` | `custom_provider.zai` | `/api/monitor/usage/quota/limit` | 5h / 周 / 工具 |

## v2-3 Key 来源

按 provider 依次尝试，取第一个“看起来是真的”值：

1. 插件自己的 `config.json.subscriptionKey`（仅 minimax 使用，v1 遗留）；
2. `<dataDir>/config.yaml` 里该 provider 的 `apiKey` / `options.apiKey`。

“看起来是真的”判定：长度 ≥ 20 且不含 `xxx`。占位符直接跳过，视为未配置。

Key 只发往该 provider 自己的域名，绝不跨 provider 复用，绝不写入日志或 `ctx.state`。

## v2-4 归一化输出契约

`provider_quota({ model })` 取代 `plan_quota({})`：

```json
{"ok":true,"provider":"custom_provider:opencode-go","label":"OpenCode Go","plan":null,
 "windows":[{"id":"5h","label":"5 小时","usedPercent":9,"remainingPercent":91,"resetAtMs":1795983811000}],
 "fetchedAtMs":1795974300000}
```

- 一律把各家的“已用”换算成 `remainingPercent` 再往上给，UI 只谈“剩余”，避免箭头翻转。
- `resetAtMs` 统一为 epoch 毫秒（`resetsAt` 的 ISO 字符串要转）。
- `plan` 只有 zai 的 `level` 会填；其它为 `null`。
- 失败：`{ ok:false, reason: 'no-provider'|'no-key'|'unauthorized'|'network'|'parse' }`。

## v2-5 UI

- 状态条：显示该 provider 的**前两个窗口**，形如 `[5h 91%] [周 80%]`；第三窗口（月/工具）只在详情页。保留 v1 的阈值规则（剩余 < 10% → warning）。
- 详情页：provider 名 + 档位（有则显示）+ 每个窗口一行「剩余 X%，Y 后重置」+ 最近查询时间。未注册 provider 时整组隐藏。
- 原「订阅 Key」表单降级为兜底：仅当 minimax 未配置时才出现；其它 provider 不显示表单。

## v2-6 未验证项

1. opencode-go 的 `/zen/go/v1/usage` 未文档化，随时可能变形态；适配器必须容错，且失败时隐藏而非显示错误数字。
2. zai 新版积分套餐（2026-07 改版）可能需要 `?type=` 与组织/项目头；本账号不需要，其它账号可能会。
3. 月度窗口的单位是美元额度而非请求数，UI 只能说“剩余百分比”，不能承诺具体金额。

---

# 附：v3 增量 —— 口径修正、上下文占用、子代理、provider 扩展（2026-11-30）

v3 的主题是**把数字改对，再把面铺开**。四个决策已由用户在本轮确认：

| 决策 | 选择 |
| --- | --- |
| 状态条 t/s 主指标 | 纯生成速度（`Σoutput ÷ Σdecode`），端到端吞吐只在详情页 |
| provider 适配范围 | 套餐类（窗口 + 百分比）与余额类（金额）都做 |
| 子代理用量 | 合计进状态条，详情页拆「主会话 / 子代理 / 合计」 |
| 状态条布局 | 单行，顺序：上下文 → 生成速度 → 入出 → 缓存 → 额度窗口 → 详情（2026-11-30 由两行改回单行） |

这两处旧结论由 v3 显式推翻，后文以此为准：

- v1 §2 目标 3「数字与 `mcode-usage-monitor` 看板口径一致」**作废**：看板用的 `Σoutput ÷ Σrequest_duration_ms` 被实测证明是把 prefill 算进速度的端到端口径（见 v3-1），状态条改用 decode 口径；看板装不装都不影响本插件，插件对它没有运行时依赖。
- v1 §2 非目标「上下文占用百分比与六段构成：内置控件已有，不重复」**作废**：v3 在状态条给一个百分比 Tag、在详情页给六段构成，理由是要和 token 用量放在同一处读，且内置控件的占用不参与扩展可用的状态。

## v3-1 实测依据（2026-11-30，本机会话 48 次调用）

`local_runtime_message_rows.data_json.usage` 的真实字段（每条 assistant 消息一份快照）：

```json
{"total_tokens":55491,"context_window":1000000,
 "input_tokens":2417,"output_tokens":210,"cache_read":52864,
 "decode_duration_ms":993,"request_duration_ms":3108}
```

同一条消息还带 `context_usage`：

```json
{"context_window_tokens":1000000,"used_tokens":116129,
 "total_count_source":"PROVIDER_USAGE_ANCHORED",
 "components":[{"kind":"SYSTEM_PROMPT","tokens":4201},{"kind":"MEMORY","tokens":0},
               {"kind":"TOOLS","tokens":14130},{"kind":"SKILLS","tokens":4092},
               {"kind":"MESSAGES","tokens":2799},{"kind":"OTHER","tokens":0}]}
```

`components` 各项之和在本机等于 `used_tokens`；`used_tokens` 是**本次请求的提示词占用**，不含本次输出。

t/s 两种口径的实测差（同一会话）：

| 口径 | 公式 | 本会话 |
| --- | --- | --- |
| 现行（v2） | `Σoutput ÷ Σrequest_duration_ms` | 92.3 t/s（Σrequest 261.3 s） |
| 生成速度 | `Σoutput ÷ Σdecode_duration_ms` | 149.6 t/s（Σdecode 161.3 s） |
| 单次调用中位数 | output ÷ 单次时长 | 81.7 vs 174.5（差 2.1 倍） |

`decode_duration_ms` 在运行时源码里的定义是「首 token → 末 token」，`request_duration_ms` 是整个请求（含排队、prefill、网络）。因此 v2 的数字随上下文变长持续走低，含义是「端到端吞吐」，不是模型速度。

子代理实测：派一个 `explore` 子代理后，数据库里出现独立会话 `session_kind='task'`、`parent_session_id=<父会话>`、`purpose='local-background-task:bg_…'`；它的 9 次调用与 4131 输出全部记在**自己的 `session_id`** 下，`agent_name='explore'`。v2 的 `session_stats` 只按单个 `session_id` 过滤，所以父会话的 token 与 t/s **不含子代理**。

provider 识别实测失效：本机 `custom_provider` 的段名是 `opencode-go` 与 `zhipu-ai-coding-plan`（后者 `baseURL=https://open.bigmodel.cn/api/coding/paas/v4`，`api=anthropic-messages`）。v2 注册表只登记了 `custom_provider:zai`，因此**智谱的额度从来没有被查到过**。

## v3-2 `session_stats` v3

入参：`{ sessionId: string }`

出参（成功）：

```json
{"ok":true,"sessionId":"mvs_…","model":"custom_provider:opencode-go/deepseek-v4.1-flash",
 "turns":1,"calls":48,
 "input":117556,"cacheRead":3459968,"output":24135,"hitRate":96.7,
 "tpsGen":149.6,"tpsE2E":92.3,"decodeMs":161290,"requestMs":261346,
 "context":{"used":116129,"window":1000000,"percent":11.6,
            "totalSource":"PROVIDER_USAGE_ANCHORED",
            "components":[{"kind":"SYSTEM_PROMPT","tokens":4201}]},
 "groups":{"main":{"calls":39,"input":…,"cacheRead":…,"output":…,"hitRate":…,"tpsGen":…,"tpsE2E":…,"decodeMs":…},
           "sub": {"calls":9,"input":…,"cacheRead":…,"output":…,"hitRate":…,"tpsGen":…,"tpsE2E":…,"decodeMs":…}},
 "recent":[{"atMs":1796009981628,"group":"main","input":459,"cacheRead":55168,"output":420,"tps":196.1}]}
```

口径：

> 上面两段 JSON 里的 `…` 表示省略同类字段，不是待定值。

| 量 | 公式 / 来源 |
| --- | --- |
| `calls` | 按 `msg_id` 去重后的 assistant 消息数（v2 的 `turns` 其实是它） |
| `turns` | `COUNT(DISTINCT COALESCE(turn_id, msg_id))`，真用户轮 |
| `input` / `cacheRead` / `output` | 同 v2，但范围是**会话树**（见下） |
| `hitRate` | `cacheRead ÷ (cacheRead + input) × 100`，`input > 0` 时封顶 99.99 |
| `tpsGen` | `Σoutput ÷ (Σdecode_duration_ms / 1000)`，一位小数；分母 0 或缺失时 `null` |
| `tpsE2E` | `Σoutput ÷ (Σrequest_duration_ms / 1000)`，同上 |
| `context` | **只取根会话**最近一条带 `context_usage` 的行；`percent = used ÷ window × 100`（一位小数）；缺字段则 `context: null` |
| `recent` | 会话树内最近 5 次调用，倒序，带 `group`；`recent[].tps` 是该次调用的 **decode 口径**（`output ÷ decode_duration_ms`），与 `tpsGen` 同源 |

会话树：以入参 `sessionId` 为根，`WITH RECURSIVE` 沿 `local_runtime_sessions.parent_session_id` 向下展开，**只收 `session_kind = 'task'` 的子节点**（用户手工 fork 的分支不是子代理），深度上限 8 防环。取数 SQL 改成 `WHERE session_id IN (SELECT id FROM tree)`。`groups.main` 只含根会话，`groups.sub` 是其余；顶层数字是两者之和。

**不包含**：`local_runtime_session_sidechats`（侧聊）与其它工作区里的会话。`local_runtime_token_usage` 只作交叉校验，不再作为主数据源（它没有时长字段）。

## v3-3 provider 层

### 识别

按顺序，先命中先用：

1. `model` 的第一段（`custom_provider:<段名>` 或 `<provider>`）。
2. `config.yaml` 里该段的 `options.baseURL` → 取 host（+ path 关键字）。
3. 段名、`name` 归一化成小写连字符串后做别名匹配。
4. 都不中 → `no-provider`（整段隐藏，不报错）。

`app-config.mjs` 的 `readProviderEntry` 返回值从 `{ apiKey, baseURL }` 扩到 `{ apiKey, baseURL, name, api }`，仍是那个不开源的 YAML 子集解析器。

### 套餐类适配器（窗口 + 百分比）

| kind | 识别 | 端点 | 鉴权 | 窗口 |
| --- | --- | --- | --- | --- |
| `minimax` | host `api.minimaxi.com` / `api.minimax.io`，或段名 `minimax` | `/v1/api/openplatform/coding_plan/remains`，失败回退 `/v1/token_plan/remains` | Bearer | 5h + 周 |
| `zhipu` | host `open.bigmodel.cn` / `api.z.ai`，或别名 `zai`/`zhipu`/`glm` | `/api/monitor/usage/quota/limit` | `open.bigmodel.cn` 用**裸 Key**（不加 Bearer），`api.z.ai` 用 Bearer；401 时换另一种再试一次 | 5h（`unit=3`）+ 周（`unit=6`）+ 工具/月（`TIME_LIMIT`） |
| `kimi` | host `api.kimi.com`，或别名 `kimi`/`kimi-coding` | `/coding/v1/usages` | Bearer | 5h + 7d + 月；新套餐 `usages.limit_5h/limit_7d/limit_month_*` 与老 `limits[]/usage` 两套解析 |
| `opencode-go` | host `opencode.ai`（path 含 `/zen/go` 或 `/inference/go`），或别名 `opencode`/`opencode-go` | `/zen/go/v1/usage`，失败回退 `/inference/go/v1/usage` | Bearer | 5h/周/月（沿用 v2 实测形状） |
| `mimo` | host `*.xiaomimimo.com`，或别名 `mimo`/`xiaomi` | `/v1/platform/token_plan` | Bearer（`tp-` Key） | 套餐窗口 |

端点回退规则：按表内顺序试，**第一个 2xx 且解析出窗口的端点被记住**（进程内），下次直接用它；只要出现过 401/403 且没有任何端点成功，就判 `unauthorized`，其余全失败按「拿到过 2xx 内容 → `parse`，否则 `network`」。回退只发生在同一个 provider 自己的域名内。

### 余额类适配器（金额，无窗口）

| kind | 端点 | 取值 |
| --- | --- | --- |
| `deepseek` | `https://api.deepseek.com/user/balance` | `balance_infos[]`：优先 `currency==='CNY'`，否则第一条的 `total_balance` |
| `siliconflow` | `https://api.siliconflow.cn/v1/user/info`（国际 `api.siliconflow.com`） | `data.totalBalance` |
| `openrouter` | `https://openrouter.ai/api/v1/credits` | `data.total_credits - data.total_usage`，币种 USD；`total_credits` 为 0/缺失 → `parse`，不显示负数 |
| `stepfun` | `https://api.stepfun.com/v1/accounts` | `balance` |
| `novita` | `https://api.novita.ai/v3/user/balance` | `availableBalance ÷ 10000` |
| `moonshot` | host `api.moonshot.cn` / `api.moonshot.ai` | `/v1/users/me/balance` → `data.available_balance`（**cc-switch 未覆盖，按官方文档**） |

### 明确不做

| 目标 | 原因 |
| --- | --- |
| Claude / Codex / Gemini 订阅额度 | 只能 OAuth 登录态（`/api/oauth/usage`、`chatgpt.com/backend-api/wham/usage`、`cloudcode-pa`），本插件只持 API Key |
| 智谱团队版 | 必须带 `bigmodel-organization` + `bigmodel-project`，单 Key 查不到 |
| 火山方舟 | AK/SK HMAC 签名，不是推理 Key |
| ZenMux | 额度端点要求把 Key 发往用户自填的 `base_url`，与「主机名写死」的安全约束冲突；除非将来显式放行该例外 |
| `api.zhipuai.cn`（智谱另一个套餐域） | 端点与鉴权未验证；在拿到它自己的域名与路径之前不做，避免把 Key 发往 `open.bigmodel.cn` |

### 归一化输出

```json
{"ok":true,"provider":"custom_provider:zhipu-ai-coding-plan","kind":"plan","adapter":"zhipu",
 "label":"Zhipu GLM","plan":null,
 "windows":[{"id":"5h","label":"5 小时","usedPercent":9,"remainingPercent":91,"resetAtMs":1795983811000}],
 "fetchedAtMs":1795974300000}
```

```json
{"ok":true,"provider":"custom_provider:deepseek","kind":"balance","adapter":"deepseek",
 "label":"DeepSeek","balance":{"amount":12.34,"currency":"CNY"},"fetchedAtMs":1795974300000}
```

- `kind` 只有 `plan` / `balance` 两值，UI 据此分支。
- `windows` 一律给「剩余百分比」；`resetAtMs` 统一 epoch 毫秒。
- 失败：`{ ok:false, reason:'no-provider'|'no-key'|'unauthorized'|'network'|'parse'|'io' }`，`provider`/`adapter` 照常带。
- Key 来源不变：minimax 用插件自己存的订阅 Key（形态校验），其余用 `config.yaml` 该段的 `apiKey` / `options.apiKey`，占位符（含 `xxx`、长度 < 20）视为未配置。

## v3-4 状态条

单行，固定顺序（2026-11-30 用户裁决；窄窗允许自动换行到第二行）：

```
[上下文 51%]  [TPS 115.2 t/s]  [输入 3.6M · 输出 24.1k]  [缓存 97%]  [5h 91%]  [周 80%]  ⟳  ⓘ
```

- 顺序是契约：上下文 → TPS → 输入输出 → 缓存 → 额度窗口（余额型替换为金额）→ 刷新按钮 → 详情按钮。测试按 `findAll(Tag)` 与 `findAll(Button)` 的 key 序列断言。
- `Tag` 文案：缓存命中率取整；TPS 形如 `TPS 115.2 t/s`（一位小数、带单位）；上下文取整；token 用 `1.24M / 45.2k / 980`。
- tone 规则：命中率 < 30% → warning；上下文 ≥ 70% → warning，≥ 90% → danger；额度窗口剩余 < 10% → warning；`unauthorized` → `Key 失效`（danger）；`stale` 末尾 `过期`（同一行已有「额度过期」时不再叠）。
- 余额型 provider 显示 `[余额 ¥12.34]` 代替窗口 Tag；`currency` 不认识时显示 `12.34 USD`。
- 额度/余额/上下文任一无值就整块不画，不留 `—` 占位；`turns === 0` 时仍保留两个图标。
- 两个按钮只用图标（`label: ''`）：`refresh` → 立即重取 `session_stats` 与 `provider_quota`；`info` → 打开详情页（可用图标集里没有 gauge/chart，`info` 比 `kanban` 更贴近「详情」）。

## v3-5 详情页

1. **会话用量**：模型（`provider/model`，现在缺）· 轮次与调用次数 · 输入（缓存 + 非缓存）· 输出 · 命中率 · 生成速度 + 端到端 · 累计生成时长。模型行必须由 `session.start` 写进 `ctx.state`（绘图只能读 state 与 `clock.now()`，读不到 `ctx.session.model`）。
2. **主会话与子代理**：三行（main / sub / 合计），各列调用次数、输出、生成速度；无子代理时整组省略。
3. **上下文**：`116.1k / 1.00M（11.6%）`，下面按分量一行一个（系统提示 / 记忆 / 工具 / 技能 / 消息 / 其他），0 的分量省略。
4. **套餐额度或余额**：provider 名 + 档位（有则显示）+ 每窗一行「剩余 X%，Y 后重置」+「最近查询 HH:MM」；余额型改为「余额 ¥12.34」。未注册 provider 整组隐藏；MiniMax 兜底 Key 表单的显示条件不变。
5. **最近 5 次调用**：`HH:MM:SS · 入 X / 缓存 Y / 出 Z · N t/s`，子代理行加一个 `子` 标记。

标题区保持「会话状态 + 一句说明 + 卡片」，`await next()` 仍是最后一个子节点。

## v3-6 刷新与降级

| 场景 | 行为 |
| --- | --- |
| `turn.complete` | 重取 `session_stats`（会话树，含子代理），并把 `ctx.session.model` 写进 state |
| 30 s ticker | 先比 `ctx.session.model`：**变了就无视退避立刻重查额度/余额**；没变则到点才查。退避规则同 v2（5→10→20→30 分钟） |
| 子代理运行中 | 父会话状态条不会实时跳字，要等本轮结束；这是已知限制，不为它加轮询 |
| 任一字段缺失 | 该块隐藏，不画 `0`、不画 `—` |
| 端点 404 / 形态变化 | 回退到备选端点；都失败标「额度过期」并保留上次值 |

## v3-7 安全

- 新增的 host 全部写死常量；`baseURL` 只参与**识别**，不参与**请求**（ZenMux 因此不做）。
- 每个 provider 的 Key 只发往它自己的域名；智谱的裸 Authorization 与 Bearer 两种形态都只发 `open.bigmodel.cn` / `api.z.ai`。
- 余额接口同样是只读 GET，不带请求体；返回只取金额与币种，原始 JSON 不入 state、不入日志。
- `context_usage.components` 只含计数，不含文本，可以安全进 state。

## v3-8 测试

- `stats.test.mjs`：`turns` 按 `turn_id`、`calls` 按 `msg_id`；`tpsGen` 用 decode、`tpsE2E` 用 request；两层 task 子会话递归且分支会话不计入；`context` 缺失时为 `null`；`components` 求和与 `used` 一致时原样透传。
- `providers.test.mjs`：8 个 host 的 kind 识别；段名/显示名别名兜底；智谱按 host 选鉴权形态且 401 换形态一次；端点回退后记住命中项；全 401 判 `unauthorized`；6 种余额响应各一条；OpenRouter 零余额判 `parse` 不显示负数。
- `register.test.tsx`：单行内 6 个 Tag 的 key 序列为 `ctx / tps / io / hit / quota-5h / quota-week`，按钮序列为 `refresh / open`；上下文 70/90 的 tone 切换；余额 Tag；子代理三行；t/s 一位小数；无 provider 时额度整块不出；`quotaDue` 在模型变化时无视退避。

## v3-9 验收

1. 本机 `zhipu-ai-coding-plan`（`open.bigmodel.cn`）**不改任何配置**就能出 5h/周两个窗口。
2. 状态条 t/s 与 `Σoutput ÷ Σdecode` 差 ≤ 0.1；详情页同时给出端到端值。
3. 状态条的上下文百分比按整数显示；其后端 `percent` 与 `used ÷ window` 差 ≤ 0.1，详情页保留一位小数。
4. 派一个子代理后，状态条 token 与调用次数增加，详情页三行数字自洽。
5. DeepSeek 余额型 provider 显示 `余额 ¥…`。
6. 断网、Key 失效、字段缺失三种情况下不崩、不显示错误数字；未注册 provider 整段消失。

## v3-10 未验证项（实现前先打一次真实响应）

1. **Kimi 新套餐字段**（`usages.limit_5h/limit_7d/limit_month_*` 的 `used_ratio`、`reset_time`）：来自 cc-switch 源码，本机无 Kimi Key，未实测。
2. **小米 MiMo Token Plan** 的字段路径：只确认了端点与 `tp-` Key，字段未读到。**2026-11-30 用户裁决**：当 limit 带百分比但没带窗口名时，按出现顺序补 `5h`/`week`/`month`，而不是整块隐藏——这是本插件唯一一处「宁可猜也不隐藏」，记录在此以免被当成缺陷反复上报。
3. **MiniMax 两个端点**哪个可用：cc-switch 用 `/v1/api/openplatform/coding_plan/remains`，v2 用 `/v1/token_plan/remains`，两者都可能随账号不同；按回退实现并在真实 Key 上各打一次。
4. **StepFun / Novita** 的字段名来自 cc-switch `balance.rs`，未本机验证。
