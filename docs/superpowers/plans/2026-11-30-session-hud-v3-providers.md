# 会话状态条 v3 第二段：provider 识别与 11 家额度适配——实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 provider 识别从「按 config 段名硬编码」改成「按 `baseURL` 归一化」，并补齐 5 家套餐型与 6 家余额型的额度/余额适配器，让状态条在切到任何一家时都能查到自己的剩余。

**Architecture:** `server/app-config.mjs` 继续只解析 `config.yaml` 的那个小子集，但多回两个识别字段（`name`、`api`）；`server/providers.mjs` 用 `classify()` 把「段名 + 显示名 + baseURL」归一成一个 adapter kind，再交给两张注册表（`PLAN_ADAPTERS` / `BALANCE_ADAPTERS`）取端点、鉴权形态与解析器；输出统一成 `kind: 'plan' | 'balance'` 两种形状，前端只按 `kind` 分支。

**Tech Stack:** 零依赖 Node（`fetch`、`node:test`）、TypeScript/TSX 由宿主编译、宿主测试工具 `mount/find/press`。

## Global Constraints

- 零第三方依赖：只允许 Node 内置模块；前端只允许 `@minimax/mcode-plugin-extension` 及其 `/ui`、`/testing`。
- `ctx` 只能以 `ctx.<domain>.<method>(…)` 的完整形式出现在钩子体内；不能解构、别名、传参或存进变量。
- 绘图是纯读：只能读 `ctx.state.*` 与 `ctx.clock.now()`。
- 状态条：最多两行、最多三个按钮、只用 `sm` 文本、状态一律用 `Tag` 的 tone。
- **主机名写死**：`baseURL` 只参与识别，绝不参与请求。每个 provider 的 Key 只发往它自己的常量域名。
- Key 不回显、不进日志、不进 `ctx.state`、不进会话正文；错误只回 reason code。
- 一律把上游的「已用」换算成 `remainingPercent`；数值缺失时整块隐藏，不显示 `0%` 或 `—`。
- 端点回退只在同一 provider 自己的域名内进行；只要出现过 401/403 且没有任何端点成功，就判 `unauthorized`。
- 本机是 Windows PowerShell 5.1：不支持 `&&` 与 `||`；脚本开头 `$ErrorActionPreference = 'Stop'`；文件读写用 UTF-8。
- 提交信息用 `feat:` / `fix:` / `docs:` / `test:` 前缀。

---

## File Structure

| 文件 | 职责 | 本段改动 |
| --- | --- | --- |
| `plugin/server/app-config.mjs` | `config.yaml` 子集解析 | 多回 `name`、`api` |
| `plugin/server/providers.mjs` | 识别 + 注册表 + 请求 + 解析 | 全面重写为 kind 驱动 |
| `plugin/server/providers.test.mjs` | 识别、鉴权、回退、解析 | 新增 classify 矩阵与各家用例 |
| `plugin/server/server.test.mjs` | MCP 线协议 | 新契约字段的回归断言 |
| `plugin/hooks/format.ts` | 纯格式化 | `formatMoney`、`balanceLabel` |
| `plugin/hooks/register.tsx` | 状态条与详情页 | 余额型分支 |
| `plugin/hooks/register.test.tsx` | 宿主渲染测试 | 余额 Tag 与余额卡片 |
| `README.md` | 用户文档 | provider 支持表 |

任务顺序：1 配置字段 → 2 识别与注册表 → 3 鉴权与端点回退 → 4 Kimi/MiMo → 5 余额六家 → 6 契约扫尾 → 7 前端余额 → 8 文档与真机验证。

---

### Task 1: `app-config` 多回 `name` 与 `api`

**Files:**
- Modify: `plugin/server/app-config.mjs`
- Test: `plugin/server/app-config.test.mjs`

**Interfaces:**
- Produces: `readProviderEntry(section, name, env)` → `{ apiKey, baseURL, name, api }`（四项都是字符串，缺失为空串）

- [ ] **Step 1: 写失败测试**

Append to `plugin/server/app-config.test.mjs`:

```js
test('readProviderEntry also returns the display name and the api style', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hud-appcfg-'));
  try {
    writeFileSync(join(dir, 'config.yaml'), [
      'custom_provider:',
      '  zhipu-ai-coding-plan:',
      '    name: Zhipu AI Coding Plan',
      '    kind: custom',
      '    api: anthropic-messages',
      '    options:',
      '      baseURL: https://open.bigmodel.cn/api/coding/paas/v4',
      '      apiKey: sk-cp-0000000000000000000000000000',
      '',
    ].join('\n'), 'utf8');
    const entry = readProviderEntry('custom_provider', 'zhipu-ai-coding-plan', { MINIMAX_DATA_DIR: dir });
    assert.equal(entry.name, 'Zhipu AI Coding Plan');
    assert.equal(entry.api, 'anthropic-messages');
    assert.equal(entry.baseURL, 'https://open.bigmodel.cn/api/coding/paas/v4');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd plugin/server; node --test app-config.test.mjs`
Expected: FAIL — `entry.name` 是 `undefined`。

- [ ] **Step 3: 实现**

In `plugin/server/app-config.mjs`:

1. Replace `const EMPTY_ENTRY = { apiKey: '', baseURL: '' };` with:

```js
const EMPTY_ENTRY = { apiKey: '', baseURL: '', name: '', api: '' };
```

2. In `readProviderEntry`, add two accumulators beside the existing four:

```js
    let entryName = '';
    let entryApi = '';
```

3. Inside the `for (let i = entryStart + 1; i < entryEnd; i += 1)` loop, in the `parsed.indent === directIndent` branch, add:

```js
        else if (parsed.key === 'name') entryName = unquote(parsed.value);
        else if (parsed.key === 'api') entryApi = unquote(parsed.value);
```

4. Replace the final `return` with:

```js
    return {
      apiKey: directKey || optionsKey,
      baseURL: directUrl || optionsUrl,
      name: entryName,
      api: entryApi,
    };
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd plugin/server; node --test app-config.test.mjs`
Expected: PASS（旧用例 + 新用例）。

- [ ] **Step 5: 提交**

```powershell
git add plugin/server/app-config.mjs plugin/server/app-config.test.mjs
git commit -m "feat: read the provider display name and api style from config"
```

---

### Task 2: `classify()` 与两张注册表

**Files:**
- Modify: `plugin/server/providers.mjs`
- Test: `plugin/server/providers.test.mjs`, `plugin/server/server.test.mjs`

**Interfaces:**
- Consumes: Task 1 的 `{ apiKey, baseURL, name, api }`。
- Produces:
  - `hostOf(url): string`、`classify({ providerId, baseURL, name }): string`（返回 adapter kind，空串表示未注册）
  - `fetchProviderQuota({ model, storedKey, region, env, fetchImpl, now })` → 成功 `{ ok:true, provider, kind, adapter, label, plan, windows, fetchedAtMs }`；失败 `{ ok:false, reason, provider, kind, adapter, label }`
  - 本任务只接 `minimax` / `zhipu` / `opencode` 三个 kind，其它 host 返回 `no-provider`

- [ ] **Step 1: 写 classify 矩阵与 CN 智谱的失败测试**

Append to `plugin/server/providers.test.mjs`，并把文件顶部的 import 改成 `import { classify, configNameOf, detectProvider, fetchProviderQuota, hostOf } from './providers.mjs';`（不要新增第二条 import）：

```js
test('classify reads the provider from the host before anything else', () => {
  const cases = [
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4' }, 'zhipu'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://api.z.ai/api/monitor/usage/quota/limit' }, 'zhipu'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://api.deepseek.com/v1' }, 'deepseek'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://api.siliconflow.cn/v1' }, 'siliconflow'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://openrouter.ai/api/v1' }, 'openrouter'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://api.stepfun.com/v1' }, 'stepfun'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://api.novita.ai/v3' }, 'novita'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://api.moonshot.cn/anthropic' }, 'moonshot'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://token-plan-cn.xiaomimimo.com/v1' }, 'mimo'],
  ];
  for (const [input, expected] of cases) assert.equal(classify(input), expected);
});

test('classify only accepts opencode.ai when the path is the go plan', () => {
  assert.equal(classify({ baseURL: 'https://opencode.ai/zen/go/v1/usage' }), 'opencode');
  assert.equal(classify({ baseURL: 'https://opencode.ai/inference/go/openai/v1' }), 'opencode');
  assert.equal(classify({ baseURL: 'https://opencode.ai/zen/v1/chat' }), '');
});

test('classify falls back to the section name and display name', () => {
  assert.equal(classify({ providerId: 'custom_provider:zhipu-ai-coding-plan' }), 'zhipu');
  assert.equal(classify({ name: 'Zhipu AI Coding Plan' }), 'zhipu');
  assert.equal(classify({ providerId: 'custom_provider:opencode-go' }), 'opencode');
  assert.equal(classify({ providerId: 'minimax' }), 'minimax');
  assert.equal(classify({ providerId: 'custom_provider:nobody' }), '');
});

test('hostOf tolerates empty and malformed urls', () => {
  assert.equal(hostOf(''), '');
  assert.equal(hostOf('not a url'), '');
  assert.equal(hostOf('https://API.Z.AI/x'), 'api.z.ai');
});

test('a CN zhipu section is now recognised without renaming anything', async () => {
  const config = `custom_provider:
  zhipu-ai-coding-plan:
    name: Zhipu AI Coding Plan
    api: anthropic-messages
    options:
      baseURL: https://open.bigmodel.cn/api/coding/paas/v4
      apiKey: ${ZAI_KEY}
`;
  await withConfig(async (env) => {
    const impl = stubFetch(ZAI_PAYLOAD);
    const result = await fetchProviderQuota({
      model: 'custom_provider:zhipu-ai-coding-plan/glm-5.4',
      env,
      fetchImpl: impl,
    });
    assert.equal(result.ok, true);
    assert.equal(result.adapter, 'zhipu');
    assert.equal(result.kind, 'plan');
    assert.equal(impl.calls[0].url, 'https://open.bigmodel.cn/api/monitor/usage/quota/limit');
    assert.equal(result.windows.map((w) => w.id).join(','), '5h,week,tools');
  }, config);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd plugin/server; node --test providers.test.mjs`
Expected: FAIL — `classify` 未导出；CN 智谱返回 `no-provider`。

- [ ] **Step 3: 重写 `plugin/server/providers.mjs`**

Replace the whole file with:

```js
import { isUsableKey, looksLikeMinimaxKey, readProviderEntry } from './app-config.mjs';

const CUSTOM_PREFIX = 'custom_provider:';

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const asMs = (value) => {
  const ms = finite(value);
  return ms !== null && ms > 0 ? ms : null;
};
const clamp = (value) => Math.min(100, Math.max(0, Math.round(value)));

function windowOf(id, label, usedPercent, resetAtMs) {
  const used = clamp(usedPercent);
  return { id, label, usedPercent: used, remainingPercent: 100 - used, resetAtMs: asMs(resetAtMs) };
}

// ---------- 计划类解析器 ----------

const OPENCODE_WINDOWS = [
  { source: 'rolling', id: '5h', label: '5 小时' },
  { source: 'weekly', id: 'week', label: '周' },
  { source: 'monthly', id: 'month', label: '月' },
];

function parseOpenCodeGo(payload) {
  const usage = payload?.usage;
  if (!usage || typeof usage !== 'object') return null;

  const windows = [];
  for (const spec of OPENCODE_WINDOWS) {
    const node = usage[spec.source];
    if (!node || typeof node !== 'object') continue;
    const used = finite(node.percent);
    if (used === null) continue;
    // 未使用过的窗口上游会给一个占位重置时间，`percent === 0` 时丢弃倒计时。
    const resetAtMs = used === 0 || typeof node.resetsAt !== 'string' ? null : Date.parse(node.resetsAt);
    windows.push(windowOf(spec.id, spec.label, used, resetAtMs));
  }
  return windows.length ? { windows, plan: null } : null;
}

const ZHIPU_TOKEN_WINDOWS = {
  3: { id: '5h', label: '5 小时' },
  6: { id: 'week', label: '周' },
};
const ZHIPU_ORDER = ['5h', 'week', 'tools'];

function parseZhipu(payload) {
  const data = payload?.data;
  if (!data || typeof data !== 'object') return null;
  const limits = Array.isArray(data.limits) ? data.limits : [];

  const windows = new Map();
  for (const limit of limits) {
    if (!limit || typeof limit !== 'object') continue;
    const unit = finite(limit.unit);

    if (limit.type === 'TOKENS_LIMIT') {
      const spec = unit === null ? undefined : ZHIPU_TOKEN_WINDOWS[unit];
      if (!spec || windows.has(spec.id)) continue;
      const used = finite(limit.percentage);
      if (used === null) continue;
      windows.set(spec.id, windowOf(spec.id, spec.label, used, limit.nextResetTime));
    } else if (limit.type === 'TIME_LIMIT' && unit === 5 && !windows.has('tools')) {
      const total = finite(limit.usage);
      const current = finite(limit.currentValue);
      const used =
        total !== null && total > 0 && current !== null
          ? (current / total) * 100
          : finite(limit.percentage);
      if (used === null) continue;
      windows.set('tools', windowOf('tools', '工具调用', used, limit.nextResetTime));
    }
  }

  const ordered = ZHIPU_ORDER.map((id) => windows.get(id)).filter(Boolean);
  if (!ordered.length) return null;
  const plan = typeof data.level === 'string' && data.level.trim() ? data.level.trim() : null;
  return { windows: ordered, plan };
}

function minimaxNode(payload) {
  const list = payload?.model_remains ?? payload?.data?.model_remains;
  if (Array.isArray(list) && list.length) {
    const match = list.find(
      (item) =>
        finite(item?.current_interval_remaining_percent) !== null ||
        finite(item?.current_interval_total_count) !== null,
    );
    return match ?? list[0] ?? {};
  }
  const data = payload?.data;
  if (data && typeof data === 'object') return data;
  return payload && typeof payload === 'object' ? payload : {};
}

// 上游的百分比是「剩余」；只给 counts 的账号没有百分比字段，用 total - used 折算。
function minimaxRemaining(node, remainingKey, totalKey, usedKey) {
  const remaining = finite(node[remainingKey]);
  if (remaining !== null) return remaining;
  const total = finite(node[totalKey]);
  const used = finite(node[usedKey]);
  if (total !== null && total > 0 && used !== null) return ((total - used) / total) * 100;
  return null;
}

// 200 响应里的业务错误：MiniMax 用 `base_resp.status_code` 表达「登录态没了」。
function minimaxBusinessError(payload) {
  const code = finite(payload?.base_resp?.status_code);
  if (code === null || code === 0) return null;
  const message = String(payload?.base_resp?.status_msg ?? '');
  return /login|auth|key|secret/i.test(message) ? 'unauthorized' : 'parse';
}

function parseMinimax(payload) {
  const node = minimaxNode(payload);
  const windows = [];

  const fiveHour = minimaxRemaining(
    node,
    'current_interval_remaining_percent',
    'current_interval_total_count',
    'current_interval_usage_count',
  );
  if (fiveHour !== null) {
    const resetAtMs = finite(node.end_time) ?? finite(node.current_interval_end_time);
    windows.push(windowOf('5h', '5 小时', 100 - fiveHour, resetAtMs));
  }

  const weekly = minimaxRemaining(
    node,
    'current_weekly_remaining_percent',
    'current_weekly_total_count',
    'current_weekly_usage_count',
  );
  if (weekly !== null) {
    windows.push(windowOf('week', '周', 100 - weekly, finite(node.weekly_end_time)));
  }

  return windows.length ? { windows, plan: null } : null;
}

// ---------- 身份识别 ----------

export function detectProvider(model) {
  if (typeof model !== 'string') return '';
  const slash = model.indexOf('/');
  if (slash <= 0) return '';
  return model.slice(0, slash).trim();
}

export function configNameOf(providerId) {
  if (typeof providerId !== 'string' || !providerId) return { section: 'provider', name: '' };
  if (providerId.startsWith(CUSTOM_PREFIX)) {
    return { section: 'custom_provider', name: providerId.slice(CUSTOM_PREFIX.length) };
  }
  return { section: 'provider', name: providerId };
}

export function hostOf(url) {
  if (typeof url !== 'string' || !url) return '';
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return '';
  }
}

function pathOf(url) {
  if (typeof url !== 'string' || !url) return '';
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return '';
  }
}

const HOST_RULES = [
  ['minimax', ['api.minimaxi.com', 'api.minimax.io']],
  ['zhipu', ['open.bigmodel.cn', 'api.z.ai']],
  ['kimi', ['api.kimi.com']],
  ['moonshot', ['api.moonshot.cn', 'api.moonshot.ai']],
  ['mimo', ['xiaomimimo.com']],
  ['deepseek', ['api.deepseek.com']],
  ['siliconflow', ['api.siliconflow.cn', 'api.siliconflow.com']],
  ['openrouter', ['openrouter.ai']],
  ['stepfun', ['api.stepfun.com']],
  ['novita', ['api.novita.ai']],
];

const TOKEN_ALIASES = [
  ['zhipu', ['zai', 'zhipu', 'bigmodel', 'glm']],
  ['kimi', ['kimi']],
  ['moonshot', ['moonshot']],
  ['opencode', ['opencode', 'zen']],
  ['mimo', ['mimo', 'xiaomi']],
  ['minimax', ['minimax']],
  ['deepseek', ['deepseek']],
  ['siliconflow', ['siliconflow']],
  ['openrouter', ['openrouter']],
  ['stepfun', ['stepfun']],
  ['novita', ['novita']],
];

const OPENCODE_GO_PATHS = ['/zen/go', '/inference/go'];

export function classify({ providerId = '', baseURL = '', name = '' } = {}) {
  const host = hostOf(baseURL);
  // 同一个 opencode.ai 也承载普通 Zen 模型；只有 go 套餐的路径能查用量。
  if (host === 'opencode.ai') {
    const path = pathOf(baseURL);
    return OPENCODE_GO_PATHS.some((part) => path.includes(part)) ? 'opencode' : '';
  }
  for (const [adapter, hosts] of HOST_RULES) {
    if (hosts.some((candidate) => host === candidate || host.endsWith(`.${candidate}`))) return adapter;
  }
  const tokens = new Set(
    `${String(providerId).replace(CUSTOM_PREFIX, '')} ${String(name)}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(' ')
      .filter(Boolean),
  );
  for (const [adapter, words] of TOKEN_ALIASES) {
    if (words.some((word) => tokens.has(word))) return adapter;
  }
  return '';
}

// ---------- 注册表 ----------

const MINIMAX_URLS = {
  cn: [
    'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains',
    'https://api.minimaxi.com/v1/token_plan/remains',
  ],
  global: [
    'https://api.minimax.io/v1/api/openplatform/coding_plan/remains',
    'https://api.minimax.io/v1/token_plan/remains',
  ],
};
const ZHIPU_CN_URL = 'https://open.bigmodel.cn/api/monitor/usage/quota/limit';
const ZHIPU_INTL_URL = 'https://api.z.ai/api/monitor/usage/quota/limit';
const OPENCODE_URLS = {
  zen: 'https://opencode.ai/zen/go/v1/usage',
  inference: 'https://opencode.ai/inference/go/v1/usage',
};

const PLAN_ADAPTERS = new Map([
  [
    'minimax',
    {
      label: 'MiniMax',
      endpoints: ({ region }) => MINIMAX_URLS[region] ?? MINIMAX_URLS.cn,
      parse: parseMinimax,
      failure: minimaxBusinessError,
    },
  ],
  [
    'zhipu',
    {
      label: 'Zhipu GLM',
      endpoints: ({ host }) => [host === 'api.z.ai' ? ZHIPU_INTL_URL : ZHIPU_CN_URL],
      parse: parseZhipu,
    },
  ],
  [
    'opencode',
    {
      label: 'OpenCode',
      endpoints: ({ path }) =>
        path.includes('/inference/go')
          ? [OPENCODE_URLS.inference, OPENCODE_URLS.zen]
          : [OPENCODE_URLS.zen, OPENCODE_URLS.inference],
      parse: parseOpenCodeGo,
    },
  ],
]);

const EMPTY_ENTRY = { apiKey: '', baseURL: '', name: '', api: '' };

function readEntry(provider, env) {
  const { section, name } = configNameOf(provider);
  try {
    return readProviderEntry(section, name, env);
  } catch {
    return { ...EMPTY_ENTRY };
  }
}

function resolveKey(provider, storedKey, entry) {
  // 插件自己存的那把 Key 只属于 MiniMax，而且必须是 MiniMax 的形态。
  if (provider === 'minimax' && looksLikeMinimaxKey(storedKey)) return storedKey.trim();
  return isUsableKey(entry.apiKey) ? entry.apiKey.trim() : '';
}

export async function fetchProviderQuota({
  model,
  storedKey = '',
  region = 'cn',
  env = process.env,
  fetchImpl,
  now = () => Date.now(),
} = {}) {
  const provider = detectProvider(model);
  const entry = readEntry(provider, env);
  const adapter = classify({ providerId: provider, baseURL: entry.baseURL, name: entry.name });
  const spec = adapter ? PLAN_ADAPTERS.get(adapter) : undefined;
  if (!spec) return { ok: false, reason: 'no-provider', provider, kind: null, adapter: '', label: '' };

  const key = resolveKey(provider, storedKey, entry);
  if (!key) return { ok: false, reason: 'no-key', provider, kind: 'plan', adapter, label: spec.label };

  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  if (typeof doFetch !== 'function') {
    return { ok: false, reason: 'network', provider, kind: 'plan', adapter, label: spec.label };
  }

  const host = hostOf(entry.baseURL);
  const path = pathOf(entry.baseURL);
  let sawUnauthorized = false;
  let sawPayload = false;

  for (const url of spec.endpoints({ region, host, path })) {
    let response;
    try {
      response = await doFetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      });
    } catch {
      continue;
    }
    if (!response || typeof response !== 'object') continue;
    if (response.status === 401 || response.status === 403) {
      sawUnauthorized = true;
      continue;
    }
    if (!response.ok) continue;

    let payload;
    try {
      payload = await response.json();
    } catch {
      continue;
    }
    sawPayload = true;

    let businessFailure = null;
    try {
      businessFailure = spec.failure ? spec.failure(payload) : null;
    } catch {
      businessFailure = 'parse';
    }
    if (businessFailure === 'unauthorized') {
      sawUnauthorized = true;
      continue;
    }
    if (businessFailure) continue;

    let parsed;
    try {
      parsed = spec.parse(payload);
    } catch {
      continue;
    }
    if (!parsed || !Array.isArray(parsed.windows) || parsed.windows.length === 0) continue;

    return {
      ok: true,
      provider,
      kind: 'plan',
      adapter,
      label: spec.label,
      plan: typeof parsed.plan === 'string' ? parsed.plan : null,
      windows: parsed.windows,
      fetchedAtMs: now(),
    };
  }

  const reason = sawUnauthorized ? 'unauthorized' : sawPayload ? 'parse' : 'network';
  return { ok: false, reason, provider, kind: 'plan', adapter, label: spec.label };
}
```

- [ ] **Step 4: 跑测试**

Run: `cd plugin/server; node --test providers.test.mjs server.test.mjs`
Expected: PASS。若 `server.test.mjs` 有对 `provider_quota` 出参的严格断言，只按新字段（`kind` / `adapter` / `label`）补齐，不放宽 reason。

- [ ] **Step 5: 提交**

```powershell
git add plugin/server/providers.mjs plugin/server/providers.test.mjs plugin/server/server.test.mjs
git commit -m "feat: resolve the quota adapter from the provider host"
```

---

### Task 3: 鉴权形态与端点回退

**Files:**
- Modify: `plugin/server/providers.mjs`
- Test: `plugin/server/providers.test.mjs`

**Interfaces:**
- Produces:
  - `AUTH_STYLES = { bearer(key), raw(key) }`
  - 每个 adapter 的 `auth({ host })` → `'bearer' | 'raw'`；`retryOtherAuth: true` 时 401 会换另一种形态再试一次
  - 端点记忆：成功过的 URL 在进程内被记住，下次优先；key 为 `` `${adapter}:${region}:${host}` ``

- [ ] **Step 1: 写失败测试**

Append to `plugin/server/providers.test.mjs`，并把顶部 import 补上 `resetEndpointMemory`（同一个 import 语句）：

```js
test('a CN zhipu key is sent without the Bearer prefix', async () => {
  const impl = stubFetch(ZAI_PAYLOAD);
  await withConfig(async (env) => {
    await fetchProviderQuota({ model: 'custom_provider:zhipu-ai-coding-plan/glm-5.4', env, fetchImpl: impl });
  }, `custom_provider:
  zhipu-ai-coding-plan:
    options:
      baseURL: https://open.bigmodel.cn/api/coding/paas/v4
      apiKey: ${ZAI_KEY}
`);
  assert.equal(impl.calls[0].init.headers.Authorization, ZAI_KEY);
});

test('an international zhipu key keeps the Bearer prefix', async () => {
  const impl = stubFetch(ZAI_PAYLOAD);
  await withConfig(async (env) => {
    await fetchProviderQuota({ model: 'custom_provider:zai/glm-5.4', env, fetchImpl: impl });
  });
  assert.equal(impl.calls[0].init.headers.Authorization, `Bearer ${ZAI_KEY}`);
});

test('a 401 on the preferred auth style is retried once with the other style', async () => {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) return { status: 401, ok: false, json: async () => ({}) };
    return { status: 200, ok: true, json: async () => ZAI_PAYLOAD };
  };
  const result = await withConfig(async (env) =>
    fetchProviderQuota({ model: 'custom_provider:zhipu-ai-coding-plan/glm-5.4', env, fetchImpl: impl }), `custom_provider:
  zhipu-ai-coding-plan:
    options:
      baseURL: https://open.bigmodel.cn/api/coding/paas/v4
      apiKey: ${ZAI_KEY}
`);
  assert.equal(result.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers.Authorization, ZAI_KEY);
  assert.equal(calls[1].init.headers.Authorization, `Bearer ${ZAI_KEY}`);
});

test('the endpoint that answered is tried first on the next poll', async () => {
  resetEndpointMemory();
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    if (url.includes('openplatform')) return { status: 404, ok: false, json: async () => ({}) };
    return { status: 200, ok: true, json: async () => MINIMAX_PAYLOAD };
  };
  const settings = {
    model: 'minimax/MiniMax-M3',
    storedKey: MINIMAX_STORED_KEY,
    env: { MINIMAX_DATA_DIR: join(tmpdir(), 'hud-none') },
    fetchImpl: impl,
  };
  const first = await fetchProviderQuota(settings);
  assert.equal(first.ok, true);
  assert.equal(calls.length, 2);
  const second = await fetchProviderQuota(settings);
  assert.equal(second.ok, true);
  assert.equal(calls[2], calls[1]);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd plugin/server; node --test providers.test.mjs`
Expected: FAIL — 第一条发出的是 `Bearer <key>`；401 不会换形态；第二次仍从第一个端点开始。

- [ ] **Step 3: 实现鉴权与回退**

In `plugin/server/providers.mjs`, before `PLAN_ADAPTERS`, add:

```js
const AUTH_STYLES = {
  bearer: (key) => ({ Authorization: `Bearer ${key}`, Accept: 'application/json' }),
  raw: (key) => ({ Authorization: key, Accept: 'application/json' }),
};

function otherStyle(style) {
  return style === 'raw' ? 'bearer' : 'raw';
}

// 成功过的端点按 adapter + region + host 记住；进程重启即失效，不需要落盘。
const endpointMemory = new Map();

// 测试需要干净的起点：模块级状态会跨用例残留，断言端点顺序的用例先调它。
export function resetEndpointMemory() {
  endpointMemory.clear();
}
```

Give the three adapters their `auth`（`retryOtherAuth` 只给智谱）。把 `PLAN_ADAPTERS` 整块替换成：

```js
const PLAN_ADAPTERS = new Map([
  [
    'minimax',
    {
      label: 'MiniMax',
      auth: () => 'bearer',
      endpoints: ({ region }) => MINIMAX_URLS[region] ?? MINIMAX_URLS.cn,
      parse: parseMinimax,
      failure: minimaxBusinessError,
    },
  ],
  [
    'zhipu',
    {
      label: 'Zhipu GLM',
      auth: ({ host }) => (host === 'api.z.ai' ? 'bearer' : 'raw'),
      retryOtherAuth: true,
      endpoints: ({ host }) => [host === 'api.z.ai' ? ZHIPU_INTL_URL : ZHIPU_CN_URL],
      parse: parseZhipu,
    },
  ],
  [
    'opencode',
    {
      label: 'OpenCode',
      auth: () => 'bearer',
      endpoints: ({ path }) =>
        path.includes('/inference/go')
          ? [OPENCODE_URLS.inference, OPENCODE_URLS.zen]
          : [OPENCODE_URLS.zen, OPENCODE_URLS.inference],
      parse: parseOpenCodeGo,
    },
  ],
]);
```

Replace the tail of `fetchProviderQuota`（从 `const key = resolveKey(…)` 到函数结尾）with:

```js
  const key = resolveKey(provider, storedKey, entry);
  if (!key) return { ok: false, reason: 'no-key', provider, kind: 'plan', adapter, label: spec.label };

  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  if (typeof doFetch !== 'function') {
    return { ok: false, reason: 'network', provider, kind: 'plan', adapter, label: spec.label };
  }

  const host = hostOf(entry.baseURL);
  const path = pathOf(entry.baseURL);
  const preference = `${adapter}:${region}:${host}`;
  const preferredUrl = endpointMemory.get(preference);
  const endpoints = spec.endpoints({ region, host, path });
  const ordered = preferredUrl
    ? [preferredUrl, ...endpoints.filter((url) => url !== preferredUrl)]
    : endpoints;
  const style = spec.auth({ host });
  const styles = spec.retryOtherAuth ? [style, otherStyle(style)] : [style];

  let sawUnauthorized = false;
  let sawPayload = false;

  for (const url of ordered) {
    for (const candidate of styles) {
      let response;
      try {
        response = await doFetch(url, { method: 'GET', headers: AUTH_STYLES[candidate](key) });
      } catch {
        break;
      }
      if (!response || typeof response !== 'object') break;
      if (response.status === 401 || response.status === 403) {
        sawUnauthorized = true;
        continue;
      }
      if (!response.ok) break;

      let payload;
      try {
        payload = await response.json();
      } catch {
        break;
      }
      sawPayload = true;

      let businessFailure = null;
      try {
        businessFailure = spec.failure ? spec.failure(payload) : null;
      } catch {
        businessFailure = 'parse';
      }
      if (businessFailure === 'unauthorized') {
        sawUnauthorized = true;
        break;
      }
      if (businessFailure) break;

      let parsed;
      try {
        parsed = spec.parse(payload);
      } catch {
        break;
      }
      if (!parsed || !Array.isArray(parsed.windows) || parsed.windows.length === 0) break;

      endpointMemory.set(preference, url);
      return {
        ok: true,
        provider,
        kind: 'plan',
        adapter,
        label: spec.label,
        plan: typeof parsed.plan === 'string' ? parsed.plan : null,
        windows: parsed.windows,
        fetchedAtMs: now(),
      };
    }
  }

  const reason = sawUnauthorized ? 'unauthorized' : sawPayload ? 'parse' : 'network';
  return { ok: false, reason, provider, kind: 'plan', adapter, label: spec.label };
}
```

> 注意：内层 `continue` 用于「换鉴权形态再试」；`break` 用于「这个端点不必再试，换下一个端点」。业务错误与解析失败也走 `break`，因为换形态救不了它们，但下一个端点可能给的是另一种形状。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd plugin/server; node --test providers.test.mjs`
Expected: PASS（含新的四条）。

- [ ] **Step 5: 提交**

```powershell
git add plugin/server/providers.mjs plugin/server/providers.test.mjs
git commit -m "feat: pick the auth style by host and fall back across endpoints"
```

---

### Task 4: Kimi 与小米 MiMo

**Files:**
- Modify: `plugin/server/providers.mjs`
- Test: `plugin/server/providers.test.mjs`

**Interfaces:**
- Produces: `parseKimi(payload)` → `{ windows, plan: null }`（5h + 7d + 月，兼容新老两套字段）；`parseMimo(payload)` → `{ windows, plan: null } | null`（形态不认识时返回 null，UI 整块隐藏）

- [ ] **Step 1: 写失败测试**

Append to `plugin/server/providers.test.mjs`:

```js
const KIMI_NEW_PAYLOAD = {
  usages: {
    limit_5h: { used_ratio: 0.31, reset_time: 1795983855911 },
    limit_7d: { used_ratio: 0.62, reset_time: 1796178699984 },
    limit_month_total: { used_ratio: 12.5, reset_time: 1797174108984 },
  },
};

const KIMI_OLD_PAYLOAD = {
  usage: { limit: 1000, remaining: 400, resetTime: 1796178699984 },
  limits: [{ detail: { limit: 200, remaining: 150, resetTime: 1795983855911 } }],
};

const MIMO_PAYLOAD = {
  data: { limits: [{ window: '5h', percentage: 20, resetTime: 1795983855911 }] },
};

test('kimi parses the new ratio-based plan', async () => {
  const result = await withConfig(async (env) => {
    const impl = stubFetch(KIMI_NEW_PAYLOAD);
    return fetchProviderQuota({ model: 'custom_provider:kimi-coding/kimi-k2', env, fetchImpl: impl });
  }, `custom_provider:
  kimi-coding:
    options:
      baseURL: https://api.kimi.com/coding/v1
      apiKey: kimi_test_000000000000000000
`);
  assert.equal(result.adapter, 'kimi');
  assert.deepEqual(result.windows.map((w) => [w.id, w.remainingPercent]), [['5h', 69], ['week', 38], ['month', 87]]);
});

test('kimi also parses the older limit/remaining plan', async () => {
  const result = await withConfig(async (env) => {
    const impl = stubFetch(KIMI_OLD_PAYLOAD);
    return fetchProviderQuota({ model: 'custom_provider:kimi-coding/kimi-k2', env, fetchImpl: impl });
  }, `custom_provider:
  kimi-coding:
    options:
      baseURL: https://api.kimi.com/coding/v1
      apiKey: kimi_test_000000000000000000
`);
  assert.deepEqual(result.windows.map((w) => [w.id, w.remainingPercent]), [['5h', 75], ['week', 40]]);
});

test('mimo hides itself when the payload shape is unknown', async () => {
  const result = await withConfig(async (env) => {
    const impl = stubFetch({ unexpected: true });
    return fetchProviderQuota({ model: 'custom_provider:mimo/mimo-7b', env, fetchImpl: impl });
  }, `custom_provider:
  mimo:
    options:
      baseURL: https://token-plan-cn.xiaomimimo.com/v1
      apiKey: tp_test_000000000000000000
`);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'parse');
});

test('mimo parses a percentage window when the shape matches', async () => {
  const result = await withConfig(async (env) => {
    const impl = stubFetch(MIMO_PAYLOAD);
    return fetchProviderQuota({ model: 'custom_provider:mimo/mimo-7b', env, fetchImpl: impl });
  }, `custom_provider:
  mimo:
    options:
      baseURL: https://token-plan-cn.xiaomimimo.com/v1
      apiKey: tp_test_000000000000000000
`);
  assert.equal(result.ok, true);
  assert.equal(result.windows[0].remainingPercent, 80);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd plugin/server; node --test providers.test.mjs`
Expected: FAIL — Kimi / MiMo 返回 `no-provider`。

- [ ] **Step 3: 实现两个解析器与注册项**

In `plugin/server/providers.mjs`, after `parseZhipu`:

```js
const KIMI_USAGES = [
  ['5h', '5 小时', 'limit_5h'],
  ['week', '7 天', 'limit_7d'],
  ['month', '月总额', 'limit_month_total'],
  ['code', '月编程', 'limit_month_code'],
];
const KIMI_ORDER = ['5h', 'week', 'month', 'code'];

function ratioPercent(node) {
  const raw =
    finite(node?.used_ratio) ?? finite(node?.usedRatio) ?? finite(node?.percentage) ?? null;
  if (raw === null) return null;
  return raw <= 1 ? raw * 100 : raw;
}

function limitPercent(node) {
  const total = finite(node?.limit);
  const remaining = finite(node?.remaining);
  if (total !== null && total > 0 && remaining !== null) return ((total - remaining) / total) * 100;
  return finite(node?.percentage);
}

// 新套餐按 used_ratio 给比例，老套餐按 limit/remaining 给数量；两套都要认，认不出就整块隐藏。
function parseKimi(payload) {
  const windows = new Map();

  const usages = payload?.usages;
  if (usages && typeof usages === 'object') {
    for (const [id, label, key] of KIMI_USAGES) {
      const node = usages[key];
      if (!node || typeof node !== 'object' || windows.has(id)) continue;
      const used = ratioPercent(node);
      if (used === null) continue;
      windows.set(id, windowOf(id, label, used, finite(node.reset_time) ?? finite(node.resetTime)));
    }
  }

  const weekly = payload?.usage;
  if (weekly && typeof weekly === 'object' && !windows.has('week')) {
    const used = limitPercent(weekly);
    if (used !== null) {
      windows.set('week', windowOf('week', '7 天', used, finite(weekly.resetTime) ?? finite(weekly.reset_time)));
    }
  }

  const limits = Array.isArray(payload?.limits) ? payload.limits : [];
  for (const limit of limits) {
    const detail = limit?.detail;
    if (!detail || typeof detail !== 'object' || windows.has('5h')) continue;
    const used = limitPercent(detail);
    if (used === null) continue;
    windows.set('5h', windowOf('5h', '5 小时', used, finite(detail.resetTime) ?? finite(detail.reset_time)));
  }

  const ordered = KIMI_ORDER.map((id) => windows.get(id)).filter(Boolean);
  return ordered.length ? { windows: ordered, plan: null } : null;
}

const MIMO_WINDOWS = [
  ['5h', '5 小时'],
  ['week', '周'],
  ['month', '月'],
];

// 小米的响应形态未实测（见 spec v3-10）：只认「limits[] 里带百分比与窗口名」这一种，认不出返回 null。
function parseMimo(payload) {
  const data = payload?.data ?? payload;
  const limits = Array.isArray(data?.limits) ? data.limits : [];
  const windows = [];

  for (const limit of limits) {
    if (!limit || typeof limit !== 'object') continue;
    const used =
      finite(limit.percentage) ?? finite(limit.usedPercent) ?? finite(limit.used_percent) ?? null;
    if (used === null) continue;
    const rawId = String(limit.window ?? limit.period ?? limit.type ?? '').toLowerCase();
    const spec = MIMO_WINDOWS.find(([id]) => rawId.includes(id)) ?? MIMO_WINDOWS[windows.length];
    if (!spec || windows.some((window) => window.id === spec[0])) continue;
    windows.push(windowOf(spec[0], spec[1], used, finite(limit.resetTime) ?? finite(limit.reset_time)));
  }

  return windows.length ? { windows, plan: null } : null;
}
```

Add two entries to `PLAN_ADAPTERS`:

```js
  [
    'kimi',
    {
      label: 'Kimi',
      auth: () => 'bearer',
      endpoints: () => ['https://api.kimi.com/coding/v1/usages'],
      parse: parseKimi,
    },
  ],
  [
    'mimo',
    {
      label: 'Xiaomi MiMo',
      auth: () => 'bearer',
      endpoints: () => ['https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan'],
      parse: parseMimo,
    },
  ],
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd plugin/server; node --test providers.test.mjs`
Expected: PASS（Kimi 两套 + MiMo 两态）。

- [ ] **Step 5: 提交**

```powershell
git add plugin/server/providers.mjs plugin/server/providers.test.mjs
git commit -m "feat: add the Kimi coding plan and Xiaomi MiMo adapters"
```

---

### Task 5: 余额型六家

**Files:**
- Modify: `plugin/server/providers.mjs`
- Test: `plugin/server/providers.test.mjs`

**Interfaces:**
- Produces:
  - `BALANCE_ADAPTERS`（deepseek / siliconflow / openrouter / stepfun / novita / moonshot）
  - 成功结果多一种形状：`{ ok:true, kind:'balance', balance:{ amount, currency }, fetchedAtMs }`，此时 `windows` 不出现
  - 失败结果带 `kind:'balance'`

- [ ] **Step 1: 写失败测试**

Append to `plugin/server/providers.test.mjs`:

```js
const BALANCE_CASES = [
  {
    name: 'deepseek prefers CNY',
    provider: 'deepseek',
    baseURL: 'https://api.deepseek.com/v1',
    payload: { balance_infos: [{ currency: 'USD', total_balance: '1.00' }, { currency: 'CNY', total_balance: '42.10' }] },
    expected: { amount: 42.1, currency: 'CNY' },
  },
  {
    name: 'siliconflow reads data.totalBalance',
    provider: 'siliconflow',
    baseURL: 'https://api.siliconflow.cn/v1',
    payload: { data: { totalBalance: '8.88' } },
    expected: { amount: 8.88, currency: 'CNY' },
  },
  {
    name: 'openrouter subtracts usage from credits',
    provider: 'openrouter',
    baseURL: 'https://openrouter.ai/api/v1',
    payload: { data: { total_credits: 20, total_usage: 7.5 } },
    expected: { amount: 12.5, currency: 'USD' },
  },
  {
    name: 'stepfun reads balance',
    provider: 'stepfun',
    baseURL: 'https://api.stepfun.com/v1',
    payload: { balance: 3.5 },
    expected: { amount: 3.5, currency: 'CNY' },
  },
  {
    name: 'novita scales by 10000',
    provider: 'novita',
    baseURL: 'https://api.novita.ai/v3',
    payload: { availableBalance: 123456 },
    expected: { amount: 12.35, currency: 'USD' },
  },
  {
    name: 'moonshot reads available_balance',
    provider: 'moonshot',
    baseURL: 'https://api.moonshot.cn/anthropic',
    payload: { data: { available_balance: 66.6 } },
    expected: { amount: 66.6, currency: 'CNY' },
  },
];

for (const item of BALANCE_CASES) {
  test(`balance adapter: ${item.name}`, async () => {
    const result = await withConfig(async (env) => {
      const impl = stubFetch(item.payload);
      return fetchProviderQuota({ model: `custom_provider:${item.provider}/m`, env, fetchImpl: impl });
    }, `custom_provider:
  ${item.provider}:
    options:
      baseURL: ${item.baseURL}
      apiKey: balance_test_0000000000000000
`);
    assert.equal(result.ok, true);
    assert.equal(result.kind, 'balance');
    assert.deepEqual(result.balance, item.expected);
    assert.equal(result.windows, undefined);
  });
}

test('openrouter reports parse instead of a negative balance', async () => {
  const result = await withConfig(async (env) => {
    const impl = stubFetch({ data: { total_credits: 0, total_usage: 0 } });
    return fetchProviderQuota({ model: 'custom_provider:openrouter/m', env, fetchImpl: impl });
  }, `custom_provider:
  openrouter:
    options:
      baseURL: https://openrouter.ai/api/v1
      apiKey: balance_test_0000000000000000
`);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'parse');
  assert.equal(result.kind, 'balance');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd plugin/server; node --test providers.test.mjs`
Expected: FAIL — 六家都返回 `no-provider`。

- [ ] **Step 3: 实现余额解析器与第二张注册表**

In `plugin/server/providers.mjs`, after `parseMimo`:

```js
const money = (value) => {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};

function parseDeepseek(payload) {
  const infos = Array.isArray(payload?.balance_infos) ? payload.balance_infos : [];
  const pick =
    infos.find((info) => String(info?.currency ?? '').toUpperCase() === 'CNY') ?? infos[0];
  const amount = money(pick?.total_balance);
  if (amount === null) return null;
  return { amount, currency: String(pick?.currency ?? 'CNY').toUpperCase() };
}

function parseSiliconflow(payload) {
  const amount = money(payload?.data?.totalBalance);
  return amount === null ? null : { amount, currency: 'CNY' };
}

// 剩余额度 = 总授信 - 已用；没有授信的账户不显示，避免出现负数。
function parseOpenrouter(payload) {
  const credits = money(payload?.data?.total_credits);
  const used = money(payload?.data?.total_usage) ?? 0;
  if (credits === null || credits <= 0) return null;
  return { amount: Math.round((credits - used) * 100) / 100, currency: 'USD' };
}

function parseStepfun(payload) {
  const amount = money(payload?.balance);
  return amount === null ? null : { amount, currency: 'CNY' };
}

function parseNovita(payload) {
  const raw = money(payload?.availableBalance);
  return raw === null ? null : { amount: Math.round((raw / 10000) * 100) / 100, currency: 'USD' };
}

function parseMoonshot(payload) {
  const amount = money(payload?.data?.available_balance);
  return amount === null ? null : { amount, currency: 'CNY' };
}

const BALANCE_ADAPTERS = new Map([
  ['deepseek', { label: 'DeepSeek', url: 'https://api.deepseek.com/user/balance', parse: parseDeepseek }],
  [
    'siliconflow',
    {
      label: 'SiliconFlow',
      url: ({ host }) => `https://${host}/v1/user/info`,
      hosts: ['api.siliconflow.cn', 'api.siliconflow.com'],
      parse: parseSiliconflow,
    },
  ],
  ['openrouter', { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1/credits', parse: parseOpenrouter }],
  ['stepfun', { label: 'StepFun', url: 'https://api.stepfun.com/v1/accounts', parse: parseStepfun }],
  ['novita', { label: 'Novita', url: 'https://api.novita.ai/v3/user/balance', parse: parseNovita }],
  [
    'moonshot',
    {
      label: 'Moonshot',
      url: ({ host }) => `https://${host || 'api.moonshot.cn'}/v1/users/me/balance`,
      parse: parseMoonshot,
    },
  ],
]);
```

Then change the head of `fetchProviderQuota` to branch on the two registries:

```js
  const adapter = classify({ providerId: provider, baseURL: entry.baseURL, name: entry.name });
  const plan = adapter ? PLAN_ADAPTERS.get(adapter) : undefined;
  const balance = adapter ? BALANCE_ADAPTERS.get(adapter) : undefined;
  if (!plan && !balance) {
    return { ok: false, reason: 'no-provider', provider, kind: null, adapter: '', label: '' };
  }
  const kind = plan ? 'plan' : 'balance';
  const label = (plan ?? balance).label;

  const key = resolveKey(provider, storedKey, entry);
  if (!key) return { ok: false, reason: 'no-key', provider, kind, adapter, label };
```

and add a balance branch before the plan loop:

> 同时把 plan 分支里所有 `spec.` 换名成 `plan.`（`PLAN_ADAPTERS.get()` 的结果现在叫 `plan`），早退里的 `spec.label` 换成上文的 `label`。

```js
  if (balance) {
    const url = typeof balance.url === 'function' ? balance.url({ host }) : balance.url;
    let response;
    try {
      response = await doFetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      });
    } catch {
      return { ok: false, reason: 'network', provider, kind, adapter, label };
    }
    if (!response || typeof response !== 'object') {
      return { ok: false, reason: 'network', provider, kind, adapter, label };
    }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, reason: 'unauthorized', provider, kind, adapter, label };
    }
    if (!response.ok) return { ok: false, reason: 'network', provider, kind, adapter, label };
    let payload;
    try {
      payload = await response.json();
    } catch {
      return { ok: false, reason: 'parse', provider, kind, adapter, label };
    }
    let parsed;
    try {
      parsed = balance.parse(payload);
    } catch {
      return { ok: false, reason: 'parse', provider, kind, adapter, label };
    }
    if (!parsed || !Number.isFinite(parsed.amount)) {
      return { ok: false, reason: 'parse', provider, kind, adapter, label };
    }
    return { ok: true, provider, kind, adapter, label, balance: parsed, fetchedAtMs: now() };
  }
```

`host` and `path` are computed before this branch（把 Task 3 里的两句提到分支之前）。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd plugin/server; node --test providers.test.mjs`
Expected: PASS（六个余额用例 + 零余额用例）。

- [ ] **Step 5: 提交**

```powershell
git add plugin/server/providers.mjs plugin/server/providers.test.mjs
git commit -m "feat: add the six balance-only providers"
```

---

### Task 6: 契约扫尾——MCP 出参与工具描述

**Files:**
- Modify: `plugin/server/hud-server.mjs`
- Test: `plugin/server/server.test.mjs`

**Interfaces:**
- Consumes: Task 2–5 的 `fetchProviderQuota` 出参。
- Produces: `provider_quota` 的工具描述补齐 `kind` / `balance`，并有一条针对 `no-provider` 形状的线协议断言。

- [ ] **Step 1: 写失败测试**

In `plugin/server/server.test.mjs`, append:

```js
test('provider_quota answers the v3 shape for an unregistered provider', async () => {
  const dataDir = freshConfigDir();
  try {
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'provider_quota', arguments: { model: 'custom_provider:nobody/model' } },
      },
    ]);
    const payload = toolPayload(replies[0]);
    assert.equal(payload.ok, false);
    assert.equal(payload.reason, 'no-provider');
    assert.equal(payload.kind, null);
    assert.equal(payload.adapter, '');
    assert.equal(payload.label, '');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd plugin/server; node --test server.test.mjs`
Expected: FAIL — 旧实现只回 `{ ok:false, reason:'no-provider', provider, label }`，没有 `kind` / `adapter`。

- [ ] **Step 3: 改工具描述（实现由 Task 2–5 已给出）**

In `plugin/server/hud-server.mjs`, replace the `provider_quota` description with:

```js
    description:
      'Remaining plan quota (kind=plan, windows of percentages) or account balance (kind=balance, amount plus currency) for the provider that serves the given source-qualified model.',
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd plugin/server; node --test server.test.mjs`
Expected: PASS。

- [ ] **Step 5: 提交**

```powershell
git add plugin/server/hud-server.mjs plugin/server/server.test.mjs
git commit -m "test: pin the v3 provider_quota contract over the wire"
```

---

### Task 7: 前端余额分支

**Files:**
- Modify: `plugin/hooks/format.ts`, `plugin/hooks/register.tsx`
- Test: `plugin/hooks/register.test.tsx`

**Interfaces:**
- Consumes: `ProviderQuota` 新增 `kind?: 'plan' | 'balance'`、`balance?: { amount: number; currency?: string }`。
- Produces:
  - `formatMoney(amount, currency)` → `¥12.34` / `$12.34` / `12.34 EUR`
  - `balanceLabel(balance)` → `余额 ¥12.34`，无值返回 `undefined`
  - 状态条与详情页的余额分支

- [ ] **Step 1: 写失败测试**

Append to `plugin/hooks/register.test.tsx`:

```tsx
const balanceQuota = {
  ok: true,
  provider: 'custom_provider:deepseek',
  kind: 'balance',
  adapter: 'deepseek',
  label: 'DeepSeek',
  balance: { amount: 42.1, currency: 'CNY' },
  fetchedAtMs: 1,
};

test('formatMoney and balanceLabel stay readable for every currency', () => {
  expect(formatMoney(42.1, 'CNY')).toBe('¥42.10');
  expect(formatMoney(12.5, 'USD')).toBe('$12.50');
  expect(formatMoney(3, 'EUR')).toBe('3.00 EUR');
  expect(balanceLabel(null)).toBe(undefined);
  expect(balanceLabel({ amount: 42.1, currency: 'CNY' })).toBe('余额 ¥42.10');
});

test('the band shows a balance instead of quota windows', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'ok', totals, quota: balanceQuota, note: '', quotaNote: '' } },
  });
  expect(find(site, { text: '余额 ¥42.10' })).toBeDefined();
  expect(find(site, { text: /5h / })).toBe(undefined);
});

test('the pane shows one balance line and no reset countdown', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'session-hud',
    state: { hud: { status: 'ok', totals, quota: balanceQuota, note: '', quotaNote: '' }, model: 'custom_provider:deepseek/deepseek-chat' },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(balanceQuota);
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });
  expect(find(site, { text: 'DeepSeek' })).toBeDefined();
  expect(find(site, { text: '余额 ¥42.10' })).toBeDefined();
  expect(find(site, { text: /后重置/ })).toBe(undefined);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `extension { "action": "test", "pluginId": "session-hud" }`
Expected: FAIL — `formatMoney` / `balanceLabel` 未导出；余额 Tag 不出现。

- [ ] **Step 3: 实现纯函数与两处分支**

In `plugin/hooks/format.ts`, extend `ProviderQuota`:

```ts
export type ProviderQuota = {
  ok: boolean;
  provider?: string;
  kind?: 'plan' | 'balance';
  adapter?: string;
  label?: string;
  plan?: string | null;
  windows?: readonly QuotaWindow[];
  balance?: { amount: number; currency?: string };
  fetchedAtMs?: number;
};
```

and append:

```ts
const CURRENCY_SYMBOLS: Record<string, string> = { CNY: '¥', USD: '$' };

export function formatMoney(amount: number | null, currency = ''): string {
  if (amount === null || !Number.isFinite(amount)) return '—';
  const value = amount.toFixed(2);
  const symbol = CURRENCY_SYMBOLS[String(currency).toUpperCase()];
  return symbol ? `${symbol}${value}` : `${value} ${currency}`.trim();
}

export function balanceLabel(
  balance: { amount: number; currency?: string } | null | undefined,
): string | undefined {
  if (!balance || !Number.isFinite(balance.amount)) return undefined;
  return `余额 ${formatMoney(balance.amount, String(balance.currency ?? ''))}`;
}
```

In `register.tsx` 的状态条额度段，先把 `balanceLabel` 加进 `./format` 的 import 列表；再把 `else if (windows.length > 0)` 之前插入余额分支：

```tsx
      if (quotaNote === 'unauthorized') {
        rowTwo.push(Tag({ key: 'quota-invalid', label: 'Key 失效', tone: 'danger' }));
      } else if (quotaView?.kind === 'balance') {
        const label = balanceLabel(quotaView.balance);
        if (label) rowTwo.push(tag('balance', label));
      } else if (windows.length > 0) {
```

在详情页的额度卡片里，紧跟 `quota-provider` 之后插入：

```tsx
    if (quota?.kind === 'balance') {
      const label = balanceLabel(quota.balance);
      if (label) {
        quotaChildren.push(Text({ key: 'quota-balance', size: 'base', tone: 'secondary', children: label }));
      }
    }
```

并把窗口循环整块替换为：

```tsx
    const windowList = quota?.kind === 'balance' ? [] : quotaWindowList;
    windowList.forEach((slot) => {
      quotaChildren.push(
        Text({
          key: `quota-window-${slot.id}`,
          size: 'base',
          tone: 'secondary',
          children: windowDetail(slot, nowMs),
        }),
      );
    });
```

- [ ] **Step 4: 跑测试确认通过**

Run: `extension { "action": "test", "pluginId": "session-hud" }`
Expected: PASS。

- [ ] **Step 5: 提交**

```powershell
git add plugin/hooks/format.ts plugin/hooks/register.tsx plugin/hooks/register.test.tsx
git commit -m "feat: draw balance-only providers in the band and the pane"
```

---

### Task 8: README 的 provider 表与真机验证

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: Task 1–7 的最终行为。
- Produces: 用户可见的 provider 支持表与「不做」的原因。

- [ ] **Step 1: 替换 README 的「支持哪些 provider」段**

Replace the whole `## 支持哪些 provider 的额度` section with:

````markdown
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

**明确不做**：Claude / Codex / Gemini 的订阅额度（只能 OAuth 登录态）、智谱团队版（要组织与项目头）、火山方舟（AK/SK 签名）、ZenMux（要用户自填 base_url，与「主机名写死」冲突）。未登记的 provider 不会显示额度段，也不会报错。
````

- [ ] **Step 2: 真机验证智谱（本机有 CN coding plan 的 Key）**

```powershell
$ErrorActionPreference = 'Stop'
cd C:\Users\chenh\Documents\MiniMax\mcode-usage-viewer\plugin\server
node --input-type=module -e "import { fetchProviderQuota } from './providers.mjs'; const r = await fetchProviderQuota({ model: 'custom_provider:zhipu-ai-coding-plan/glm-5.4' }); console.log(JSON.stringify({ ok: r.ok, adapter: r.adapter, reason: r.reason, windows: r.windows?.map((w) => [w.id, w.remainingPercent]) }, null, 1))"
```

Expected: `ok: true`、`adapter: 'zhipu'`、`windows` 至少两项。若返回 `unauthorized`，把裸 Key 与 Bearer 两种形态的实际结果记到 spec 的 v3-10，再决定默认形态。

- [ ] **Step 3: 真机验证 OpenCode Go**

```powershell
node --input-type=module -e "import { fetchProviderQuota } from './providers.mjs'; const r = await fetchProviderQuota({ model: 'custom_provider:opencode-go/deepseek-v4.1-flash' }); console.log(JSON.stringify({ ok: r.ok, adapter: r.adapter, reason: r.reason, windows: r.windows?.map((w) => [w.id, w.remainingPercent]) }, null, 1))"
```

Expected: `ok: true`、`adapter: 'opencode'`、三个窗口。

- [ ] **Step 4: 跑全部测试**

```powershell
cd C:\Users\chenh\Documents\MiniMax\mcode-usage-viewer\plugin\server
node --test stats.test.mjs providers.test.mjs app-config.test.mjs config.test.mjs server.test.mjs
```

Expected: 全绿。

- [ ] **Step 5: 提交**

```powershell
git add README.md
git commit -m "docs: list the eleven providers the hud can query"
```

---

## 验收（第二段结束时应全部成立）

1. 本机 `zhipu-ai-coding-plan`（`open.bigmodel.cn`）**不改名、不改配置**就能出 5 小时 / 周窗口；鉴权头是裸 Key。
2. `api.z.ai` 走 Bearer；同一个 adapter 两种形态，401 时各换一次。
3. MiniMax 先试 `openplatform/coding_plan/remains`，404 再试 `token_plan/remains`，成功的那条被记住。
4. Kimi 新老两套字段都能出窗口；MiMo 认不出形态时返回 `parse`，状态条整块隐藏。
5. 六个余额型 provider 各出一条金额；OpenRouter 零授信返回 `parse`，不显示负数。
6. `provider_quota` 的每个结果都带 `kind` 与 `adapter`；`no-provider` 的 `kind` 是 `null`。
7. 任何 Key 都只发往该 provider 的常量域名；`baseURL` 不参与请求。
