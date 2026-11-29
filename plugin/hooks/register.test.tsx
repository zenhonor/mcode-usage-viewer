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
