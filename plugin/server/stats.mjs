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
    return aggregate(rows);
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
    const rows = db.prepare(SQL).all(sessionId);
    db.close();
    db = undefined;
    return aggregate(rows);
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
