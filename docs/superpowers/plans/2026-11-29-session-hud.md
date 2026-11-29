# 会话状态条（session-hud）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 MiniMax Code 本地会话的输入框上方加一行插件状态条，显示本会话的缓存命中率、综合 t/s、累计输入/输出，以及 MiniMax 套餐的 5 小时/周剩余额度。

**Architecture:** 一个插件包，两部分：`hooks/` 负责绘制与接线（纯读取 `ctx.state`，不碰文件与网络）；`server/hud.mjs` 是一个 stdio MCP server（纯 Node、零依赖），负责读本地 SQLite 的逐轮 `usage` 与调用额度接口。两者之间只有 JSON。

**Tech Stack:** MiniMax Code 插件扩展（`@minimax/mcode-plugin-extension`）、Node ≥ 22.5（`node:sqlite`）、`node --test`、Windows PowerShell 5.1。

**设计依据：** `docs/superpowers/specs/2026-11-29-session-hud-design.md`

## Global Constraints

- 插件包**没有 `package.json`、没有任何第三方依赖**；只允许 import 包内文件与 `@minimax/mcode-plugin-extension`（含 `/ui`、`/jsx-runtime`、`/testing`）。
- 状态条：**最多两行、最多三个按钮、只用 `sm` 文本、禁止实心彩色按钮**；状态只能用 `Tag` 的 `tone` 表达，不许给 `Text` 上色。
- **绘图必须纯读**：只读 `ctx.state` / `ctx.store`，禁止在 `ui.render` 里调用 `ctx.mcp.call` 或写 state。
- 每个 `above-prompt` 图层必须把 `await next()` 作为最后一个子节点。
- MCP server 是**纯 stdio JSON-RPC**：stdin/stdout 一行一条消息，日志只能走 stderr。
- 数据库**只读**：绝不写、不加写锁。优先 `new DatabaseSync(path, { readOnly: true })`，失败再复制三件套快照。
- 订阅 Key **不回显、不进日志、不进 `ctx.state`、不进会话正文**；只回 `hasKey` 与末四位。
- 口径必须与 `mcode-usage-monitor` 看板一致：`hitRate = cacheRead / (cacheRead + input)`，`input > 0` 时封顶 99.99；`tps = Σoutput / (Σrequest_duration_ms / 1000)`（含 prefill）。
- 所有文件路径相对 `PLUGIN_ROOT`，其值在 Task 1 末尾确定。
- 本机是 Windows PowerShell 5.1：**不支持 `&&` 和 `||`**，多命令分写；`$ErrorActionPreference = 'Stop'`。

## File Structure

| 文件 | 职责 |
| --- | --- |
| `PLUGIN_ROOT/.minimax-plugin/plugin.json` | 清单：`hooks` + `mcpServers` |
| `PLUGIN_ROOT/hooks/hooks.json` | 模块入口（init 已生成） |
| `PLUGIN_ROOT/hooks/state.ts` | `defineState`：`hud` 快照 + `keyInput` |
| `PLUGIN_ROOT/hooks/format.ts` | 纯函数：数字格式化、命中率阈值、额度标签 |
| `PLUGIN_ROOT/hooks/register.tsx` | 状态条层、详情页、接线（turn.complete / clock） |
| `PLUGIN_ROOT/hooks/register.test.tsx` | 状态条渲染与阈值测试 |
| `PLUGIN_ROOT/server/stats.mjs` | SQL + 聚合 + 只读打开（纯函数，可单测） |
| `PLUGIN_ROOT/server/stats.test.mjs` | `node --test`：求和、去重、封顶、降级 |
| `PLUGIN_ROOT/server/quota.mjs` | 额度接口解析与请求（纯函数，可注入 fetch） |
| `PLUGIN_ROOT/server/quota.test.mjs` | `node --test`：正常、401、网络、业务错误 |
| `PLUGIN_ROOT/server/config.mjs` | 读写在 `<dataDir>/v2/plugin-data/session-hud/config.json` |
| `PLUGIN_ROOT/hud.mcp.json` | MCP server 声明（放包根：这样 `./server/hud-server.mjs` 按声明目录解析和按包根解析都成立） |
| `PLUGIN_ROOT/server/hud-server.mjs` | stdio JSON-RPC，暴露 4 个工具 |
| `PLUGIN_ROOT/server/server.test.mjs` | 端到端：spawn 真实进程走完整握手 |
| `PLUGIN_ROOT/server/probe-quota.mjs` | 一次性探针：打印额度接口原始响应 |

---

### Task 1: 项目骨架与插件加载

**Files:**
- Create: `.gitignore`
- Create: `PLUGIN_ROOT/`（由 `extension init` 的产物复制而来）

**Interfaces:**
- Produces: `PLUGIN_ROOT` 的绝对路径，后续所有任务用它定位文件；一个已被 preview 成功加载的空壳插件。

- [ ] **Step 1: 初始化 git 仓库**

```powershell
$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\chenh\Documents\MiniMax\mcode-context-viewer'
git init
```

- [ ] **Step 2: 写 .gitignore**

```
plugin/.minimax-plugin/types/
node_modules/
*.log
```

- [ ] **Step 3: 用 init 生成插件包**

调用工具（不是 shell 命令）：

```
extension { "action": "init", "pluginId": "session-hud", "title": "会话状态" }
```

记下返回的 `packagePath`，形如 `...\plugins\dev\session-hud`。

- [ ] **Step 4: 复制到工作区**

```powershell
$ErrorActionPreference = 'Stop'
$pkg = '<上一步返回的 packagePath>'
Copy-Item -Recurse -Force $pkg 'C:\Users\chenh\Documents\MiniMax\mcode-context-viewer\plugin'
Get-ChildItem 'C:\Users\chenh\Documents\MiniMax\mcode-context-viewer\plugin' -Force
```

Expected: 看到 `.minimax-plugin`、`hooks` 两个目录。

- [ ] **Step 5: 确认 PLUGIN_ROOT 并验证能被加载**

```
extension { "action": "preview", "pluginId": "session-hud", "sourcePath": "C:\\Users\\chenh\\Documents\\MiniMax\\mcode-context-viewer\\plugin" }
```

Expected: 出现一次权限卡片，用户允许后，输入框上方出现 init 自带的 Counter 按钮。

**若 preview 拒绝这个复制过来的目录：停止，不要继续后面的任务**，把错误码贴给用户，先解决路径/清单问题。

- [ ] **Step 6: 提交**

```powershell
$ErrorActionPreference = 'Stop'
git add -A
git commit -m "chore: scaffold session-hud plugin package"
```

---

### Task 2: 取数后端 stats.mjs

**Files:**
- Create: `PLUGIN_ROOT/server/stats.mjs`
- Test: `PLUGIN_ROOT/server/stats.test.mjs`

**Interfaces:**
- Produces:
  - `resolveDataDir(env = process.env): string`
  - `resolveDbPath(env = process.env): string`
  - `pctHitRate(cacheRead: number, input: number): number`
  - `aggregate(rows: Array<{msg_id, inp, outp, cr, dur, ts}>): Totals`
  - `readSessionStats({ sessionId: string, dbPath?: string }): Promise<Totals>`
  - `Totals = { turns, input, cacheRead, output, hitRate, tps, durationMs, lastTurn, recent }`
  - 失败时抛出的 Error 带 `code: 'db-missing' | 'db-busy' | 'parse' | 'unsupported-runtime'`

- [ ] **Step 1: 写失败测试**

`PLUGIN_ROOT/server/stats.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { aggregate, pctHitRate, readSessionStats } from './stats.mjs';

test('aggregate sums tokens and drops duplicate msg_id keeping the last row', () => {
  const rows = [
    { msg_id: 'a', inp: 100, outp: 10, cr: 0, dur: 1000, ts: 1 },
    { msg_id: 'b', inp: 20, outp: 30, cr: 200, dur: 2000, ts: 2 },
    { msg_id: 'b', inp: 20, outp: 30, cr: 300, dur: 2000, ts: 2 },
  ];
  const t = aggregate(rows);
  assert.equal(t.turns, 2);
  assert.equal(t.input, 120);
  assert.equal(t.cacheRead, 300);
  assert.equal(t.output, 40);
  assert.equal(t.durationMs, 3000);
  assert.equal(t.tps, 13.3);
});

test('aggregate returns null tps when no duration is recorded', () => {
  const t = aggregate([{ msg_id: 'a', inp: 10, outp: 10, cr: 0, dur: null, ts: 1 }]);
  assert.equal(t.tps, null);
});

test('pctHitRate caps at 99.99 and never divides by zero', () => {
  assert.equal(pctHitRate(0, 0), 0);
  assert.equal(pctHitRate(9000, 1000), 90);
  assert.equal(pctHitRate(100000, 1), 99.99);
});

test('readSessionStats reads a real database file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hud-test-'));
  const dbPath = join(dir, 'runtime-state.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE local_runtime_message_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL, msg_id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL, data_json TEXT NOT NULL)`);
  const insert = db.prepare(
    'INSERT INTO local_runtime_message_rows (session_id, msg_id, created_at_ms, data_json) VALUES (?,?,?,?)',
  );
  insert.run('s1', 'm1', 10, JSON.stringify({ usage: { input_tokens: 100, output_tokens: 10, cache_read: 0, request_duration_ms: 1000 } }));
  insert.run('s1', 'm2', 20, JSON.stringify({ usage: { input_tokens: 20, output_tokens: 30, cache_read: 300, request_duration_ms: 2000 } }));
  insert.run('s2', 'm3', 30, JSON.stringify({ usage: { input_tokens: 999, output_tokens: 999, cache_read: 0, request_duration_ms: 999 } }));
  db.close();

  const t = await readSessionStats({ sessionId: 's1', dbPath });
  assert.equal(t.turns, 2);
  assert.equal(t.input, 120);
  assert.equal(t.cacheRead, 300);
  assert.equal(t.output, 40);
  rmSync(dir, { recursive: true, force: true });
});

test('readSessionStats reports a missing database with a stable code', async () => {
  await assert.rejects(
    () => readSessionStats({ sessionId: 's1', dbPath: join(tmpdir(), 'definitely-missing.sqlite') }),
    (err) => err.code === 'db-missing',
  );
});
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\chenh\Documents\MiniMax\mcode-context-viewer\plugin'
node --test server/stats.test.mjs
```

Expected: FAIL，`Cannot find module .../stats.mjs`。

- [ ] **Step 3: 实现 stats.mjs**

`PLUGIN_ROOT/server/stats.mjs`：

```js
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const SQL = `
SELECT m.msg_id AS msg_id,
       json_extract(m.data_json,'$.usage.input_tokens')        AS inp,
       json_extract(m.data_json,'$.usage.output_tokens')       AS outp,
       json_extract(m.data_json,'$.usage.cache_read')          AS cr,
       json_extract(m.data_json,'$.usage.request_duration_ms') AS dur,
       m.created_at_ms AS ts
FROM local_runtime_message_rows m
WHERE m.session_id = ?
  AND json_extract(m.data_json,'$.usage') IS NOT NULL
ORDER BY m.id`;

export function resolveDataDir(env = process.env) {
  return env.MINIMAX_DATA_DIR || join(homedir(), '.minimax');
}

export function resolveDbPath(env = process.env) {
  return join(resolveDataDir(env), 'v2', 'sqlite', 'runtime-state.sqlite');
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;

export function pctHitRate(cacheRead, input) {
  const total = cacheRead + input;
  if (!total) return 0;
  let v = (cacheRead / total) * 100;
  if (input > 0 && v >= 99.99) v = 99.99;
  return round2(v);
}

export function aggregate(rows) {
  const byMsg = new Map();
  for (const row of rows) byMsg.set(row.msg_id, row);

  const turns = [...byMsg.values()]
    .map((row) => {
      const dur = num(row.dur);
      return {
        atMs: num(row.ts),
        input: num(row.inp),
        cacheRead: num(row.cr),
        output: num(row.outp),
        dur,
        tps: dur > 0 ? round1(num(row.outp) / (dur / 1000)) : null,
      };
    })
    .sort((a, b) => a.atMs - b.atMs);

  const sum = (key) => turns.reduce((n, t) => n + t[key], 0);
  const input = sum('input');
  const cacheRead = sum('cacheRead');
  const output = sum('output');
  const durationMs = sum('dur');
  const recent = turns
    .slice(-5)
    .reverse()
    .map(({ atMs, input, cacheRead, output, tps }) => ({ atMs, input, cacheRead, output, tps }));

  return {
    turns: turns.length,
    input,
    cacheRead,
    output,
    hitRate: pctHitRate(cacheRead, input),
    tps: durationMs > 0 ? round1(output / (durationMs / 1000)) : null,
    durationMs,
    lastTurn: recent[0] ?? null,
    recent,
  };
}

function typed(code, cause) {
  const error = new Error(code);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

function readFromSnapshot(DatabaseSync, sessionId, dbPath) {
  const dir = mkdtempSync(join(tmpdir(), 'session-hud-'));
  try {
    const snap = join(dir, 'snap.sqlite');
    copyFileSync(dbPath, snap);
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(dbPath + suffix)) copyFileSync(dbPath + suffix, snap + suffix);
    }
    const db = new DatabaseSync(snap);
    const rows = db.prepare(SQL).all(sessionId);
    db.close();
    return aggregate(rows);
  } catch (error) {
    throw typed('db-busy', error);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function readSessionStats({ sessionId, dbPath = resolveDbPath() }) {
  if (!sessionId) throw typed('parse');
  if (!existsSync(dbPath)) throw typed('db-missing');

  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch (error) {
    throw typed('unsupported-runtime', error);
  }

  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare(SQL).all(sessionId);
    db.close();
    return aggregate(rows);
  } catch {
    return readFromSnapshot(DatabaseSync, sessionId, dbPath);
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

```powershell
$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\chenh\Documents\MiniMax\mcode-context-viewer\plugin'
node --test server/stats.test.mjs
```

Expected: PASS，5 个测试全绿。

- [ ] **Step 5: 对真实库冒烟**

```powershell
$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\chenh\Documents\MiniMax\mcode-context-viewer\plugin'
node -e "import('./server/stats.mjs').then(async (m) => { const r = await m.readSessionStats({ sessionId: 'mvs_8733fbf682684937b66dd0f0ec4c55d8' }); console.log(JSON.stringify(r, null, 2)); })"
```

Expected: 打印出 turns / input / cacheRead / output / hitRate / tps，数值与看板同一会话的口径一致。

- [ ] **Step 6: 提交**

```powershell
$ErrorActionPreference = 'Stop'
git add -A
git commit -m "feat: add session usage collector with hit-rate and throughput"
```

---

### Task 3: MCP server 骨架与 session_stats

**Files:**
- Create: `PLUGIN_ROOT/hud.mcp.json`
- Create: `PLUGIN_ROOT/server/hud-server.mjs`
- Modify: `PLUGIN_ROOT/.minimax-plugin/plugin.json`
- Test: `PLUGIN_ROOT/server/server.test.mjs`

**Interfaces:**
- Consumes: `readSessionStats` from `./stats.mjs`。
- Produces: stdio MCP server，`tools/list` 至少含 `session_stats`；`tools/call` 返回单个 text content，正文是一行 JSON `{ ok: true, sessionId, ...Totals }` 或 `{ ok: false, reason }`。

- [ ] **Step 1: 写端到端失败测试**

`PLUGIN_ROOT/server/server.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const SERVER_DIR = fileURLToPath(new URL('.', import.meta.url));

function makeDataDir() {
  const root = mkdtempSync(join(tmpdir(), 'hud-data-'));
  mkdirSync(join(root, 'v2', 'sqlite'), { recursive: true });
  const dbPath = join(root, 'v2', 'sqlite', 'runtime-state.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE local_runtime_message_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL, msg_id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL, data_json TEXT NOT NULL)`);
  db.prepare('INSERT INTO local_runtime_message_rows (session_id, msg_id, created_at_ms, data_json) VALUES (?,?,?,?)')
    .run('mvs_test', 'm1', 10, JSON.stringify({ usage: { input_tokens: 100, output_tokens: 10, cache_read: 900, request_duration_ms: 1000 } }));
  db.close();
  return root;
}

function handshake(env, messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['hud-server.mjs'], { cwd: SERVER_DIR, env: { ...process.env, ...env } });
    const replies = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('server timed out'));
    }, 8000);
    createInterface({ input: child.stdout }).on('line', (line) => {
      replies.push(JSON.parse(line));
      if (replies.length >= messages.length) {
        clearTimeout(timer);
        child.kill();
        resolve(replies);
      }
    });
    for (const message of messages) child.stdin.write(JSON.stringify(message) + '\n');
  });
}

test('answers initialize, lists tools and returns session stats', async () => {
  const dataDir = makeDataDir();
  try {
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'session_stats', arguments: { sessionId: 'mvs_test' } } },
    ]);

    assert.equal(replies[0].result.serverInfo.name, 'hud');
    const names = replies[1].result.tools.map((tool) => tool.name);
    assert.ok(names.includes('session_stats'));

    const payload = JSON.parse(replies[2].result.content[0].text);
    assert.equal(payload.ok, true);
    assert.equal(payload.turns, 1);
    assert.equal(payload.input, 100);
    assert.equal(payload.cacheRead, 900);
    assert.equal(payload.hitRate, 90);
    assert.equal(payload.tps, 10);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('reports a missing database instead of crashing', async () => {
  const replies = await handshake({ MINIMAX_DATA_DIR: join(tmpdir(), 'hud-no-such-dir') }, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'session_stats', arguments: { sessionId: 'mvs_test' } } },
  ]);
  const payload = JSON.parse(replies[1].result.content[0].text);
  assert.equal(payload.ok, false);
  assert.equal(payload.reason, 'db-missing');
});
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\chenh\Documents\MiniMax\mcode-context-viewer\plugin'
node --test server/server.test.mjs
```

Expected: FAIL，错误指向 `hud-server.mjs` 不存在或进程立刻退出。

- [ ] **Step 3: 实现 hud-server.mjs（只含 session_stats）**

`PLUGIN_ROOT/server/hud-server.mjs`：

```js
import { createInterface } from 'node:readline';

import { readSessionStats } from './stats.mjs';

const TOOLS = [
  {
    name: 'session_stats',
    description: 'Token totals, cache hit rate and throughput for one MiniMax Code session.',
    inputSchema: {
      type: 'object',
      properties: { sessionId: { type: 'string' } },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
];

const text = (payload) => ({ content: [{ type: 'text', text: JSON.stringify(payload) }] });

async function callTool(name, args) {
  if (name === 'session_stats') {
    const sessionId = typeof args?.sessionId === 'string' ? args.sessionId : '';
    try {
      const stats = await readSessionStats({ sessionId });
      return text({ ok: true, sessionId, ...stats });
    } catch (error) {
      return text({ ok: false, reason: error?.code ?? 'parse' });
    }
  }
  return { ...text({ ok: false, reason: 'unknown-tool' }), isError: true };
}

function answer(method, params) {
  if (method === 'initialize') {
    return {
      protocolVersion: params?.protocolVersion ?? '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'hud', version: '0.1.0' },
    };
  }
  if (method === 'tools/list') return { tools: TOOLS };
  if (method === 'tools/call') return callTool(params?.name, params?.arguments);
  return undefined;
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })}\n`);
    return;
  }
  if (request.id === undefined) return;
  let result;
  try {
    result = await answer(request.method, request.params);
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: String(error?.message ?? error) } })}\n`);
    return;
  }
  const reply = result === undefined
    ? { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: `Unknown method ${request.method}` } }
    : { jsonrpc: '2.0', id: request.id, result };
  process.stdout.write(`${JSON.stringify(reply)}\n`);
});
```

- [ ] **Step 4: 写 MCP 声明并挂进清单**

`PLUGIN_ROOT/hud.mcp.json`（放在包根，args 指向 `./server/hud-server.mjs`）：

```json
{
  "schemaVersion": 1,
  "mcpServers": {
    "hud": {
      "type": "stdio",
      "command": "node",
      "args": ["./hud-server.mjs"],
      "env": { "NODE_NO_WARNINGS": "1" },
      "description": "Session usage and plan quota for the status band.",
      "timeout": 20000
    }
  }
}
```

把 `PLUGIN_ROOT/.minimax-plugin/plugin.json` 的 `"mcpServers"` 改成：

```json
  "mcpServers": ["hud.mcp.json"],
```

- [ ] **Step 5: 跑测试确认通过**

```powershell
$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\chenh\Documents\MiniMax\mcode-context-viewer\plugin'
node --test server/server.test.mjs
```

Expected: PASS，2 个测试。

- [ ] **Step 6: 重新 preview 并确认服务注册**

```
extension { "action": "inspect", "pluginId": "session-hud" }
```

Expected: `source` 里能看到 `hud` 这个 MCP server，且没有诊断错误。

- [ ] **Step 7: 提交**

```powershell
$ErrorActionPreference = 'Stop'
git add -A
git commit -m "feat: expose session_stats over a bundled stdio MCP server"
```

---

### Task 4: 额度后端与配置存储

**Files:**
- Create: `PLUGIN_ROOT/server/quota.mjs`
- Create: `PLUGIN_ROOT/server/config.mjs`
- Create: `PLUGIN_ROOT/server/quota.test.mjs`
- Create: `PLUGIN_ROOT/server/config.test.mjs`
- Create: `PLUGIN_ROOT/server/probe-quota.mjs`
- Modify: `PLUGIN_ROOT/server/hud-server.mjs`

**Interfaces:**
- Produces:
  - `parseQuota(payload): { fiveHour: {remainingPercent, resetAtMs}, weekly: {remainingPercent, resetAtMs} }`
  - `fetchQuota({ key, region, fetchImpl?, now? }): Promise<{ok:true, fiveHour, weekly, fetchedAtMs, endpoint} | {ok:false, reason}>`
  - `readConfig(env?) → { subscriptionKey, region }`、`writeConfig(next, env?) → next`、`keyHint(key) → string`
  - MCP 工具：`plan_quota`、`get_config`、`set_config`

- [ ] **Step 1: 写失败测试**

`PLUGIN_ROOT/server/quota.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fetchQuota, parseQuota } from './quota.mjs';

const payload = {
  model_remains: [{
    model_name: 'general',
    current_interval_total_count: 1000,
    current_interval_usage_count: 380,
    current_interval_remaining_percent: 62,
    current_weekly_total_count: 10000,
    current_weekly_usage_count: 1700,
    current_weekly_remaining_percent: 83,
    end_time: 1795960000000,
    weekly_end_time: 1796400000000,
  }],
};

test('parseQuota reads percentages and reset times', () => {
  assert.deepEqual(parseQuota(payload), {
    fiveHour: { remainingPercent: 62, resetAtMs: 1795960000000 },
    weekly: { remainingPercent: 83, resetAtMs: 1796400000000 },
  });
});

test('parseQuota falls back to used/total when percentages are absent', () => {
  const bare = {
    model_remains: [{
      model_name: 'general',
      current_interval_total_count: 1000,
      current_interval_usage_count: 400,
      current_weekly_total_count: 0,
      current_weekly_usage_count: 0,
    }],
  };
  const q = parseQuota(bare);
  assert.equal(q.fiveHour.remainingPercent, 60);
  assert.equal(q.weekly.remainingPercent, null);
});

test('fetchQuota returns no-key without calling the network', async () => {
  const result = await fetchQuota({ key: '', fetchImpl: () => { throw new Error('must not fetch'); } });
  assert.deepEqual(result, { ok: false, reason: 'no-key' });
});

test('fetchQuota maps 401 to unauthorized', async () => {
  const result = await fetchQuota({
    key: 'sk-cp-x',
    fetchImpl: async () => ({ status: 401, ok: false, json: async () => ({}) }),
  });
  assert.equal(result.reason, 'unauthorized');
});

test('fetchQuota maps a thrown request to network', async () => {
  const result = await fetchQuota({
    key: 'sk-cp-x',
    fetchImpl: async () => { throw new Error('offline'); },
  });
  assert.equal(result.reason, 'network');
});

test('fetchQuota maps a business login error to unauthorized', async () => {
  const result = await fetchQuota({
    key: 'sk-cp-x',
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => ({ base_resp: { status_code: 1004, status_msg: 'login fail' } }) }),
  });
  assert.equal(result.reason, 'unauthorized');
});

test('fetchQuota returns parsed percentages on success', async () => {
  const result = await fetchQuota({
    key: 'sk-cp-x',
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => payload }),
    now: () => 42,
  });
  assert.equal(result.ok, true);
  assert.equal(result.fiveHour.remainingPercent, 62);
  assert.equal(result.fetchedAtMs, 42);
});
```

`PLUGIN_ROOT/server/config.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { configPath, keyHint, readConfig, writeConfig } from './config.mjs';

test('writes and reads the key, and never returns it through keyHint', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hud-config-'));
  const env = { MINIMAX_DATA_DIR: dir };
  try {
    assert.deepEqual(readConfig(env), { subscriptionKey: '', region: 'cn' });
    writeConfig({ subscriptionKey: 'sk-cp-1234567890abcd', region: 'global' }, env);
    assert.deepEqual(readConfig(env), { subscriptionKey: 'sk-cp-1234567890abcd', region: 'global' });
    assert.equal(keyHint('sk-cp-1234567890abcd'), 'sk-cp-…abcd');
    assert.ok(configPath(env).endsWith(join('v2', 'plugin-data', 'session-hud', 'config.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\chenh\Documents\MiniMax\mcode-context-viewer\plugin'
node --test server/quota.test.mjs server/config.test.mjs
```

Expected: FAIL，两个模块都不存在。

- [ ] **Step 3: 实现 config.mjs**

`PLUGIN_ROOT/server/config.mjs`：

```js
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { resolveDataDir } from './stats.mjs';

const EMPTY = { subscriptionKey: '', region: 'cn' };

export function configPath(env = process.env) {
  return join(resolveDataDir(env), 'v2', 'plugin-data', 'session-hud', 'config.json');
}

export function readConfig(env = process.env) {
  const path = configPath(env);
  if (!existsSync(path)) return { ...EMPTY };
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    return {
      subscriptionKey: typeof raw.subscriptionKey === 'string' ? raw.subscriptionKey : '',
      region: raw.region === 'global' ? 'global' : 'cn',
    };
  } catch {
    return { ...EMPTY };
  }
}

export function writeConfig(next, env = process.env) {
  const path = configPath(env);
  mkdirSync(dirname(path), { recursive: true });
  const value = {
    subscriptionKey: typeof next.subscriptionKey === 'string' ? next.subscriptionKey.trim() : '',
    region: next.region === 'global' ? 'global' : 'cn',
  };
  writeFileSync(path, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows 上 chmod 近似无效，忽略。
  }
  return value;
}

export function keyHint(key) {
  if (!key) return '';
  if (key.length <= 8) return '…';
  return `${key.slice(0, 6)}…${key.slice(-4)}`;
}
```

- [ ] **Step 4: 实现 quota.mjs**

`PLUGIN_ROOT/server/quota.mjs`：

```js
export const ENDPOINTS = {
  cn: 'https://api.minimaxi.com/v1/token_plan/remains',
  global: 'https://api.minimax.io/v1/token_plan/remains',
};

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function pickNode(payload) {
  const list = payload?.model_remains ?? payload?.data?.model_remains;
  if (Array.isArray(list) && list.length) {
    return list.find((item) => num(item.current_interval_total_count) !== null) ?? list[0];
  }
  return payload?.data ?? payload ?? {};
}

function pick(node, ...keys) {
  for (const key of keys) {
    const value = num(node[key]);
    if (value !== null) return value;
  }
  return null;
}

function percent(remaining, total, used) {
  if (remaining !== null) return Math.round(remaining);
  if (total !== null && total > 0 && used !== null) return Math.round(((total - used) / total) * 100);
  return null;
}

export function parseQuota(payload) {
  const node = pickNode(payload);
  return {
    fiveHour: {
      remainingPercent: percent(
        pick(node, 'current_interval_remaining_percent'),
        pick(node, 'current_interval_total_count'),
        pick(node, 'current_interval_usage_count'),
      ),
      resetAtMs: pick(node, 'end_time', 'current_interval_end_time'),
    },
    weekly: {
      remainingPercent: percent(
        pick(node, 'current_weekly_remaining_percent'),
        pick(node, 'current_weekly_total_count'),
        pick(node, 'current_weekly_usage_count'),
      ),
      resetAtMs: pick(node, 'weekly_end_time'),
    },
  };
}

export async function fetchQuota({ key, region = 'cn', fetchImpl = fetch, now = () => Date.now() }) {
  if (!key) return { ok: false, reason: 'no-key' };
  const url = ENDPOINTS[region] ?? ENDPOINTS.cn;

  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    });
  } catch {
    return { ok: false, reason: 'network' };
  }

  if (response.status === 401 || response.status === 403) return { ok: false, reason: 'unauthorized' };
  if (!response.ok) return { ok: false, reason: 'network' };

  let payload;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, reason: 'parse' };
  }

  const statusCode = num(payload?.base_resp?.status_code);
  if (statusCode !== null && statusCode !== 0) {
    const message = String(payload?.base_resp?.status_msg ?? '');
    return { ok: false, reason: /login|auth|key|secret/i.test(message) ? 'unauthorized' : 'parse' };
  }

  const quota = parseQuota(payload);
  if (quota.fiveHour.remainingPercent === null && quota.weekly.remainingPercent === null) {
    return { ok: false, reason: 'parse' };
  }
  return { ok: true, ...quota, fetchedAtMs: now(), endpoint: region };
}
```

- [ ] **Step 5: 写一次性探针**

`PLUGIN_ROOT/server/probe-quota.mjs`：

```js
import { ENDPOINTS } from './quota.mjs';

const key = process.argv[2];
const region = process.argv[3] === 'global' ? 'global' : 'cn';
if (!key) {
  console.error('usage: node probe-quota.mjs <subscription-key> [cn|global]');
  process.exit(1);
}

const response = await fetch(ENDPOINTS[region], {
  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
});
console.log(`status: ${response.status}`);
console.log(await response.text());
```

- [ ] **Step 6: 用真实 Key 探一次（需要用户提供）**

问用户要一个 `sk-cp-…` 订阅 Key，然后：

```powershell
$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\chenh\Documents\MiniMax\mcode-context-viewer\plugin'
node server/probe-quota.mjs '<key>'
```

Expected: `status: 200` 加一段 JSON。**把原始 JSON 与 `parseQuota` 的断言对照**：字段名对不上就改 `parseQuota`，改完重跑 Step 2 的测试。若用户暂时给不了 Key，跳过这一步并在提交信息里注明「额度字段未实测」。

- [ ] **Step 7: 把三个工具接进 hud-server.mjs**

在 `PLUGIN_ROOT/server/hud-server.mjs` 顶部加入：

```js
import { keyHint, readConfig, writeConfig } from './config.mjs';
import { fetchQuota } from './quota.mjs';
```

`TOOLS` 数组追加：

```js
  {
    name: 'plan_quota',
    description: "Remaining MiniMax plan quota for the 5-hour and weekly windows.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_config',
    description: 'Whether a subscription key is configured, plus a masked hint.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_config',
    description: 'Store the MiniMax subscription key used for quota lookups.',
    inputSchema: {
      type: 'object',
      properties: { subscriptionKey: { type: 'string' }, region: { type: 'string', enum: ['cn', 'global'] } },
      additionalProperties: false,
    },
  },
```

`callTool` 里追加三个分支：

```js
  if (name === 'plan_quota') {
    const config = readConfig();
    return text(await fetchQuota({ key: config.subscriptionKey, region: config.region }));
  }
  if (name === 'get_config') {
    const config = readConfig();
    return text({ ok: true, hasKey: Boolean(config.subscriptionKey), keyHint: keyHint(config.subscriptionKey), region: config.region });
  }
  if (name === 'set_config') {
    const next = writeConfig({
      subscriptionKey: typeof args?.subscriptionKey === 'string' ? args.subscriptionKey : '',
      region: args?.region === 'global' ? 'global' : 'cn',
    });
    return text({ ok: true, hasKey: Boolean(next.subscriptionKey), keyHint: keyHint(next.subscriptionKey), region: next.region });
  }
```

- [ ] **Step 8: 跑全部后端测试**

```powershell
$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\chenh\Documents\MiniMax\mcode-context-viewer\plugin'
node --test server/
```

Expected: PASS，四个测试文件全绿。

- [ ] **Step 9: 提交**

```powershell
$ErrorActionPreference = 'Stop'
git add -A
git commit -m "feat: add plan quota lookup and subscription key storage"
```

---

### Task 5: 状态条与接线

**Files:**
- Create: `PLUGIN_ROOT/hooks/format.ts`
- Modify: `PLUGIN_ROOT/hooks/state.ts`
- Modify: `PLUGIN_ROOT/hooks/register.tsx`
- Test: `PLUGIN_ROOT/hooks/register.test.tsx`

**Interfaces:**
- Consumes: 四个 MCP 工具。
- Produces: `state.hud = { status, totals, quota, note }`、`state.keyInput = string`；`hitTone(hitRate)`、`formatCount(n)`、`formatTps(n)`、`quotaLabel(quota)`。

- [ ] **Step 1: 写失败测试**

`PLUGIN_ROOT/hooks/register.test.tsx`：

```tsx
import { expect, find, mount, test } from '@minimax/mcode-plugin-extension/testing';

import { formatCount, formatTps, hitTone } from './format';
import { register } from './register';

const totals = {
  turns: 3,
  input: 1000,
  cacheRead: 9000,
  output: 200,
  hitRate: 90,
  tps: 18.2,
  durationMs: 11000,
  lastTurn: null,
  recent: [],
};

const quota = {
  ok: true,
  fiveHour: { remainingPercent: 62, resetAtMs: 1795960000000 },
  weekly: { remainingPercent: 83, resetAtMs: 1796400000000 },
  fetchedAtMs: 1,
  endpoint: 'cn',
};

test('idle keeps the detail button and hides every number', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'idle', totals: null, quota: null, note: '' } },
  });
  expect(find(site, { label: '详情' })).toBeDefined();
  expect(find(site, { text: /缓存/ })).toBeUndefined();
});

test('ok renders hit rate, throughput and totals', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'ok', totals, quota, note: '' } },
  });
  expect(find(site, { text: '缓存 90%' })).toBeDefined();
  expect(find(site, { text: '18.2 t/s' })).toBeDefined();
  expect(find(site, { text: '入 10.0k · 出 200' })).toBeDefined();
  expect(find(site, { text: '5h 62% · 周 83%' })).toBeDefined();
});

test('no key hides the quota tag entirely', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'ok', totals, quota: { ok: false, reason: 'no-key' }, note: '' } },
  });
  expect(find(site, { text: /5h / })).toBeUndefined();
  expect(find(site, { text: '缓存 90%' })).toBeDefined();
});

test('stale keeps the numbers and adds a marker', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'stale', totals, quota, note: 'db-busy' } },
  });
  expect(find(site, { text: '缓存 90%' })).toBeDefined();
  expect(find(site, { text: '过期' })).toBeDefined();
});

test('failed shows a placeholder and the detail button', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'failed', totals: null, quota: null, note: 'db-missing' } },
  });
  expect(find(site, { text: '—' })).toBeDefined();
  expect(find(site, { label: '详情' })).toBeDefined();
});

test('format helpers follow the spec', () => {
  expect(formatCount(980)).toBe('980');
  expect(formatCount(10_000)).toBe('10.0k');
  expect(formatCount(1_240_000)).toBe('1.24M');
  expect(formatTps(null)).toBe('—');
  expect(formatTps(18.24)).toBe('18.2 t/s');
  expect(hitTone(20)).toBe('warning');
  expect(hitTone(80)).toBeUndefined();
});
```

- [ ] **Step 2: 跑测试确认失败**

```
extension { "action": "test", "pluginId": "session-hud" }
```

Expected: FAIL，`format.ts` 不存在或找不到「缓存 90%」。

- [ ] **Step 3: 实现 format.ts**

`PLUGIN_ROOT/hooks/format.ts`：

```ts
export function formatCount(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

export function formatTps(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(1)} t/s`;
}

export function hitTone(hitRate: number): 'warning' | undefined {
  return hitRate < 30 ? 'warning' : undefined;
}

export type QuotaView = {
  ok: boolean;
  reason?: string;
  fiveHour?: { remainingPercent: number | null; resetAtMs: number | null };
  weekly?: { remainingPercent: number | null; resetAtMs: number | null };
};

export function quotaLabel(quota: QuotaView | null): string | undefined {
  if (!quota || !quota.ok) return undefined;
  const five = quota.fiveHour?.remainingPercent;
  const week = quota.weekly?.remainingPercent;
  if (five == null && week == null) return undefined;
  const parts: string[] = [];
  if (five != null) parts.push(`5h ${Math.round(five)}%`);
  if (week != null) parts.push(`周 ${Math.round(week)}%`);
  return parts.join(' · ');
}

export function quotaNeedsWarning(quota: QuotaView | null): boolean {
  if (!quota || !quota.ok) return false;
  const values = [quota.fiveHour?.remainingPercent, quota.weekly?.remainingPercent];
  return values.some((value) => value != null && value < 10);
}
```

- [ ] **Step 4: 实现 state.ts**

`PLUGIN_ROOT/hooks/state.ts`：

```ts
import { defineState } from '@minimax/mcode-plugin-extension';

export const state = defineState({
  hud: {
    default: {
      status: 'idle',
      totals: null,
      quota: null,
      note: '',
      quotaNote: '',
    },
  },
  keyInput: { default: '' },
});

declare module '@minimax/mcode-plugin-extension' {
  interface ExtensionStateRegistry {
    readonly spec: typeof state.spec;
  }
}
```

- [ ] **Step 5: 实现 register.tsx 的状态条与接线**

`PLUGIN_ROOT/hooks/register.tsx`（详情页在 Task 6 加，这里先只做状态条）：

```tsx
import type { Register, RenderTree } from '@minimax/mcode-plugin-extension';
import { Box, Button, Tag } from '@minimax/mcode-plugin-extension/ui';

import { formatCount, formatTps, hitTone, quotaLabel, quotaNeedsWarning } from './format';

export { state } from './state';

type Totals = {
  turns: number;
  input: number;
  cacheRead: number;
  output: number;
  hitRate: number;
  tps: number | null;
  durationMs: number;
};

type HudState = {
  status: 'idle' | 'ok' | 'stale' | 'failed';
  totals: Totals | null;
  quota: any;
  note: string;
  quotaNote: string;
};

function payloadOf(result: { content: readonly { type: string; text?: string }[] }): any {
  const body = result.content.map((part) => (part.type === 'text' && part.text ? part.text : '')).join('');
  return JSON.parse(body);
}

const tag = (key: string, label: string, warning = false) =>
  warning ? Tag({ key, label, tone: 'warning' }) : Tag({ key, label });

export const register: Register = (on) => {
  const readHud = (ctx: any): HudState => ctx.state.get('hud') as HudState;

  const refreshStats = async (ctx: any) => {
    const hud = readHud(ctx);
    try {
      const data = payloadOf(await ctx.mcp.call('hud', 'session_stats', { sessionId: ctx.session.id }));
      if (data?.ok) {
        await ctx.state.set('hud', {
          ...hud,
          status: data.turns > 0 ? 'ok' : 'idle',
          totals: data,
          note: '',
        });
        return;
      }
      await ctx.state.set('hud', { ...hud, status: hud.totals ? 'stale' : 'failed', note: String(data?.reason ?? '') });
    } catch {
      await ctx.state.set('hud', { ...hud, status: hud.totals ? 'stale' : 'failed', note: 'mcp' });
    }
  };

  let quotaDelayMs = 300_000;
  let nextQuotaAt = 0;

  const refreshQuota = async (ctx: any) => {
    const hud = readHud(ctx);
    try {
      const data = payloadOf(await ctx.mcp.call('hud', 'plan_quota', {}));
      if (data?.ok) {
        quotaDelayMs = 300_000;
        await ctx.state.set('hud', { ...hud, quota: data, quotaNote: '' });
        return true;
      }
      // 保留上一次成功的额度，只记下这次的失败原因，避免数字闪成 0 或消失。
      await ctx.state.set('hud', { ...hud, quota: hud.quota, quotaNote: String(data?.reason ?? 'network') });
      if (data?.reason !== 'no-key') quotaDelayMs = Math.min(quotaDelayMs * 2, 1_800_000);
      return false;
    } catch {
      await ctx.state.set('hud', { ...hud, quota: hud.quota, quotaNote: 'network' });
      quotaDelayMs = Math.min(quotaDelayMs * 2, 1_800_000);
      return false;
    }
  };

  on('session.start', async (ctx) => {
    await refreshStats(ctx);
    await refreshQuota(ctx);
    nextQuotaAt = ctx.clock.now() + quotaDelayMs;
    ctx.clock.every(60_000, async () => {
      if (ctx.clock.now() < nextQuotaAt) return;
      await refreshQuota(ctx);
      nextQuotaAt = ctx.clock.now() + quotaDelayMs;
    });
  });

  on('turn.complete', async (ctx) => {
    await refreshStats(ctx);
  });

  on('ui.render', { site: 'above-prompt' }, async (ctx, e, next) => {
    const hud = readHud(ctx);
    const row: RenderTree[] = [];

    if ((hud.status === 'ok' || hud.status === 'stale') && hud.totals) {
      const totals = hud.totals;
      if (totals.turns > 0) {
        row.push(tag('hit', `缓存 ${Math.round(totals.hitRate)}%`, hitTone(totals.hitRate) === 'warning'));
        row.push(tag('tps', formatTps(totals.tps)));
        row.push(tag('io', `入 ${formatCount(totals.input + totals.cacheRead)} · 出 ${formatCount(totals.output)}`));
      }
      const label = quotaLabel(hud.quota);
      if (label) row.push(tag('quota', label, quotaNeedsWarning(hud.quota)));
      if (hud.status === 'stale') row.push(tag('stale', '过期'));
    } else if (hud.status === 'failed') {
      row.push(tag('none', '—'));
    }

    row.push(
      Button({
        key: 'open',
        label: '详情',
        icon: 'list',
        variant: 'plain',
        onPress: () => ctx.ui.open({ id: 'session-hud', title: '会话状态', focus: true }),
      }),
    );

    return Box({
      direction: 'column',
      gap: '1',
      children: [
        Box({ direction: 'row', wrap: true, gap: '2', align: 'center', children: row }),
        await next(),
      ],
    });
  });
};
```

注意：`HudState`、`readHud(ctx: any)` 用 `any` 是有意的 —— 跨模块共享类型需要额外文件，v1 不值得。

- [ ] **Step 6: 跑扩展测试**

```
extension { "action": "test", "pluginId": "session-hud" }
```

Expected: PASS，`hooks/register.test.tsx` 全部通过；若报 `TREE_INVALID`，检查是不是在 band 里用了 `Text` 之外的非法元素或超过两行。

- [ ] **Step 7: preview 并肉眼验收**

```
extension { "action": "preview", "pluginId": "session-hud", "sourcePath": "C:\\Users\\chenh\\Documents\\MiniMax\\mcode-context-viewer\\plugin" }
```

Expected: 本地会话输入框上方出现 `缓存 xx% · xx.x t/s · 入 … · 出 …` 与「详情」按钮；发一轮消息后数字变化；未配置 Key 时没有 `5h` 段。

- [ ] **Step 8: 提交**

```powershell
$ErrorActionPreference = 'Stop'
git add -A
git commit -m "feat: render the session status band"
```

---

### Task 6: 详情页与验收

**Files:**
- Modify: `PLUGIN_ROOT/hooks/register.tsx`
- Modify: `PLUGIN_ROOT/hooks/register.test.tsx`

**Interfaces:**
- Consumes: `state.keyInput`、MCP 工具 `set_config` / `get_config` / `plan_quota` / `session_stats`。
- Produces: `pane` id `session-hud`，含「会话用量」「套餐额度」「最近 5 轮」三组。

- [ ] **Step 1: 写失败测试**

追加到 `PLUGIN_ROOT/hooks/register.test.tsx`：

```tsx
test('pane shows session groups and the quota form when no key is set', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'session-hud',
    state: {
      hud: { status: 'ok', totals, quota: { ok: false, reason: 'no-key' }, note: '' },
      keyInput: '',
    },
  });
  expect(find(site, { text: '会话状态' })).toBeDefined();
  expect(find(site, { text: '会话用量' })).toBeDefined();
  expect(find(site, { text: '套餐额度' })).toBeDefined();
  expect(find(site, { label: '订阅 Key' })).toBeDefined();
});
```

- [ ] **Step 2: 跑测试确认失败**

```
extension { "action": "test", "pluginId": "session-hud" }
```

Expected: FAIL，找不到「订阅 Key」。

- [ ] **Step 3: 实现详情页**

在 `register.tsx` 的 `on('turn.complete', ...)` 之后追加：

```tsx
  const saveKey = async (ctx: any) => {
    const draft = String(ctx.state.get('keyInput') ?? '').trim();
    if (!draft) {
      await ctx.ui.toast('先填入订阅 Key');
      return;
    }
    try {
      const data = payloadOf(await ctx.mcp.call('hud', 'set_config', { subscriptionKey: draft, region: 'cn' }));
      if (!data?.ok) throw new Error(String(data?.reason ?? 'set_config'));
      await ctx.state.set('keyInput', '');
      await refreshQuota(ctx);
      await ctx.ui.toast('已保存，额度已刷新');
    } catch {
      await ctx.ui.toast('保存失败');
    }
  };

  on('ui.render', { site: 'pane', id: 'session-hud' }, async (ctx, e, next) => {
    const hud = readHud(ctx);
    const totals = hud.totals;
    const quota = hud.quota;

    const usageGroup = Box({
      direction: 'column',
      border: true,
      radius: 'md',
      padding: '4',
      gap: '3',
      children: [
        Text({ size: 'sm', weight: 'medium', children: '会话用量' }),
        Text({
          size: 'base',
          tone: 'secondary',
          children: totals
            ? `${totals.turns} 轮 · 入 ${formatCount(totals.input)}（缓存 ${formatCount(totals.cacheRead)}）· 出 ${formatCount(totals.output)}`
            : '还没有可用的用量数据',
        }),
        Text({
          size: 'base',
          tone: 'secondary',
          children: totals
            ? `缓存命中 ${Math.round(totals.hitRate)}% · ${formatTps(totals.tps)} · 累计 ${Math.round(totals.durationMs / 1000)}s`
            : '',
        }),
      ],
    });

    const label = quotaLabel(quota);
    const quotaGroup = Box({
      direction: 'column',
      border: true,
      radius: 'md',
      padding: '4',
      gap: '3',
      children: [
        Text({ size: 'sm', weight: 'medium', children: '套餐额度' }),
        label ? Text({ size: 'base', tone: 'secondary', children: label }) : Text({ size: 'base', tone: 'secondary', children: '未配置订阅 Key，额度不可查。' }),
        label ? Tag({ label: '已连接', tone: 'success' }) : Tag({ label: '未配置' }),
        hud.quotaNote ? Text({ size: 'sm', tone: 'secondary', children: `上次查询失败：${hud.quotaNote}` }) : Text({ size: 'sm', tone: 'secondary', children: '' }),
        Input({
          label: '订阅 Key',
          value: String(ctx.state.get('keyInput') ?? ''),
          placeholder: 'sk-cp-…',
          onInput: (value: string) => ctx.state.set('keyInput', value),
        }),
        Button({ key: 'save-key', label: '保存', icon: 'check', onPress: () => saveKey(ctx) }),
        Button({
          key: 'refresh',
          label: '刷新',
          icon: 'refresh',
          variant: 'plain',
          onPress: async () => {
            await refreshQuota(ctx);
            await refreshStats(ctx);
          },
        }),
      ],
    });

    const recentGroup = Box({
      direction: 'column',
      border: true,
      radius: 'md',
      padding: '4',
      gap: '2',
      children: [
        Text({ size: 'sm', weight: 'medium', children: '最近 5 轮' }),
        ...(totals?.recent?.length
          ? totals.recent.map((turn: any, index: number) =>
              Text({
                key: `turn-${index}`,
                size: 'sm',
                tone: 'secondary',
                children: `${formatCount(turn.input)} 入 / ${formatCount(turn.cacheRead)} 缓存 / ${formatCount(turn.output)} 出 · ${formatTps(turn.tps)}`,
              }),
            )
          : [Text({ size: 'sm', tone: 'secondary', children: '暂无记录' })]),
      ],
    });

    return Box({
      direction: 'column',
      gap: '4',
      children: [
        Text({ size: 'lg', weight: 'semibold', children: '会话状态' }),
        Text({ size: 'sm', tone: 'secondary', children: '本会话的用量与 MiniMax 套餐额度。' }),
        usageGroup,
        quotaGroup,
        recentGroup,
        await next(),
      ],
    });
  });
```

顶部 import 补 `Input`、`Text`：

```tsx
import { Box, Button, Input, Tag, Text } from '@minimax/mcode-plugin-extension/ui';
```

- [ ] **Step 4: 跑扩展测试**

```
extension { "action": "test", "pluginId": "session-hud" }
```

Expected: PASS，全部用例通过。

- [ ] **Step 5: preview 手动验收六条**

```
extension { "action": "preview", "pluginId": "session-hud", "sourcePath": "C:\\Users\\chenh\\Documents\\MiniMax\\mcode-context-viewer\\plugin" }
```

逐条确认（对应 spec 第 11 节）：

1. 输入框上方出现这一行，内置那行照常显示。
2. 同一会话的数字与看板 `api.py --range all --sessions <当前 id>` 一致（t/s 允许 0.1 差）。
3. 未配置 Key 时没有 `5h` 段，也没有报错。
4. 详情页填入真实 `sk-cp-` Key 后额度立刻出现；重开一个会话后仍在。
5. 把 `<dataDir>/v2/sqlite/runtime-state.sqlite` 临时改名：band 不崩，**已跑过的会话保留上次数值并出现「过期」**（不是变成 `—`）；改回来发一轮消息即恢复。
6. 窗口拖窄，band 换行到第二行但不出现横向裁切。

- [ ] **Step 6: 提交**

```powershell
$ErrorActionPreference = 'Stop'
git add -A
git commit -m "feat: add the session detail pane with quota setup"
```

- [ ] **Step 7: 询问是否安装**

preview 通过后，用一句话问用户是否安装到 `C:\Users\chenh\.minimax\plugins\session-hud\`（复制时排除 `.minimax-plugin/types/`）。**用户同意前不要复制。**

---

## Self-Review

**1. Spec coverage**

| spec 小节 | 覆盖任务 |
| --- | --- |
| 2 目标 1（状态条四个数字） | Task 5 |
| 2 目标 2（详情页三组） | Task 6 |
| 2 目标 3（与看板口径一致） | Task 2（公式）+ Task 6 Step 5 第 2 条（比对） |
| 3 平台约束 | Global Constraints |
| 4 架构三件套 | Task 1 / 3 / 5 |
| 5.1 session_stats | Task 2 + Task 3 |
| 5.2 plan_quota | Task 4 |
| 5.3 get_config / set_config + Key 安全 | Task 4 |
| 6.1 状态条与四态 | Task 5 |
| 6.2 详情页 | Task 6 |
| 7 刷新与退避 | Task 5 Step 5（clock + 退避） |
| 8 错误与降级 | Task 2（错误码）+ Task 5（stale/failed 绘制） |
| 9 安全 | Global Constraints + Task 4（不回显、0600） |
| 10 测试 | Task 2 / 3 / 4 / 5 / 6 |
| 11 验收 1-6 | Task 6 Step 5 |
| 12 未验证项 | Task 4 Step 6（真实 Key 探针）、Task 1 Step 5（preview 门禁） |

**2. Placeholder scan**

无 TBD / TODO / 「类似上文」。所有代码步骤都给了可直接粘贴的实现。

**3. Type consistency**

- `Totals` 在 Task 2（JS 对象）、Task 3（JSON 穿透）、Task 5（TS 类型）三处字段名一致：`turns / input / cacheRead / output / hitRate / tps / durationMs / lastTurn / recent`。
- `recent[]` 元素字段在 Task 2 定义，Task 5 的测试数据与 Task 6 的渲染都按 `{ atMs, input, cacheRead, output, tps }` 使用。
- 额度对象统一为 `{ ok, fiveHour: { remainingPercent, resetAtMs }, weekly: {...}, fetchedAtMs, endpoint }`；失败统一 `{ ok:false, reason }`。
- 错误码 `db-missing / db-busy / parse / unsupported-runtime / no-key / unauthorized / network` 在 Task 2、4、5 三处一致。
