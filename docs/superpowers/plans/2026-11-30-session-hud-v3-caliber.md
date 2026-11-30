# 会话状态条 v3 第一段：口径修正、上下文、子代理、两行状态条——实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把会话统计的口径改对（轮次与调用分离、decode 生成速度），把子代理用量并进会话树，把上下文占用接进状态条与详情页，并把状态条改成显式两行。

> 2026-11-30 追记：本计划执行完后，用户要求状态条改回**单行**，顺序为「上下文 → 生成速度 → 入出 → 缓存 → 额度窗口 → 详情」，并以设计文档 v3-4 为准；Task 5 的代码块是当时的两行版本，保留作历史记录，不再代表现状。

**Architecture:** 数据层仍是唯一的取数口 `server/stats.mjs`：一条递归 CTE 把 `session_kind='task'` 的子会话展开成会话树，一次查询取回全部 assistant 消息，在 JS 里按 `session_id` 分组（main / sub）并计算两套 tps。前端只消费结构化数字：`hooks/hud.ts` 定义形状，`hooks/format.ts` 放纯格式化与阈值，`hooks/register.tsx` 只负责把 state 画成两层 `Box`。

**Tech Stack:** 零依赖 Node（`node:sqlite`、`node:test`）、TypeScript/TSX 由宿主编译（`@minimax/mcode-plugin-extension` 为虚拟模块）、宿主测试工具 `mount/find/press`。

## Global Constraints

- 零第三方依赖：只允许 Node 内置模块；前端只允许 `@minimax/mcode-plugin-extension` 及其 `/ui`、`/testing`。
- `ctx` 只能以 `ctx.<domain>.<method>(…)` 的完整形式出现在钩子体内；不能解构、别名、传参或存进变量。宿主静态扫描不通过会拒绝整个包。
- 绘图是纯读：只能读 `ctx.state.*` 与 `ctx.clock.now()`；任何 MCP 调用与 state 写入都必须发生在钩子/回调里。
- 状态条：最多两行、最多三个按钮、只用 `sm` 文本、不给 `Text` 上色，状态一律用 `Tag` 的 tone 表达。
- 数据库只读：`new DatabaseSync(path, { readOnly: true })`，失败才复制 `.sqlite`/`-wal`/`-shm` 快照；任何情况下不写主库、不加写锁。
- 数值口径：`tpsGen = Σoutput ÷ (Σdecode_duration_ms / 1000)`、`tpsE2E = Σoutput ÷ (Σrequest_duration_ms / 1000)`，各保留一位小数；分母为 0 或缺失时给 `null`，不给 `0`。
- `turns` 按 `COALESCE(turn_id, msg_id)` 去重；`calls` 按 `session_id + msg_id` 去重。
- 命中率封顶：`input > 0` 时最高 99.99。
- 额度 / 余额 / 上下文缺字段时隐藏该块，不画 `—`、不画 `0`。**例外（2026-11-30 用户裁决）**：t/s 没有可用时长（`decodeMs === 0`）时状态条与详情页保留 `—`，让标签数保持稳定；命中率不适用此例外。
- 本机是 Windows PowerShell 5.1：不支持 `&&` 与 `||`；每个脚本开头 `$ErrorActionPreference = 'Stop'`；文件读写用 UTF-8。
- 提交信息用 `feat:` / `fix:` / `docs:` / `test:` 前缀。

---

## File Structure

| 文件 | 职责 | 本段改动 |
| --- | --- | --- |
| `plugin/server/stats.mjs` | 唯一的 SQL 与聚合 | 会话树、轮/调用、两套 tps、上下文 |
| `plugin/server/stats.test.mjs` | 聚合与读库的单元测试 | 重写口径断言，新增树与上下文用例 |
| `plugin/hooks/hud.ts` | 状态形状与纯转移 | `Totals` 扩到 v3 |
| `plugin/hooks/state.ts` | `defineState` | 新增 `model` |
| `plugin/hooks/format.ts` | 纯格式化与阈值 | `contextTone`、`formatTime`、`CONTEXT_LABELS` |
| `plugin/hooks/register.tsx` | 两行状态条 + 详情页 | 重画状态条与用量/上下文卡片 |
| `plugin/hooks/register.test.tsx` | 宿主渲染测试 | 新口径与新卡片用例 |
| `README.md` | 用户文档 | 口径描述与状态条示意 |

任务顺序：1 口径 → 2 会话树 → 3 上下文 → 4 前端类型 → 5 状态条 → 6 详情页 → 7 文档与实测。

---

### Task 1: 轮次与调用分离，t/s 换成 decode 口径

**Files:**
- Modify: `plugin/server/stats.mjs`
- Test: `plugin/server/stats.test.mjs`

**Interfaces:**
- Consumes: `local_runtime_message_rows.data_json` 的 `usage.input_tokens` / `output_tokens` / `cache_read` / `request_duration_ms` / `decode_duration_ms`。
- Produces:
  - `aggregate(rows, rootId?)` → `{ turns, calls, input, cacheRead, output, hitRate, tpsGen, tpsE2E, decodeMs, requestMs, groups, lastCall, recent }`
  - `GroupTotals = { calls, input, cacheRead, output, hitRate, tpsGen, tpsE2E, decodeMs }`
  - `recent[]` 每条 `{ atMs, group, input, cacheRead, output, tps }`，`tps` 是 decode 口径
  - `pctHitRate(cacheRead, input)` 不变

- [ ] **Step 1: 把 stats 的聚合测试改成新口径（先失败）**

Replace the first three tests of `plugin/server/stats.test.mjs` with:

```js
test('aggregate separates turns from calls and dedupes by session + msg', () => {
  const rows = [
    { session_id: 's1', msg_id: 'a', turn_id: 't1', inp: 100, outp: 10, cr: 0, req: 4000, dec: 1000, ts: 1 },
    { session_id: 's1', msg_id: 'b', turn_id: 't1', inp: 20, outp: 30, cr: 200, req: 2000, dec: 1000, ts: 2 },
    { session_id: 's1', msg_id: 'b', turn_id: 't1', inp: 20, outp: 30, cr: 300, req: 2000, dec: 1000, ts: 2 },
    { session_id: 's1', msg_id: 'c', turn_id: 't2', inp: 10, outp: 10, cr: 0, req: 1000, dec: 500, ts: 3 },
  ];
  const t = aggregate(rows, 's1');
  assert.equal(t.calls, 3);
  assert.equal(t.turns, 2);
  assert.equal(t.input, 130);
  assert.equal(t.cacheRead, 300);
  assert.equal(t.output, 50);
  assert.equal(t.decodeMs, 2500);
  assert.equal(t.requestMs, 7000);
  assert.equal(t.tpsGen, 20);
  assert.equal(t.tpsE2E, 7.1);
});

test('aggregate falls back to msg_id when turn_id is missing', () => {
  const t = aggregate([
    { session_id: 's1', msg_id: 'a', turn_id: null, inp: 1, outp: 1, cr: 0, req: 1000, dec: 1000, ts: 1 },
    { session_id: 's1', msg_id: 'b', turn_id: null, inp: 1, outp: 1, cr: 0, req: 1000, dec: 1000, ts: 2 },
  ], 's1');
  assert.equal(t.calls, 2);
  assert.equal(t.turns, 2);
});

test('aggregate returns null tps when no duration is recorded', () => {
  const t = aggregate([{ session_id: 's1', msg_id: 'a', turn_id: 't1', inp: 10, outp: 10, cr: 0, req: null, dec: null, ts: 1 }], 's1');
  assert.equal(t.tpsGen, null);
  assert.equal(t.tpsE2E, null);
});

test('aggregate splits the session tree into main and sub totals', () => {
  const rows = [
    { session_id: 's1', msg_id: 'a', turn_id: 't1', inp: 100, outp: 10, cr: 0, req: 4000, dec: 1000, ts: 1 },
    { session_id: 'kid', msg_id: 'k1', turn_id: 'k1', inp: 200, outp: 90, cr: 0, req: 3000, dec: 1000, ts: 2 },
  ];
  const t = aggregate(rows, 's1');
  assert.equal(t.groups.main.calls, 1);
  assert.equal(t.groups.main.output, 10);
  assert.equal(t.groups.sub.calls, 1);
  assert.equal(t.groups.sub.output, 90);
  assert.equal(t.groups.sub.tpsGen, 90);
  assert.equal(t.calls, 2);
  assert.equal(t.output, 100);
});

test('aggregate keeps the per-call tps on the decode duration', () => {
  const t = aggregate([
    { session_id: 's1', msg_id: 'a', turn_id: 't1', inp: 1, outp: 100, cr: 0, req: 10000, dec: 500, ts: 1 },
  ], 's1');
  assert.equal(t.lastCall.tps, 200);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd plugin/server; node --test stats.test.mjs`
Expected: FAIL — `t.calls` 是 `undefined`，`t.tpsGen` 是 `undefined`（当前只有 `turns`/`tps`）。

- [ ] **Step 3: 重写 `plugin/server/stats.mjs` 的 SQL 与 aggregate**

Replace the whole file with:

```js
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const SQL = `
SELECT m.session_id AS session_id,
       m.msg_id AS msg_id,
       json_extract(m.data_json,'$.turn_id')                    AS turn_id,
       json_extract(m.data_json,'$.usage.input_tokens')         AS inp,
       json_extract(m.data_json,'$.usage.output_tokens')        AS outp,
       json_extract(m.data_json,'$.usage.cache_read')           AS cr,
       json_extract(m.data_json,'$.usage.request_duration_ms')  AS req,
       json_extract(m.data_json,'$.usage.decode_duration_ms')   AS dec,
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

const tpsOf = (output, ms) => (ms > 0 ? round1(output / (ms / 1000)) : null);

function totalsOf(turns) {
  const sum = (key) => turns.reduce((n, t) => n + t[key], 0);
  const input = sum('input');
  const cacheRead = sum('cacheRead');
  const output = sum('output');
  const decodeMs = sum('decodeMs');
  const requestMs = sum('requestMs');
  return {
    calls: turns.length,
    input,
    cacheRead,
    output,
    hitRate: pctHitRate(cacheRead, input),
    tpsGen: tpsOf(output, decodeMs),
    tpsE2E: tpsOf(output, requestMs),
    decodeMs,
    requestMs,
  };
}

export function aggregate(rows, rootId = '') {
  const byMsg = new Map();
  for (const row of rows) byMsg.set(`${row.session_id}|${row.msg_id}`, row);

  const turns = [...byMsg.values()]
    .map((row) => {
      const decodeMs = num(row.dec);
      const output = num(row.outp);
      return {
        sessionId: String(row.session_id ?? ''),
        msgId: String(row.msg_id ?? ''),
        turnId: typeof row.turn_id === 'string' && row.turn_id ? row.turn_id : null,
        atMs: num(row.ts),
        input: num(row.inp),
        cacheRead: num(row.cr),
        output,
        decodeMs,
        requestMs: num(row.req),
        tps: tpsOf(output, decodeMs),
      };
    })
    .sort((a, b) => a.atMs - b.atMs);

  // 没有 rootId（直接调用 aggregate 的单测）时，全部算主会话。
  const main = rootId ? turns.filter((t) => t.sessionId === rootId) : turns;
  const sub = rootId ? turns.filter((t) => t.sessionId !== rootId) : [];
  const all = totalsOf(turns);

  const recent = turns
    .slice(-5)
    .reverse()
    .map((t) => ({
      atMs: t.atMs,
      group: t.sessionId === rootId || !rootId ? 'main' : 'sub',
      input: t.input,
      cacheRead: t.cacheRead,
      output: t.output,
      tps: t.tps,
    }));

  return {
    turns: new Set(turns.map((t) => t.turnId ?? t.msgId)).size,
    ...all,
    groups: {
      main: totalsOf(main),
      sub: totalsOf(sub),
    },
    lastCall: recent[0] ?? null,
    recent,
  };
}

function typed(code, cause) {
  const error = new Error(code);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}
```

> 这个替换文件到 `typed()` 为止；`readSessionStats` 与 `readFromSnapshot` 由下面两步补上（Task 1 仍按单会话工作，Task 2 再换成会话树）。

`readSessionStats` 的完整实现：

```js
export async function readSessionStats({ sessionId, dbPath = resolveDbPath() }) {
  if (!sessionId) throw typed('parse');
  if (!existsSync(dbPath)) throw typed('db-missing');

  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch (error) {
    throw typed('unsupported-runtime', error);
  }

  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare(SQL).all(sessionId);
    db.close();
    db = undefined;
    return aggregate(rows, sessionId);
  } catch {
    return readFromSnapshot(DatabaseSync, sessionId, dbPath);
  } finally {
    try {
      db?.close();
    } catch {
      // a close failure must not mask the reported code
    }
  }
}
```

and change `readFromSnapshot` to take `sessionId` and return `aggregate(rows, sessionId)`:

```js
function readFromSnapshot(DatabaseSync, sessionId, dbPath) {
  const dir = mkdtempSync(join(tmpdir(), 'session-hud-'));
  let db;
  try {
    const snap = join(dir, 'snap.sqlite');
    copyFileSync(dbPath, snap);
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(dbPath + suffix)) copyFileSync(dbPath + suffix, snap + suffix);
    }
    db = new DatabaseSync(snap);
    const rows = db.prepare(SQL).all(sessionId);
    db.close();
    db = undefined;
    return aggregate(rows, sessionId);
  } catch (error) {
    throw typed('db-busy', error);
  } finally {
    try {
      db?.close();
    } catch {
      // a close failure must not mask the reported code
    }
  }
}
```

- [ ] **Step 4: 补一条读库测试，断言 `turn_id` 与 decode 字段被读到**

Replace the existing `readSessionStats reads a real database file` test body's fixture inserts with:

```js
  insert.run('s1', 'm1', 10, JSON.stringify({
    turn_id: 't1',
    usage: { input_tokens: 100, output_tokens: 10, cache_read: 0, request_duration_ms: 4000, decode_duration_ms: 1000 },
  }));
  insert.run('s1', 'm2', 20, JSON.stringify({
    turn_id: 't1',
    usage: { input_tokens: 20, output_tokens: 30, cache_read: 300, request_duration_ms: 2000, decode_duration_ms: 1000 },
  }));
  insert.run('s2', 'm3', 30, JSON.stringify({
    turn_id: 't2',
    usage: { input_tokens: 999, output_tokens: 999, cache_read: 0, request_duration_ms: 999, decode_duration_ms: 999 },
  }));
```

and the assertions with:

```js
  assert.equal(t.calls, 2);
  assert.equal(t.turns, 1);
  assert.equal(t.input, 120);
  assert.equal(t.cacheRead, 300);
  assert.equal(t.output, 40);
  assert.equal(t.tpsGen, 20);
  assert.equal(t.groups.sub.calls, 0);
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd plugin/server; node --test stats.test.mjs`
Expected: PASS（6 个用例）。

- [ ] **Step 6: 提交**

```powershell
git add plugin/server/stats.mjs plugin/server/stats.test.mjs
git commit -m "feat: split turns from calls and measure tps on decode time"
```

---

### Task 2: 会话树——把 task 子会话并进统计

**Files:**
- Modify: `plugin/server/stats.mjs`
- Test: `plugin/server/stats.test.mjs`

**Interfaces:**
- Consumes: `local_runtime_sessions(session_id, parent_session_id, session_kind)`。
- Produces:
  - `SESSION_TREE_SQL`（递归 CTE，深度上限 8）
  - `readSessionStats({ sessionId, dbPath })` 的 `aggregate` 的 `rootId` 固定为入参 `sessionId`
  - 当库里有 `local_runtime_message_rows` 但没有 `local_runtime_sessions` 时，退化为单会话查询且 `groups.sub.calls === 0`

- [ ] **Step 1: 写会话树与退化的失败测试**

Append to `plugin/server/stats.test.mjs`:

```js
function fixtureDb(withSessions) {
  const dir = mkdtempSync(join(tmpdir(), 'hud-tree-'));
  const dbPath = join(dir, 'runtime-state.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE local_runtime_message_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL, msg_id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL, data_json TEXT NOT NULL)`);
  if (withSessions) {
    db.exec(`CREATE TABLE local_runtime_sessions (
      session_id TEXT PRIMARY KEY, parent_session_id TEXT, session_kind TEXT)`);
    const session = db.prepare('INSERT INTO local_runtime_sessions VALUES (?,?,?)');
    session.run('root', null, 'conversation');
    session.run('kid', 'root', 'task');
    session.run('grandkid', 'kid', 'task');
    session.run('fork', 'root', 'conversation');
  }
  const insert = db.prepare(
    'INSERT INTO local_runtime_message_rows (session_id, msg_id, created_at_ms, data_json) VALUES (?,?,?,?)',
  );
  const usage = (out) => JSON.stringify({
    turn_id: 't',
    usage: { input_tokens: 1, output_tokens: out, cache_read: 0, request_duration_ms: 1000, decode_duration_ms: 1000 },
  });
  insert.run('root', 'r1', 1, usage(10));
  insert.run('kid', 'k1', 2, usage(20));
  insert.run('grandkid', 'g1', 3, usage(30));
  insert.run('fork', 'f1', 4, usage(1000));
  db.close();
  return { dir, dbPath };
}

test('readSessionStats sums task descendants but not forked conversations', async () => {
  const { dir, dbPath } = fixtureDb(true);
  const t = await readSessionStats({ sessionId: 'root', dbPath });
  assert.equal(t.calls, 3);
  assert.equal(t.output, 60);
  assert.equal(t.groups.main.calls, 1);
  assert.equal(t.groups.sub.calls, 2);
  assert.equal(t.groups.sub.output, 50);
  rmSync(dir, { recursive: true, force: true });
});

test('readSessionStats falls back to a single session without the sessions table', async () => {
  const { dir, dbPath } = fixtureDb(false);
  const t = await readSessionStats({ sessionId: 'root', dbPath });
  assert.equal(t.calls, 1);
  assert.equal(t.groups.sub.calls, 0);
  rmSync(dir, { recursive: true, force: true });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd plugin/server; node --test stats.test.mjs`
Expected: FAIL — 树用例只得到 `calls === 1`；无表用例抛 `db-busy`。

- [ ] **Step 3: 加递归 CTE 与两条查询路径**

In `plugin/server/stats.mjs`, after the `SQL` constant add:

```js
const TREE_SQL = `
WITH RECURSIVE tree(id, depth) AS (
  SELECT ?, 0
  UNION ALL
  SELECT s.session_id, t.depth + 1
  FROM local_runtime_sessions s
  JOIN tree t ON s.parent_session_id = t.id
  WHERE s.session_kind = 'task' AND t.depth < 8
)
SELECT m.session_id AS session_id,
       m.msg_id AS msg_id,
       json_extract(m.data_json,'$.turn_id')                    AS turn_id,
       json_extract(m.data_json,'$.usage.input_tokens')         AS inp,
       json_extract(m.data_json,'$.usage.output_tokens')        AS outp,
       json_extract(m.data_json,'$.usage.cache_read')           AS cr,
       json_extract(m.data_json,'$.usage.request_duration_ms')  AS req,
       json_extract(m.data_json,'$.usage.decode_duration_ms')   AS dec,
       m.created_at_ms AS ts
FROM local_runtime_message_rows m
WHERE m.session_id IN (SELECT id FROM tree)
  AND json_extract(m.data_json,'$.usage') IS NOT NULL
ORDER BY m.id`;

// 老库可能没有 sessions 表：那时退回单会话，子代理维度为空而不是整体失败。
function queryRows(db, sessionId) {
  try {
    return db.prepare(TREE_SQL).all(sessionId);
  } catch {
    return db.prepare(SQL).all(sessionId);
  }
}
```

Then replace every `db.prepare(SQL).all(sessionId)`（`readSessionStats` 两条路径、`readFromSnapshot` 一条）with `queryRows(db, sessionId)`。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd plugin/server; node --test stats.test.mjs`
Expected: PASS（8 个用例）。

- [ ] **Step 5: 用真实库核对一次（不写库）**

```powershell
$ErrorActionPreference = 'Stop'
cd plugin/server
node --input-type=module -e "import { readSessionStats } from './stats.mjs'; const t = await readSessionStats({ sessionId: 'mvs_5290f3d7b31c4452a64f7a02c7f00c99' }); console.log(JSON.stringify({ calls: t.calls, turns: t.turns, output: t.output, tpsGen: t.tpsGen, sub: t.groups.sub.calls }, null, 1))"
```

Expected: `calls > 0`、`tpsGen` 约 150（不是 92）、`sub` ≥ 0（本会话若派过子代理则 > 0）。

- [ ] **Step 6: 提交**

```powershell
git add plugin/server/stats.mjs plugin/server/stats.test.mjs
git commit -m "feat: aggregate task subagent sessions into the session tree"
```

---

### Task 3: 上下文占用与六段构成

**Files:**
- Modify: `plugin/server/stats.mjs`
- Test: `plugin/server/stats.test.mjs`

**Interfaces:**
- Consumes: `data_json.context_usage.{used_tokens, context_window_tokens, total_count_source, components[].{kind,tokens}}`。
- Produces: `context: { used, window, percent, totalSource, components } | null`；`percent` 保留一位小数；只取**根会话**最近一条带 `context_usage` 的行。

- [ ] **Step 1: 写上下文的失败测试**

Append to `plugin/server/stats.test.mjs`:

```js
test('aggregate takes context from the newest root row only', () => {
  const rows = [
    {
      session_id: 's1', msg_id: 'a', turn_id: 't1', inp: 1, outp: 1, cr: 0, req: 1000, dec: 1000, ts: 1,
      ctx_used: 100, ctx_win: 1000, ctx_json: JSON.stringify({ total_count_source: 'LOCAL_ESTIMATE', components: [] }),
    },
    {
      session_id: 's1', msg_id: 'b', turn_id: 't1', inp: 1, outp: 1, cr: 0, req: 1000, dec: 1000, ts: 2,
      ctx_used: 116129, ctx_win: 1000000,
      ctx_json: JSON.stringify({
        total_count_source: 'PROVIDER_USAGE_ANCHORED',
        components: [
          { kind: 'SYSTEM_PROMPT', tokens: 4201 },
          { kind: 'TOOLS', tokens: 14130 },
        ],
      }),
    },
    {
      session_id: 'kid', msg_id: 'k1', turn_id: 'k1', inp: 1, outp: 1, cr: 0, req: 1000, dec: 1000, ts: 3,
      ctx_used: 500, ctx_win: 500, ctx_json: JSON.stringify({ components: [] }),
    },
  ];
  const t = aggregate(rows, 's1');
  assert.equal(t.context.used, 116129);
  assert.equal(t.context.window, 1000000);
  assert.equal(t.context.percent, 11.6);
  assert.equal(t.context.totalSource, 'PROVIDER_USAGE_ANCHORED');
  assert.deepEqual(t.context.components, [
    { kind: 'SYSTEM_PROMPT', tokens: 4201 },
    { kind: 'TOOLS', tokens: 14130 },
  ]);
});

test('aggregate reports a null context when the field is missing', () => {
  const t = aggregate([
    { session_id: 's1', msg_id: 'a', turn_id: 't1', inp: 1, outp: 1, cr: 0, req: 1000, dec: 1000, ts: 1 },
  ], 's1');
  assert.equal(t.context, null);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd plugin/server; node --test stats.test.mjs`
Expected: FAIL — `Cannot read properties of undefined (reading 'used')`。

- [ ] **Step 3: 在 SQL 里取上下文字段，并在 aggregate 里解析**

In both `SQL` and `TREE_SQL` add three columns right before `m.created_at_ms AS ts`:

```sql
       json_extract(m.data_json,'$.context_usage.used_tokens')           AS ctx_used,
       json_extract(m.data_json,'$.context_usage.context_window_tokens') AS ctx_win,
       json_extract(m.data_json,'$.context_usage')                       AS ctx_json,
```

In `plugin/server/stats.mjs`, add above `aggregate`:

```js
const CTX_TOKEN_KINDS = new Set(['SYSTEM_PROMPT', 'MEMORY', 'TOOLS', 'SKILLS', 'MESSAGES', 'OTHER']);

function contextOf(row) {
  if (!row) return null;
  const used = num(row.ctx_used);
  const window = num(row.ctx_win);
  if (!used || !window) return null;
  let parsed = null;
  try {
    parsed = row.ctx_json ? JSON.parse(row.ctx_json) : null;
  } catch {
    parsed = null;
  }
  const components = Array.isArray(parsed?.components)
    ? parsed.components
        .filter((part) => part && CTX_TOKEN_KINDS.has(part.kind) && Number.isFinite(part.tokens))
        .map((part) => ({ kind: part.kind, tokens: num(part.tokens) }))
    : [];
  return {
    used,
    window,
    percent: round1((used / window) * 100),
    totalSource: typeof parsed?.total_count_source === 'string' ? parsed.total_count_source : '',
    components,
  };
}
```

and in `aggregate`'s return object add:

```js
    context: contextOf(
      turns
        .filter((t) => t.sessionId === rootId || !rootId)
        .map((t) => byMsg.get(`${t.sessionId}|${t.msgId}`))
        .filter(Boolean)
        .sort((a, b) => num(a.ts) - num(b.ts))
        .pop(),
    ),
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd plugin/server; node --test stats.test.mjs`
Expected: PASS（10 个用例）。

- [ ] **Step 5: 在真实库上核对上下文**

```powershell
$ErrorActionPreference = 'Stop'
cd plugin/server
node --input-type=module -e "import { readSessionStats } from './stats.mjs'; const t = await readSessionStats({ sessionId: 'mvs_5290f3d7b31c4452a64f7a02c7f00c99' }); console.log(JSON.stringify(t.context));"
```

Expected: `used` 接近 10 万、`window` 1000000、`percent` 约 10–15、`components` 6 段。

- [ ] **Step 6: 提交**

```powershell
git add plugin/server/stats.mjs plugin/server/stats.test.mjs
git commit -m "feat: expose context usage and its component breakdown"
```

---

### Task 4: 前端形状、纯函数与模型字段

**Files:**
- Modify: `plugin/hooks/hud.ts`, `plugin/hooks/format.ts`, `plugin/hooks/state.ts`
- Test: `plugin/hooks/register.test.tsx`

**Interfaces:**
- Consumes: Task 1–3 的 `session_stats` 出参。
- Produces:
  - `Totals`（hud.ts）：`{ turns, calls, input, cacheRead, output, hitRate, tpsGen, tpsE2E, decodeMs, requestMs, context, groups?, recent? }`
  - `format.ts`：`contextTone(percent): 'warning' | 'danger' | undefined`、`formatTime(ms): string`、`CONTEXT_LABELS`
  - `state.model: string`（`session.start` 写入）

- [ ] **Step 1: 写纯函数的失败测试**

In `plugin/hooks/register.test.tsx`, extend the import from `./format` with `contextTone, formatTime, CONTEXT_LABELS`，并在既有的纯函数测试后面加：

```tsx
test('contextTone steps at 70 and 90', () => {
  expect(contextTone(69.9)).toBe(undefined);
  expect(contextTone(70)).toBe('warning');
  expect(contextTone(89.9)).toBe('warning');
  expect(contextTone(90)).toBe('danger');
  expect(contextTone(null)).toBe(undefined);
});

test('formatTime renders HH:MM:SS and stays empty without a value', () => {
  expect(formatTime(null)).toBe('');
  const at = new Date(2026, 10, 30, 9, 5, 7).getTime();
  expect(formatTime(at)).toBe('09:05:07');
});

test('CONTEXT_LABELS covers the six kinds the server can send', () => {
  expect(Object.keys(CONTEXT_LABELS).sort()).toEqual(
    ['MEMORY', 'MESSAGES', 'OTHER', 'SKILLS', 'SYSTEM_PROMPT', 'TOOLS'],
  );
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `extension { "action": "test", "pluginId": "session-hud" }`
Expected: FAIL — `contextTone` / `formatTime` / `CONTEXT_LABELS` 未导出。

- [ ] **Step 3: 实现纯函数与类型**

In `plugin/hooks/format.ts`, append:

```ts
// 上下文占用阈值：>=90% 危险，>=70% 提醒。null 表示没有数据，不该染色。
export function contextTone(percent: number | null): 'warning' | 'danger' | undefined {
  if (percent === null || !Number.isFinite(percent)) return undefined;
  if (percent >= 90) return 'danger';
  if (percent >= 70) return 'warning';
  return undefined;
}

export function formatTime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '';
  const at = new Date(ms);
  return [at.getHours(), at.getMinutes(), at.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

// 服务端只送这六种 kind；未知 kind 不该出现在界面上。
export const CONTEXT_LABELS: Record<string, string> = {
  SYSTEM_PROMPT: '系统提示',
  MEMORY: '记忆',
  TOOLS: '工具',
  SKILLS: '技能',
  MESSAGES: '消息',
  OTHER: '其他',
};
```

In `plugin/hooks/hud.ts`, replace the `Totals` type with:

```ts
export type ContextUsage = {
  used: number;
  window: number;
  percent: number;
  totalSource: string;
  components: readonly { kind: string; tokens: number }[];
};

export type GroupTotals = {
  calls: number;
  input: number;
  cacheRead: number;
  output: number;
  hitRate: number;
  tpsGen: number | null;
  tpsE2E: number | null;
  decodeMs: number;
};

export type Totals = {
  turns: number;
  calls: number;
  input: number;
  cacheRead: number;
  output: number;
  hitRate: number;
  tpsGen: number | null;
  tpsE2E: number | null;
  decodeMs: number;
  requestMs: number;
  context: ContextUsage | null;
  groups?: { main: GroupTotals; sub: GroupTotals };
};
```

In `plugin/hooks/state.ts`, add after `keyHint`:

```ts
  // `session.start` 写入的 `provider/model`：详情页要显示模型，而绘图读不到 `ctx.session`。
  model: { default: '' },
```

- [ ] **Step 4: 把测试夹具升到 v3 形状**

In `plugin/hooks/register.test.tsx`, replace the `totals` constant with:

```tsx
const groups = {
  main: { calls: 38, input: 900, cacheRead: 8500, output: 180, hitRate: 90.4, tpsGen: 19.1, tpsE2E: 11.2, decodeMs: 9400 },
  sub: { calls: 10, input: 100, cacheRead: 500, output: 20, hitRate: 83.3, tpsGen: 4.4, tpsE2E: 2.9, decodeMs: 4500 },
};

const totals = {
  turns: 3,
  calls: 48,
  input: 1000,
  cacheRead: 9000,
  output: 200,
  hitRate: 90,
  tpsGen: 18.2,
  tpsE2E: 9.1,
  decodeMs: 11000,
  requestMs: 22000,
  context: {
    used: 116129,
    window: 1000000,
    percent: 11.6,
    totalSource: 'PROVIDER_USAGE_ANCHORED',
    components: [
      { kind: 'SYSTEM_PROMPT', tokens: 4201 },
      { kind: 'MEMORY', tokens: 0 },
      { kind: 'TOOLS', tokens: 14130 },
      { kind: 'SKILLS', tokens: 4092 },
      { kind: 'MESSAGES', tokens: 2799 },
      { kind: 'OTHER', tokens: 0 },
    ],
  },
  groups,
  lastCall: null,
  recent: [],
};
```

- [ ] **Step 5: 跑测试确认通过**

Run: `extension { "action": "test", "pluginId": "session-hud" }`
Expected: PASS（编译通过、纯函数 3 个新用例通过；状态条与详情页的旧文案断言会在 Task 5、Task 6 换成新文案）。

- [ ] **Step 6: 提交**

```powershell
git add plugin/hooks/hud.ts plugin/hooks/format.ts plugin/hooks/state.ts plugin/hooks/register.test.tsx
git commit -m "feat: add v3 totals, context tone and the model state field"
```

---

### Task 5: 状态条改成显式两行

**Files:**
- Modify: `plugin/hooks/register.tsx`
- Test: `plugin/hooks/register.test.tsx`

**Interfaces:**
- Consumes: `ctx.state.get('hud')` 的 v3 `Totals`、`contextTone`、`formatTps`。
- Produces: `above-prompt` 固定渲染两层 `Box`：第一行性能（缓存 / 生成速度 / 上下文），第二行用量与额度（入出 / 两个窗口 / 详情按钮）。

- [ ] **Step 1: 写两行状态条的失败测试**

In `plugin/hooks/register.test.tsx`, replace the `ok renders hit rate, throughput and totals` test with:

```tsx
test('ok renders the performance row and the usage row', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'ok', totals, quota, note: '', quotaNote: '' } },
  });
  // 第一行：缓存 / 生成速度 / 上下文
  expect(find(site, { key: 'hit' })).toBeDefined();
  expect(find(site, { text: '缓存 90%' })).toBeDefined();
  expect(find(site, { text: '18.2 t/s' })).toBeDefined();
  expect(find(site, { text: '上下文 12%' })).toBeDefined();
  // 第二行：入出 / 两个窗口 / 详情
  expect(find(site, { text: '入 10.0k · 出 200' })).toBeDefined();
  expect(find(site, { text: '5h 62%' })).toBeDefined();
  expect(find(site, { text: '周 83%' })).toBeDefined();
  expect(find(site, { label: '详情' })).toBeDefined();
});

test('a context under 70% needs no tone, 70% and 90% do', async () => {
  const at = (percent: number) => ({
    ...totals,
    context: { ...totals.context, percent },
  });
  for (const [percent, expected] of [[69, undefined], [75, 'warning'], [95, 'danger']] as const) {
    const site = await mount({
      register,
      site: 'above-prompt',
      state: { hud: { status: 'ok', totals: at(percent), quota: null, note: '', quotaNote: '' } },
    });
    const node = find(site, { key: 'ctx' })?.node as { props?: { tone?: string } } | undefined;
    expect(node?.props?.tone).toBe(expected);
  }
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `extension { "action": "test", "pluginId": "session-hud" }`
Expected: FAIL — 没有 `ctx` 这个 key；「上下文 12%」找不到。

- [ ] **Step 3: 重写 `above-prompt` 的绘制**

In `plugin/hooks/register.tsx`, replace the whole `on('ui.render', { site: 'above-prompt' }, …)` block with:

```tsx
  on('ui.render', { site: 'above-prompt' }, async (ctx, e, next) => {
    const hud = ctx.state.get('hud') as HudState;
    const rowOne: RenderTree[] = [];
    const rowTwo: RenderTree[] = [];

    if (hud.status === 'ok' || hud.status === 'stale') {
      const totals = hud.totals as TotalsView | null;
      if (totals && totals.calls > 0) {
        rowOne.push(tag('hit', `缓存 ${Math.round(totals.hitRate)}%`, hitTone(totals.hitRate)));
        rowOne.push(tag('tps', formatTps(totals.tpsGen)));
        // 没有 context 就整块不画；有值才谈阈值。
        if (totals.context) {
          rowOne.push(tag('ctx', `上下文 ${Math.round(totals.context.percent)}%`, contextTone(totals.context.percent)));
        }
        rowTwo.push(tag('io', `入 ${formatCount(totals.input + totals.cacheRead)} · 出 ${formatCount(totals.output)}`));
      } else if (hud.status === 'stale') {
        rowOne.push(tag('none', '—'));
      }
      // 没有 Key / 未注册 provider 时额度段整段隐藏；失败原因记在 `quotaNote`。
      const quotaNote = String(hud.quotaNote ?? '');
      const hiddenQuota = quotaNote === 'no-key' || quotaNote === 'no-provider';
      const quotaView = hiddenQuota ? null : hud.quota;
      const windows = quotaWindows(quotaView, 2);
      if (quotaNote === 'unauthorized') {
        rowTwo.push(Tag({ key: 'quota-invalid', label: 'Key 失效', tone: 'danger' }));
      } else if (windows.length > 0) {
        for (const slot of windows) {
          rowTwo.push(tag(`quota-${slot.id}`, windowTagLabel(slot), windowNeedsWarning(slot) ? 'warning' : undefined));
        }
        if (quotaNote === 'network' || quotaNote === 'parse' || quotaNote === 'io') {
          rowTwo.push(tag('quota-stale', '额度过期'));
        }
      }
      if (hud.status === 'stale') rowTwo.push(tag('stale', '过期'));
    } else if (hud.status === 'failed') {
      rowOne.push(tag('none', '—'));
    }

    rowTwo.push(
      Button({
        key: 'open',
        label: '详情',
        icon: 'kanban',
        variant: 'plain',
        onPress: () => ctx.ui.open({ id: 'session-hud', title: '会话状态', focus: true }),
      }),
    );

    return Box({
      direction: 'column',
      gap: '1',
      children: [
        Box({ direction: 'row', wrap: true, gap: '2', align: 'center', children: rowOne }),
        Box({ direction: 'row', wrap: true, gap: '2', align: 'center', children: rowTwo }),
        await next(),
      ],
    });
  });
```

and replace the module-level `tag` helper with:

```tsx
const tag = (key: string, label: string, tone?: 'warning' | 'danger') =>
  tone ? Tag({ key, label, tone }) : Tag({ key, label });
```

Add `contextTone` to the `./format` import list.

- [ ] **Step 4: 跑测试确认通过**

Run: `extension { "action": "test", "pluginId": "session-hud" }`
Expected: PASS（两行布局、上下文 Tag、tone 阈值三组断言全绿）。

- [ ] **Step 5: 目视核对一次真实渲染**

```text
extension { "action": "preview", "pluginId": "session-hud", "sourcePath": "C:\\Users\\chenh\\Documents\\MiniMax\\mcode-usage-viewer\\plugin" }
```

Expected: 输入框上方出现两行；第一行末尾是「上下文 N%」；第二行以「详情」按钮收尾。

- [ ] **Step 6: 提交**

```powershell
git add plugin/hooks/register.tsx plugin/hooks/register.test.tsx
git commit -m "feat: draw the band as an explicit performance row and usage row"
```

---

### Task 6: 详情页补模型行、子代理拆分与上下文卡片

**Files:**
- Modify: `plugin/hooks/register.tsx`
- Test: `plugin/hooks/register.test.tsx`

**Interfaces:**
- Consumes: `ctx.state.get('model')`、v3 `Totals`（`groups`、`context`、`recent[].group`）、`CONTEXT_LABELS`、`formatTime`。
- Produces: `pane` 的五张卡片：会话用量 / 主会话与子代理 / 上下文 / 套餐额度 / 最近 5 次调用；子代理为 0 时第二张不渲染。

- [ ] **Step 1: 写详情页的失败测试**

Append to `plugin/hooks/register.test.tsx`:

```tsx
const paneTotals = {
  ...totals,
  recent: [
    { atMs: 1796009981628, group: 'main', input: 459, cacheRead: 55168, output: 420, tps: 196.1 },
    { atMs: 1796009970000, group: 'sub', input: 100, cacheRead: 0, output: 90, tps: 90 },
  ],
};

test('the pane shows the model, both tps calibers and the subagent split', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'session-hud',
    state: {
      hud: { status: 'ok', totals: paneTotals, quota: null, note: '', quotaNote: '' },
      model: 'custom_provider:opencode-go/deepseek-v4.1-flash',
    },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...paneTotals });
      if (tool === 'provider_quota') return reply(minimaxNoKey);
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });
  expect(find(site, { text: 'custom_provider:opencode-go/deepseek-v4.1-flash' })).toBeDefined();
  expect(find(site, { text: /生成 18\.2 t\/s/ })).toBeDefined();
  expect(find(site, { text: /端到端 9\.1 t\/s/ })).toBeDefined();
  expect(find(site, { text: /子代理：10 次/ })).toBeDefined();
  expect(find(site, { text: /上下文/ })).toBeDefined();
  expect(find(site, { text: /116.1k \/ 1.00M（11\.6%）/ })).toBeDefined();
  expect(find(site, { text: /最近 5 次调用/ })).toBeDefined();
  expect(find(site, { text: /子/ })).toBeDefined();
});

test('the pane hides the subagent card when nothing was delegated', async () => {
  const alone = { ...paneTotals, groups: { main: groups.main, sub: { ...groups.sub, calls: 0, output: 0 } } };
  const site = await mount({
    register,
    site: 'pane',
    id: 'session-hud',
    state: { hud: { status: 'ok', totals: alone, quota: null, note: '', quotaNote: '' }, model: 'minimax/MiniMax-M3' },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...alone });
      if (tool === 'provider_quota') return reply(minimaxNoKey);
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });
  expect(find(site, { text: /子代理：/ })).toBe(undefined);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `extension { "action": "test", "pluginId": "session-hud" }`
Expected: FAIL — 找不到模型行、`子代理：` 与 `端到端`。

- [ ] **Step 3: 重写详情页的卡片构建**

First extend the local `RecentTurn` type at the top of `register.tsx` so the subagent marker type-checks:

```tsx
type RecentTurn = {
  atMs: number;
  group: 'main' | 'sub';
  input: number;
  cacheRead: number;
  output: number;
  tps: number | null;
};
```

In `plugin/hooks/register.tsx`'s `pane` hook, replace the block from `const usageChildren: RenderTree[] = [` up to the end of `recentChildren`（即 `return Box({` 之前）with:

```tsx
    const usageChildren: RenderTree[] = [
      Text({ key: 'usage-title', size: 'sm', weight: 'medium', children: '会话用量' }),
    ];
    const model = String(ctx.state.get('model') ?? '');
    if (model) {
      usageChildren.push(Text({ key: 'usage-model', size: 'sm', tone: 'secondary', children: model }));
    }
    if (totals && totals.calls > 0) {
      usageChildren.push(
        Text({
          key: 'usage-io',
          size: 'base',
          tone: 'secondary',
          children: `${totals.turns} 轮 · ${totals.calls} 次调用 · 入 ${formatCount(totals.input + totals.cacheRead)}（缓存 ${formatCount(totals.cacheRead)}）· 出 ${formatCount(totals.output)}`,
        }),
        Text({
          key: 'usage-rate',
          size: 'base',
          tone: 'secondary',
          children: `缓存命中 ${Math.round(totals.hitRate)}% · 生成 ${formatTps(totals.tpsGen)} · 端到端 ${formatTps(totals.tpsE2E)}`,
        }),
        Text({
          key: 'usage-dur',
          size: 'sm',
          tone: 'secondary',
          children: `累计生成 ${Math.round(totals.decodeMs / 1000)}s · 请求总时长 ${Math.round(totals.requestMs / 1000)}s`,
        }),
      );
      if (hud.status === 'stale' && hud.note) {
        usageChildren.push(
          Text({
            key: 'usage-note',
            size: 'sm',
            tone: 'secondary',
            children: `上次读取失败：${reasonText(hud.note)}，显示的是上次结果。`,
          }),
        );
      }
    } else if (hud.status === 'failed') {
      usageChildren.push(
        Text({
          key: 'usage-error',
          size: 'base',
          tone: 'secondary',
          children: `用量读取失败（${reasonText(hud.note)}）。`,
        }),
        Tag({ key: 'usage-failed', label: '读取失败', tone: 'danger' }),
        Button({
          key: 'retry-stats',
          label: '重试',
          icon: 'refresh',
          variant: 'plain',
          onPress: async () => {
            try {
              const data = payloadOf(await ctx.mcp.call('hud', 'session_stats', { sessionId: ctx.session.id }));
              const nextHud = ctx.state.get('hud') as HudState;
              await ctx.state.set('hud', hudAfterStats(nextHud, data));
            } catch {
              const nextHud = ctx.state.get('hud') as HudState;
              await ctx.state.set('hud', hudAfterStats(nextHud, { ok: false, reason: 'mcp' }));
            }
          },
        }),
      );
    } else {
      usageChildren.push(
        Text({ key: 'usage-empty', size: 'base', tone: 'secondary', children: '还没有可用的用量数据' }),
      );
    }

    const groupChildren: RenderTree[] = [];
    if (totals?.groups && totals.groups.sub.calls > 0) {
      const { main, sub } = totals.groups;
      groupChildren.push(
        Text({ key: 'group-title', size: 'sm', weight: 'medium', children: '主会话与子代理' }),
        Text({
          key: 'group-main',
          size: 'sm',
          tone: 'secondary',
          children: `主会话：${main.calls} 次 · 出 ${formatCount(main.output)} · ${formatTps(main.tpsGen)}`,
        }),
        Text({
          key: 'group-sub',
          size: 'sm',
          tone: 'secondary',
          children: `子代理：${sub.calls} 次 · 出 ${formatCount(sub.output)} · ${formatTps(sub.tpsGen)}`,
        }),
        Text({
          key: 'group-total',
          size: 'sm',
          tone: 'secondary',
          children: `合计：${totals.calls} 次 · 出 ${formatCount(totals.output)} · ${formatTps(totals.tpsGen)}`,
        }),
      );
    }

    const contextChildren: RenderTree[] = [];
    if (totals?.context) {
      const usage = totals.context;
      contextChildren.push(
        Text({ key: 'ctx-title', size: 'sm', weight: 'medium', children: '上下文' }),
        Text({
          key: 'ctx-used',
          size: 'base',
          tone: 'secondary',
          children: `${formatCount(usage.used)} / ${formatCount(usage.window)}（${usage.percent.toFixed(1)}%）`,
        }),
      );
      usage.components
        .filter((part) => part.tokens > 0)
        .forEach((part) => {
          contextChildren.push(
            Text({
              key: `ctx-part-${part.kind}`,
              size: 'sm',
              tone: 'secondary',
              children: `${CONTEXT_LABELS[part.kind] ?? part.kind} ${formatCount(part.tokens)}`,
            }),
          );
        });
    }

    const recent = totals?.recent?.slice(0, 5) ?? [];
    const recentChildren: RenderTree[] = [
      Text({ key: 'recent-title', size: 'sm', weight: 'medium', children: '最近 5 次调用' }),
    ];
    if (recent.length > 0) {
      recent.forEach((turn, index) => {
        recentChildren.push(
          Text({
            key: `turn-${index}`,
            size: 'sm',
            tone: 'secondary',
            children: `${formatTime(turn.atMs)} · ${formatCount(turn.input)} 入 / ${formatCount(turn.cacheRead)} 缓存 / ${formatCount(turn.output)} 出 · ${formatTps(turn.tps)}${turn.group === 'sub' ? ' · 子' : ''}`,
          }),
        );
      });
    } else {
      recentChildren.push(
        Text({ key: 'recent-empty', size: 'sm', tone: 'secondary', children: '暂无记录' }),
      );
    }
```

Then replace the returned `Box`'s children with:

```tsx
      children: [
        Text({ size: 'lg', weight: 'semibold', children: '会话状态' }),
        Text({ size: 'sm', tone: 'secondary', children: '本会话的用量与当前 provider 的套餐额度。' }),
        Box({ direction: 'column', border: true, radius: 'md', padding: '4', gap: '3', children: usageChildren }),
        groupChildren.length > 0
          ? Box({ direction: 'column', border: true, radius: 'md', padding: '4', gap: '2', children: groupChildren })
          : null,
        contextChildren.length > 0
          ? Box({ direction: 'column', border: true, radius: 'md', padding: '4', gap: '2', children: contextChildren })
          : null,
        quotaNote === 'no-provider'
          ? null
          : Box({ direction: 'column', border: true, radius: 'md', padding: '4', gap: '3', children: quotaChildren }),
        Box({ direction: 'column', border: true, radius: 'md', padding: '4', gap: '2', children: recentChildren }),
        await next(),
      ],
```

Update the `./format` import in `register.tsx` to include `CONTEXT_LABELS` and `formatTime`。

- [ ] **Step 4: 在 `session.start` 里写入模型**

In `register.tsx`'s `session.start` handler, after the provider seed block, add:

```tsx
    try {
      await ctx.state.set('model', String(ctx.session.model ?? ''));
    } catch {
      // 模型行缺失不影响其它卡片；下一次激活会重写。
    }
```

- [ ] **Step 5: 跑测试确认通过**

Run: `extension { "action": "test", "pluginId": "session-hud" }`
Expected: PASS（详情页两组新用例 + 旧用例全绿）。

- [ ] **Step 6: 提交**

```powershell
git add plugin/hooks/register.tsx plugin/hooks/register.test.tsx
git commit -m "feat: show the model, subagent split and context breakdown in the pane"
```

---

### Task 7: 文档与真实会话验收

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: Task 1–6 的最终行为。
- Produces: README 的口径说明、状态条示意与「子代理已合计」的说明。

- [ ] **Step 1: 改 README 的功能段**

Replace the `## 功能` section's bullet list and code block with:

````markdown
**输入框上方两行**（与内置控件并存，不替换它）：

```
[缓存 97%]  [150.0 t/s]  [上下文 12%]
[入 3.6M · 出 24.1k]  [5h 91%]  [周 80%]   详情
```

- **缓存命中率** —— 本会话 `cacheRead / (cacheRead + 非缓存输入)`
- **生成速度** —— `Σ输出 ÷ Σ生成时长`（`decode_duration_ms`，不含 prefill 与排队）
- **上下文占用** —— 最近一次请求的提示词占用量 ÷ 窗口大小；≥70% 提醒、≥90% 危险
- **累计用量** —— 本会话输入总量（缓存 + 非缓存）与输出总量，**含派出的子代理**
- **套餐额度** —— 当前 provider 的前两个额度窗口；余额型 provider 显示金额；剩余 < 10% 升为警示态
````

- [ ] **Step 2: 改 README 的详情页段**

Replace the `**详情页**` bullet list with:

````markdown
**详情页**（点「详情」打开，侧栏页签）：

- 会话用量：模型、轮次与调用次数、输入拆分（缓存 / 非缓存）、输出、命中率、生成速度与端到端吞吐
- 主会话与子代理：分别列出调用次数、输出与生成速度，以及合计（没有子代理时整张卡片不出现）
- 上下文：占用量 / 窗口与百分比，以及系统提示 / 记忆 / 工具 / 技能 / 消息 / 其他六段构成
- 套餐额度：provider 名称与档位（有则显示）、每个窗口的「剩余 X%，Y 后重置」、最近查询时间
- 最近 5 次调用：时间、输入 / 缓存 / 输出、生成速度，子代理的调用带「子」标记
- MiniMax 订阅 Key 设置（仅在确实需要时才出现）
````

- [ ] **Step 3: 改「已知限制」并补一条子代理说明**

In `## 已知限制`, add:

```markdown
- **子代理运行中不实时跳字**：状态条在主会话每轮结束时刷新，子代理正在跑的那几分钟里数字停在上一次合计，等到本轮结束才补上。
- **t/s 是生成速度，不是端到端吞吐**：不含 prefill 与排队；想要端到端看详情页的第二列。
```

- [ ] **Step 4: 用真实会话跑一次验收**

```powershell
$ErrorActionPreference = 'Stop'
cd C:\Users\chenh\Documents\MiniMax\mcode-usage-viewer\plugin\server
node --input-type=module -e "import { readSessionStats } from './stats.mjs'; const t = await readSessionStats({ sessionId: 'mvs_5290f3d7b31c4452a64f7a02c7f00c99' }); console.log(JSON.stringify({ turns: t.turns, calls: t.calls, tpsGen: t.tpsGen, tpsE2E: t.tpsE2E, ctx: t.context?.percent, sub: t.groups.sub.calls, subOut: t.groups.sub.output }, null, 1))"
```

Expected: `tpsGen` ≈ 150 且大于 `tpsE2E`；`turns` 远小于 `calls`；`ctx` 在 0–100 之间；`sub` ≥ 0。

- [ ] **Step 5: 跑全部测试并提交**

```powershell
cd C:\Users\chenh\Documents\MiniMax\mcode-usage-viewer\plugin\server
node --test stats.test.mjs providers.test.mjs app-config.test.mjs config.test.mjs server.test.mjs
```

Expected: 全绿（providers/server 的旧用例可能因为 stats 出参变化而需要同步；只允许改断言，不允许放宽）。

```powershell
git add README.md
git commit -m "docs: describe the v3 band, calibers and subagent totals"
```

---

## 验收（第一段结束时应全部成立）

1. `stats.test.mjs` 覆盖：轮/调用分离、decode 与端到端双口径、两层 task 递归、fork 会话不计入、无 sessions 表退化、上下文取最新根行、缺字段为 null。
2. 状态条是单行（窄窗可自动换行）：`findAll(Tag)` 的 key 序列为 `ctx → tps → io → hit → quota-5h → quota-week`，最后是详情按钮。
3. 详情页在没有子代理时不渲染「主会话与子代理」卡片，在没有上下文数据时不渲染上下文卡片。
4. 真实会话上 `tpsGen > tpsE2E`，且 `tpsGen` 落在 100–200 的量级（本机 opencode-go + deepseek-v4.1-flash）。
5. 数据库仍只读；`readSessionStats` 不产生任何写操作。
