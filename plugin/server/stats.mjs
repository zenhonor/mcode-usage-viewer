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
       json_extract(m.data_json,'$.context_usage.used_tokens')           AS ctx_used,
       json_extract(m.data_json,'$.context_usage.context_window_tokens') AS ctx_win,
       json_extract(m.data_json,'$.context_usage')                       AS ctx_json,
       m.created_at_ms AS ts
FROM local_runtime_message_rows m
WHERE m.session_id = ?
  AND json_extract(m.data_json,'$.usage') IS NOT NULL
ORDER BY m.id`;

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
       json_extract(m.data_json,'$.context_usage.used_tokens')           AS ctx_used,
       json_extract(m.data_json,'$.context_usage.context_window_tokens') AS ctx_win,
       json_extract(m.data_json,'$.context_usage')                       AS ctx_json,
       m.created_at_ms AS ts
FROM local_runtime_message_rows m
WHERE m.session_id IN (SELECT id FROM tree)
  AND json_extract(m.data_json,'$.usage') IS NOT NULL
ORDER BY m.id`;

// 只有「老库没有 sessions 表」才允许退回单会话：那次查询的结果是
// 「没有子代理」，而真实的数据库故障必须抛出去交给快照路径重试。
function missingSessionsTable(error) {
  const message = String(error?.message ?? '');
  return /local_runtime_sessions/i.test(message);
}

function queryRows(db, sessionId) {
  try {
    return db.prepare(TREE_SQL).all(sessionId);
  } catch (error) {
    if (!missingSessionsTable(error)) throw error;
    return db.prepare(SQL).all(sessionId);
  }
}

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
    // 上下文取「最近一条带 `context_usage` 的根行」：最新一条只有 usage 时不能把整块变 null。
    context: contextOf(
      turns
        .filter((t) => t.sessionId === rootId || !rootId)
        .map((t) => byMsg.get(`${t.sessionId}|${t.msgId}`))
        .filter((row) => row && num(row.ctx_used) && num(row.ctx_win))
        .sort((a, b) => num(a.ts) - num(b.ts))
        .pop(),
    ),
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

function readFromSnapshot(DatabaseSync, sessionId, dbPath) {
  const dir = mkdtempSync(join(tmpdir(), 'mcode-usage-viewer-'));
  let db;
  try {
    const snap = join(dir, 'snap.sqlite');
    copyFileSync(dbPath, snap);
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(dbPath + suffix)) copyFileSync(dbPath + suffix, snap + suffix);
    }
    db = new DatabaseSync(snap);
    const rows = queryRows(db, sessionId);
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
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows can keep the snapshot locked for a moment; cleanup must never
      // replace the typed error with an EPERM
    }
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

  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = queryRows(db, sessionId);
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
