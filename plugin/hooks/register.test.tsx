import { expect, find, mount, test } from '@minimax/mcode-plugin-extension/testing';

import { formatCount, formatTps, hitTone, quotaNeedsWarning } from './format';
import { hudAfterQuota, hudAfterStats, nextQuotaDelay } from './hud';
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
  expect(find(site, { text: /缓存/ })).toBe(undefined);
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
  expect(find(site, { text: /5h / })).toBe(undefined);
  expect(find(site, { text: '缓存 90%' })).toBeDefined();
});

test('a removed key hides the last good quota too', async () => {
  // 用真实转移构造 seed：这里不能依赖手工塞入的 `quotaNote` 能穿过宿主的 state 播种。
  const cleared = hudAfterQuota(
    { status: 'ok', totals, quota, note: '', quotaNote: '' },
    { ok: false, reason: 'no-key' },
  );
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: cleared },
  });
  expect(find(site, { text: /5h / })).toBe(undefined);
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
  expect(hitTone(80)).toBe(undefined);
});

test('hudAfterStats marks an empty turn set idle', () => {
  const next = hudAfterStats({ status: 'ok', totals, quota, note: '', quotaNote: '' }, { ok: true, turns: 0 });
  expect(next.status).toBe('idle');
});

test('hudAfterStats keeps totals as stale and starts failed without them', () => {
  const stale = hudAfterStats({ status: 'ok', totals, quota, note: '', quotaNote: '' }, { ok: false, reason: 'db-busy' });
  expect(stale.status).toBe('stale');
  expect(stale.totals).toBe(totals);
  expect(stale.note).toBe('db-busy');

  const failed = hudAfterStats({ status: 'idle', totals: null, quota: null, note: '', quotaNote: '' }, { ok: false, reason: 'db-missing' });
  expect(failed.status).toBe('failed');
  expect(failed.totals).toBe(null);
});

test('hudAfterQuota replaces on success and keeps the last good value on failure', () => {
  const fetched = { ok: true, fiveHour: { remainingPercent: 40, resetAtMs: 1 }, weekly: { remainingPercent: 70, resetAtMs: 2 } };
  const replaced = hudAfterQuota({ status: 'ok', totals, quota, note: '', quotaNote: 'network' }, fetched);
  expect(replaced.quota).toBe(fetched);
  expect(replaced.quotaNote).toBe('');

  const kept = hudAfterQuota({ status: 'ok', totals, quota, note: '', quotaNote: '' }, { ok: false, reason: 'network' });
  expect(kept.quota).toBe(quota);
  expect(kept.quotaNote).toBe('network');
});

test('hudAfterQuota drops the stored quota when the key is cleared', () => {
  const cleared = hudAfterQuota({ status: 'ok', totals, quota, note: '', quotaNote: '' }, { ok: false, reason: 'no-key' });
  expect(cleared.quota).toBe(null);
  expect(cleared.quotaNote).toBe('no-key');

  const kept = hudAfterQuota({ status: 'ok', totals, quota, note: '', quotaNote: '' }, { ok: false, reason: 'network' });
  expect(kept.quota).toBe(quota);
});

test('nextQuotaDelay backs off and never backs off without a key', () => {
  expect(nextQuotaDelay(300_000, { ok: true })).toBe(300_000);
  expect(nextQuotaDelay(600_000, { ok: false, reason: 'no-key' })).toBe(600_000);
  expect(nextQuotaDelay(300_000, { ok: false, reason: 'network' })).toBe(600_000);
  expect(nextQuotaDelay(600_000, { ok: false, reason: 'network' })).toBe(1_200_000);
  expect(nextQuotaDelay(1_200_000, { ok: false, reason: 'network' })).toBe(1_800_000);
  expect(nextQuotaDelay(1_800_000, { ok: false, reason: 'network' })).toBe(1_800_000);
});

test('quotaNeedsWarning warns strictly below ten percent', () => {
  expect(quotaNeedsWarning({ ok: true, fiveHour: { remainingPercent: 9, resetAtMs: 0 }, weekly: { remainingPercent: 50, resetAtMs: 0 } })).toBe(true);
  expect(quotaNeedsWarning({ ok: true, fiveHour: { remainingPercent: 10, resetAtMs: 0 }, weekly: { remainingPercent: 50, resetAtMs: 0 } })).toBe(false);
  expect(quotaNeedsWarning(null)).toBe(false);
});
