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

test('fetchQuota returns parse when the payload carries no usable percentages', async () => {
  const result = await fetchQuota({
    key: 'sk-cp-x',
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => ({ model_remains: [] }) }),
  });
  assert.deepEqual(result, { ok: false, reason: 'parse' });
});
