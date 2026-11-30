import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { aggregate, pctHitRate, readSessionStats } from './stats.mjs';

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
  db.close();

  const t = await readSessionStats({ sessionId: 's1', dbPath });
  assert.equal(t.calls, 2);
  assert.equal(t.turns, 1);
  assert.equal(t.input, 120);
  assert.equal(t.cacheRead, 300);
  assert.equal(t.output, 40);
  assert.equal(t.tpsGen, 20);
  assert.equal(t.groups.sub.calls, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('readSessionStats reports a missing database with a stable code', async () => {
  await assert.rejects(
    () => readSessionStats({ sessionId: 's1', dbPath: join(tmpdir(), 'definitely-missing.sqlite') }),
    (err) => err.code === 'db-missing',
  );
});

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

test('readSessionStats does not disguise a schema fault as an empty subagent group', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hud-tree-broken-'));
  const dbPath = join(dir, 'runtime-state.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE local_runtime_message_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL, msg_id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL, data_json TEXT NOT NULL)`);
  // sessions 表存在但缺 parent_session_id：这是表结构故障，不是「老库没有子代理」。
  db.exec('CREATE TABLE local_runtime_sessions (session_id TEXT PRIMARY KEY, session_kind TEXT)');
  db.close();
  await assert.rejects(
    () => readSessionStats({ sessionId: 'root', dbPath }),
    (err) => err.code === 'db-busy',
  );
  rmSync(dir, { recursive: true, force: true });
});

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

test('aggregate skips a trailing root row that has no context_usage', () => {
  const rows = [
    {
      session_id: 's1', msg_id: 'a', turn_id: 't1', inp: 1, outp: 1, cr: 0, req: 1000, dec: 1000, ts: 1,
      ctx_used: 1250, ctx_win: 10000, ctx_json: JSON.stringify({ components: [] }),
    },
    { session_id: 's1', msg_id: 'b', turn_id: 't1', inp: 1, outp: 1, cr: 0, req: 1000, dec: 1000, ts: 2 },
  ];
  const t = aggregate(rows, 's1');
  assert.equal(t.context?.used, 1250);
  assert.equal(t.context?.window, 10000);
  assert.equal(t.context?.percent, 12.5);
});