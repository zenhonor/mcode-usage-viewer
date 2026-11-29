import type { McpResult } from '@minimax/mcode-plugin-extension';
import { expect, find, mount, press, test } from '@minimax/mcode-plugin-extension/testing';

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

// 详情页。`mount()` 会先激活插件再画第一帧，`session.start` 的三次 MCP 调用会重写播种的
// `hud` 与 `keyHint`。所以每个 pane 用例都给出与种子一致的 mcp fake，让绘制结果只由种子决定。

const reply = (payload: unknown): McpResult => ({
  content: [{ type: 'text', text: JSON.stringify(payload) ?? '' }],
});

const noKeyFake = async (server: string, tool: string) => {
  if (tool === 'session_stats') return reply({ ok: true, ...totals });
  if (tool === 'plan_quota') return reply({ ok: false, reason: 'no-key' });
  return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
};

test('pane shows session groups and the quota form when no key is set', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'session-hud',
    state: {
      hud: { status: 'ok', totals, quota: { ok: false, reason: 'no-key' }, note: '' },
      keyInput: '',
    },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'plan_quota') return reply({ ok: false, reason: 'no-key' });
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });
  expect(find(site, { text: '会话状态' })).toBeDefined();
  expect(find(site, { text: '会话用量' })).toBeDefined();
  expect(find(site, { text: '套餐额度' })).toBeDefined();
  expect(find(site, { label: '订阅 Key' })).toBeDefined();
  expect(find(site, { text: '最近 5 轮' })).toBeDefined();
  expect(find(site, { label: '刷新' })).toBeDefined();
});

test('pane shows the masked key hint and hides the setup form when a key exists', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'session-hud',
    state: { hud: { status: 'ok', totals, quota, note: '' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'plan_quota') return reply(quota);
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });
  expect(find(site, { text: /Key 已配置：sk-cp-…wxyz/ })).toBeDefined();
  expect(find(site, { text: '5h 62% · 周 83%' })).toBeDefined();
  expect(find(site, { type: 'Input' })).toBe(undefined);
  expect(find(site, { label: '保存' })).toBe(undefined);
});

test('pane renders the stats error sentence and a retry instead of throwing', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'session-hud',
    state: { hud: { status: 'failed', totals: null, quota: null, note: 'db-missing' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: false, reason: 'db-missing' });
      if (tool === 'plan_quota') return reply({ ok: false, reason: 'no-key' });
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });
  expect(find(site, { text: /用量读取失败（找不到会话数据库）/ })).toBeDefined();
  expect(find(site, { label: '重试' })).toBeDefined();
  expect(find(site, { label: '保存' })).toBeDefined();
});

test('the pane retry reloads stats after a failed read', async () => {
  let statsCalls = 0;
  const site = await mount({
    register,
    site: 'pane',
    id: 'session-hud',
    state: { hud: { status: 'failed', totals: null, quota: null, note: 'db-busy' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') {
        statsCalls += 1;
        return statsCalls === 1 ? reply({ ok: false, reason: 'db-busy' }) : reply({ ok: true, ...totals });
      }
      if (tool === 'plan_quota') return reply({ ok: false, reason: 'no-key' });
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });

  await press(site, { label: '重试' });

  expect(statsCalls).toBe(2);
  const hud = site.state().hud as { status: string };
  expect(hud.status).toBe('ok');
});

test('typing a draft and saving trims it, stores the hint and refreshes the quota', async () => {
  const calls: Array<{ tool: string; args: unknown }> = [];
  const site = await mount({
    register,
    site: 'pane',
    id: 'session-hud',
    state: {
      hud: { status: 'ok', totals, quota: { ok: false, reason: 'no-key' }, note: '' },
    },
    mcp: async (server, tool, args) => {
      calls.push({ tool, args });
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'plan_quota') {
        const saved = calls.some((call) => call.tool === 'set_config');
        return saved ? reply(quota) : reply({ ok: false, reason: 'no-key' });
      }
      if (tool === 'set_config') return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…MNOP', region: 'cn' });
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });

  // 打字必须走渲染出来的 Input：`session.start` 会清空跨激活残留的草稿，播种会被它抹掉。
  await press(site, { type: 'Input' }, '  sk-cp-ABCDEFGHIJKLMNOP  ');
  expect(site.state().keyInput).toBe('  sk-cp-ABCDEFGHIJKLMNOP  ');

  await press(site, { label: '保存' });

  expect(calls.filter((call) => call.tool === 'set_config').map((call) => call.args)).toEqual([
    { subscriptionKey: 'sk-cp-ABCDEFGHIJKLMNOP' },
  ]);
  expect(site.state().keyInput).toBe('');
  expect(site.state().keyHint).toBe('sk-cp-…MNOP');
  expect(calls.filter((call) => call.tool === 'plan_quota').length).toBe(2);
  expect(site.effects.map((effect) => (effect.type === 'ui.toast' ? effect.text : ''))).toEqual([
    '已保存，额度已刷新',
  ]);
});

test('a rejected save keeps the drafted key and toasts a short failure', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'session-hud',
    state: {
      hud: { status: 'ok', totals, quota: { ok: false, reason: 'no-key' }, note: '' },
    },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'plan_quota') return reply({ ok: false, reason: 'no-key' });
      if (tool === 'set_config') return reply({ ok: false, reason: 'io' });
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });

  await press(site, { type: 'Input' }, 'sk-cp-BADKEY123456');
  await press(site, { label: '保存' });

  expect(site.state().keyInput).toBe('sk-cp-BADKEY123456');
  expect(site.state().keyHint).toBe('');
  expect(site.effects.map((effect) => (effect.type === 'ui.toast' ? effect.text : ''))).toEqual([
    '保存失败，请检查 Key 或稍后重试',
  ]);
});

test('an empty draft toasts instead of calling set_config', async () => {
  const calls: string[] = [];
  const site = await mount({
    register,
    site: 'pane',
    id: 'session-hud',
    state: {
      hud: { status: 'ok', totals, quota: { ok: false, reason: 'no-key' }, note: '' },
      keyInput: '',
    },
    mcp: async (server, tool) => {
      calls.push(tool);
      return noKeyFake(server, tool);
    },
  });

  await press(site, { label: '保存' });

  expect(calls.includes('set_config')).toBe(false);
  expect(site.effects.map((effect) => (effect.type === 'ui.toast' ? effect.text : ''))).toEqual([
    '先填入订阅 Key',
  ]);
});

test('pane offers the key form again when the stored key is rejected', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'session-hud',
    state: { hud: { status: 'ok', totals, quota, note: '' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'plan_quota') return reply({ ok: false, reason: 'unauthorized' });
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });
  expect(find(site, { text: /订阅 Key 无效或已过期/ })).toBeDefined();
  expect(find(site, { text: 'Key 无效' })).toBeDefined();
  expect(find(site, { type: 'Input' })).toBeDefined();
  expect(find(site, { label: '保存' })).toBeDefined();
  // 上一次成功的百分比仍可展示，但状态绝不能还是绿色的「已连接」。
  expect(find(site, { text: '5h 62% · 周 83%' })).toBeDefined();
  expect(find(site, { text: '已连接' })).toBe(undefined);
});

test('pane reopens the key form when the key was cleared outside the pane', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'session-hud',
    state: { hud: { status: 'ok', totals, quota, note: '' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'plan_quota') return reply({ ok: false, reason: 'no-key' });
      // 掩码提示可能还停在旧 Key 上：额度说「没有 Key」时必须优先暴露表单。
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });
  expect(find(site, { label: '订阅 Key' })).toBeDefined();
  expect(find(site, { label: '保存' })).toBeDefined();
  expect(find(site, { text: '未配置订阅 Key，额度不可查。' })).toBeDefined();
  expect(find(site, { text: /Key 已配置/ })).toBe(undefined);
  expect(find(site, { text: '5h 62% · 周 83%' })).toBe(undefined);
});
