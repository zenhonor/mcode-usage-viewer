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
