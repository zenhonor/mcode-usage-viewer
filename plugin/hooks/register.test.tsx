import type { McpResult } from '@minimax/mcode-plugin-extension';
import { expect, find, findAll, mount, press, test } from '@minimax/mcode-plugin-extension/testing';

import {
  CONTEXT_LABELS,
  balanceLabel,
  contextTone,
  formatClock,
  formatCount,
  formatMoney,
  formatResetCountdown,
  formatTime,
  formatTps,
  quotaHeading,
  quotaWindows,
  windowNeedsWarning,
  windowTagLabel,
} from './format';
import { hudAfterQuota, hudAfterStats, nextQuotaDelay, providerFromResult, quotaDue } from './hud';
import { register } from './register';
import { EMPTY_UPDATE } from './update';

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

const quota = {
  ok: true,
  provider: 'minimax',
  label: 'MiniMax',
  plan: null,
  windows: [
    { id: '5h', label: '5 小时', usedPercent: 38, remainingPercent: 62, resetAtMs: 1795960000000 },
    { id: 'week', label: '周', usedPercent: 17, remainingPercent: 83, resetAtMs: 1796400000000 },
  ],
  fetchedAtMs: 1,
};

// v2 的失败结果也带 provider：详情页的卡片归属只看「最近一次结果」，不再看激活时的模型。
const minimaxNoKey = { ok: false, reason: 'no-key', provider: 'minimax', label: 'MiniMax' };

const openCodeQuota = {
  ok: true,
  provider: 'custom_provider:opencode-go',
  label: 'OpenCode Go',
  plan: null,
  windows: [
    { id: '5h', label: '5 小时', usedPercent: 9, remainingPercent: 91, resetAtMs: 1795960000000 },
    { id: 'week', label: '周', usedPercent: 20, remainingPercent: 80, resetAtMs: 1796400000000 },
    { id: 'month', label: '月', usedPercent: 10, remainingPercent: 90, resetAtMs: 1797000000000 },
  ],
  fetchedAtMs: 1,
};

const zaiQuota = {
  ok: true,
  provider: 'custom_provider:zai',
  label: 'Zai GLM',
  plan: 'max',
  windows: [
    { id: '5h', label: '5 小时', usedPercent: 9, remainingPercent: 91, resetAtMs: 1795960000000 },
    { id: 'week', label: '周', usedPercent: 93, remainingPercent: 7, resetAtMs: 1796400000000 },
    { id: 'tools', label: '工具调用', usedPercent: 13, remainingPercent: 87, resetAtMs: 1797000000000 },
  ],
  fetchedAtMs: 1,
};

test('idle keeps the detail button and hides every number', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'idle', totals: null, quota: null, note: '' } },
  });
  expect(find(site, { key: 'open' })).toBeDefined();
  expect(find(site, { text: /输入/ })).toBe(undefined);
});

test('ok renders one row in the fixed order', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'ok', totals, quota, note: '', quotaNote: '' } },
    // 没有 fake 的话 `session.start` 的默认额度失败会追加「额度过期」，这一条就只测顺序。
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(quota);
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });
  // 顺序是用户指定的：上下文 → 输入输出 → 额度窗口 → 刷新/详情。
  // 速度与缓存命中原生栏已经显示，状态条不再重复（分隔符不是统计项，排除掉）。
  const keys = findAll(site, { type: 'Text' })
    .map((node) => (node.node as { key?: string }).key)
    .filter((key): key is string => typeof key === 'string' && !key.startsWith('sep-'));
  expect(keys).toEqual(['ctx', 'io', 'quota-5h', 'quota-week']);
  const buttons = findAll(site, { type: 'Button' }).map((node) => (node.node as { key?: string }).key);
  expect(buttons).toEqual(['refresh', 'open']);
  expect(find(site, { text: '上下文 12%' })).toBeDefined();
  expect(find(site, { text: '输入 10.0k · 输出 200' })).toBeDefined();
  expect(find(site, { text: '5h 62%' })).toBeDefined();
  expect(find(site, { text: /TPS|缓存/ })).toBe(undefined);
  expect(find(site, { text: '周 83%' })).toBeDefined();
  expect(find(site, { key: 'open' })).toBeDefined();
});

test('context tone: neutral below 70%, warning at 70%, danger at 90%', async () => {
  const at = (percent: number) => ({
    ...totals,
    context: { ...totals.context, percent },
  });
  for (const [percent, expected] of [[69, 'secondary'], [75, 'warning'], [95, 'danger']] as const) {
    const site = await mount({
      register,
      site: 'above-prompt',
      state: { hud: { status: 'ok', totals: at(percent), quota: null, note: '', quotaNote: '' } },
    });
    const node = find(site, { key: 'ctx' })?.node as { props?: { tone?: string } } | undefined;
    expect(node?.props?.tone).toBe(expected);
  }
});

test('no key hides the quota section entirely', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'ok', totals, quota: { ok: false, reason: 'no-key' }, note: '' } },
  });
  expect(find(site, { text: /5h / })).toBe(undefined);
  expect(find(site, { text: '输入 10.0k · 输出 200' })).toBeDefined();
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
  expect(find(site, { text: '输入 10.0k · 输出 200' })).toBeDefined();
});

test('stale keeps the numbers and adds a marker', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'stale', totals, quota, note: 'db-busy' } },
    // 额度正常，只让统计处于 stale：这条例只验证「过期」标记本身。
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: false, reason: 'db-busy' });
      if (tool === 'provider_quota') return reply(quota);
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });
  expect(find(site, { text: '输入 10.0k · 输出 200' })).toBeDefined();
  expect(find(site, { text: '过期' })).toBeDefined();
});

test('failed shows a placeholder and the detail button', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'failed', totals: null, quota: null, note: 'db-missing' } },
  });
  expect(find(site, { text: '—' })).toBeDefined();
  expect(find(site, { key: 'open' })).toBeDefined();
});

test('format helpers follow the spec', () => {
  expect(formatCount(980)).toBe('980');
  expect(formatCount(10_000)).toBe('10.0k');
  expect(formatCount(1_240_000)).toBe('1.24M');
  expect(formatTps(null)).toBe('—');
  expect(formatTps(18.24)).toBe('18.2 t/s');
});

test('contextTone steps at 70 and 90', () => {  expect(contextTone(69.9)).toBe(undefined);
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
  const fetched = {
    ok: true,
    provider: 'minimax',
    label: 'MiniMax',
    plan: null,
    windows: [
      { id: '5h', label: '5 小时', usedPercent: 60, remainingPercent: 40, resetAtMs: 1 },
      { id: 'week', label: '周', usedPercent: 30, remainingPercent: 70, resetAtMs: 2 },
    ],
    fetchedAtMs: 3,
  };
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

test('hudAfterQuota drops another provider\'s windows instead of showing them', () => {
  // provider 换了：上一家 provider 的窗口不能再挂在当前卡片上，哪怕这次只是临时失败。
  const switched = hudAfterQuota(
    { status: 'ok', totals, quota, note: '', quotaNote: '' },
    { ok: false, reason: 'network', provider: 'custom_provider:zai', label: 'Zai GLM' },
  );
  expect(switched.quota).toBe(null);
  expect(switched.quotaNote).toBe('network');

  // 同一个 provider 的失败仍然保留上一次的数字。
  const same = hudAfterQuota(
    { status: 'ok', totals, quota, note: '', quotaNote: '' },
    { ok: false, reason: 'network', provider: 'minimax', label: 'MiniMax' },
  );
  expect(same.quota).toBe(quota);

  // 结果没带 provider（MCP 抛错）时不知道切没切，保守地保留。
  const unknown = hudAfterQuota(
    { status: 'ok', totals, quota, note: '', quotaNote: '' },
    { ok: false, reason: 'network' },
  );
  expect(unknown.quota).toBe(quota);
});

test('providerFromResult reads the provider of a success or a failure result', () => {
  expect(providerFromResult({ ok: true, provider: 'minimax' })).toBe('minimax');
  expect(providerFromResult({ ok: false, reason: 'no-key', provider: 'custom_provider:zai' })).toBe(
    'custom_provider:zai',
  );
  expect(providerFromResult({ ok: false, reason: 'no-provider', provider: '' })).toBe('');
  expect(providerFromResult({ ok: false, reason: 'network' })).toBe('');
  expect(providerFromResult(null)).toBe('');
});

test('nextQuotaDelay backs off and never backs off without a key or a provider', () => {
  expect(nextQuotaDelay(300_000, { ok: true })).toBe(300_000);
  expect(nextQuotaDelay(600_000, { ok: false, reason: 'no-key' })).toBe(600_000);
  // 模型切换只体现在 provider 上：no-provider 也必须下一拍就重查，不能退避到半小时。
  expect(nextQuotaDelay(600_000, { ok: false, reason: 'no-provider' })).toBe(600_000);
  expect(nextQuotaDelay(1_800_000, { ok: false, reason: 'no-provider' })).toBe(1_800_000);
  expect(nextQuotaDelay(300_000, { ok: false, reason: 'network' })).toBe(600_000);
  expect(nextQuotaDelay(600_000, { ok: false, reason: 'network' })).toBe(1_200_000);
  expect(nextQuotaDelay(1_200_000, { ok: false, reason: 'network' })).toBe(1_800_000);
  expect(nextQuotaDelay(1_800_000, { ok: false, reason: 'network' })).toBe(1_800_000);
});

test('quotaDue fires on the timer or as soon as the model changes', () => {
  // 没到点、模型也没换：这一拍什么都不做。
  expect(quotaDue(1_000, 5_000, false)).toBe(false);
  // 到点：查。
  expect(quotaDue(5_000, 5_000, false)).toBe(true);
  expect(quotaDue(9_000, 5_000, false)).toBe(true);
  // 模型换了：无视退避，立刻查。
  expect(quotaDue(1_000, 5_000, true)).toBe(true);
});

test('windowNeedsWarning warns strictly below ten percent', () => {
  expect(windowNeedsWarning({ id: '5h', label: '5 小时', remainingPercent: 9, resetAtMs: 0 })).toBe(true);
  expect(windowNeedsWarning({ id: '5h', label: '5 小时', remainingPercent: 10, resetAtMs: 0 })).toBe(false);
});

test('window labels come from the id and the heading joins the plan', () => {
  expect(windowTagLabel(openCodeQuota.windows[0])).toBe('5h 91%');
  expect(windowTagLabel(openCodeQuota.windows[1])).toBe('周 80%');
  expect(windowTagLabel(openCodeQuota.windows[2])).toBe('月 90%');
  expect(windowTagLabel(zaiQuota.windows[2])).toBe('工具 87%');
  expect(quotaHeading(zaiQuota)).toBe('Zai GLM · max');
  expect(quotaHeading(quota)).toBe('MiniMax');
  expect(quotaHeading(null)).toBe(undefined);
  expect(quotaWindows(openCodeQuota, 2).map((window) => window.id)).toEqual(['5h', 'week']);
  expect(quotaWindows(openCodeQuota).length).toBe(3);
});

// 详情页。`mount()` 会先激活插件再画第一帧，`session.start` 的三次 MCP 调用会重写播种的
// `hud` 与 `keyHint`。所以每个 pane 用例都给出与种子一致的 mcp fake，让绘制结果只由种子决定。

const reply = (payload: unknown): McpResult => ({
  content: [{ type: 'text', text: JSON.stringify(payload) ?? '' }],
});

const noKeyFake = async (server: string, tool: string) => {
  if (tool === 'session_stats') return reply({ ok: true, ...totals });
  if (tool === 'provider_quota') return reply(minimaxNoKey);
  return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
};

test('pane shows session groups and the quota form when no key is set', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: {
      hud: { status: 'ok', totals, quota: null, note: '' },
      keyInput: '',
    },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(minimaxNoKey);
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });
  expect(find(site, { text: '会话状态' })).toBeDefined();
  expect(find(site, { text: '会话用量' })).toBeDefined();
  expect(find(site, { text: '套餐额度' })).toBeDefined();
  expect(find(site, { label: '订阅 Key' })).toBeDefined();
  expect(find(site, { text: '最近 5 次调用' })).toBeDefined();
  expect(find(site, { label: '刷新' })).toBeDefined();
});

test('pane shows the masked key hint and hides the setup form when a key exists', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'ok', totals, quota: null, note: '' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(quota);
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });
  expect(find(site, { text: 'MiniMax' })).toBeDefined();
  expect(find(site, { text: /Key 已配置：sk-cp-…wxyz/ })).toBeDefined();
  expect(find(site, { text: /5 小时剩余 62%/ })).toBeDefined();
  expect(find(site, { text: /周剩余 83%/ })).toBeDefined();
  expect(find(site, { type: 'Input' })).toBe(undefined);
  expect(find(site, { label: '保存' })).toBe(undefined);
});

test('pane renders the stats error sentence and a retry instead of throwing', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'failed', totals: null, quota: null, note: 'db-missing' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: false, reason: 'db-missing' });
      if (tool === 'provider_quota') return reply(minimaxNoKey);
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
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'failed', totals: null, quota: null, note: 'db-busy' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') {
        statsCalls += 1;
        return statsCalls === 1 ? reply({ ok: false, reason: 'db-busy' }) : reply({ ok: true, ...totals });
      }
      if (tool === 'provider_quota') return reply(minimaxNoKey);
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
    id: 'mcode-usage-viewer',
    state: {
      hud: { status: 'ok', totals, quota: null, note: '' },
    },
    mcp: async (server, tool, args) => {
      calls.push({ tool, args });
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') {
        const saved = calls.some((call) => call.tool === 'set_config');
        return saved ? reply(quota) : reply(minimaxNoKey);
      }
      if (tool === 'set_config') return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…QRST', region: 'cn' });
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });

  // 打字必须走渲染出来的 Input：`session.start` 会清空跨激活残留的草稿，播种会被它抹掉。
  await press(site, { type: 'Input' }, '  sk-cp-ABCDEFGHIJKLMNOPQRST  ');
  expect(site.state().keyInput).toBe('  sk-cp-ABCDEFGHIJKLMNOPQRST  ');

  await press(site, { label: '保存' });

  expect(calls.filter((call) => call.tool === 'set_config').map((call) => call.args)).toEqual([
    { subscriptionKey: 'sk-cp-ABCDEFGHIJKLMNOPQRST' },
  ]);
  expect(site.state().keyInput).toBe('');
  expect(site.state().keyHint).toBe('sk-cp-…QRST');
  expect(calls.filter((call) => call.tool === 'provider_quota').length).toBe(2);
  expect(site.effects.map((effect) => (effect.type === 'ui.toast' ? effect.text : ''))).toEqual([
    '已保存，额度已刷新',
  ]);
});

test('a rejected save keeps the drafted key and toasts a short failure', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: {
      hud: { status: 'ok', totals, quota: null, note: '' },
    },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(minimaxNoKey);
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

test('a foreign key is rejected with its own toast and the draft stays editable', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: {
      hud: { status: 'ok', totals, quota: null, note: '' },
    },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(minimaxNoKey);
      if (tool === 'set_config') return reply({ ok: false, reason: 'not-minimax' });
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });

  await press(site, { type: 'Input' }, 'oc_sk_test_0000000000000000');
  await press(site, { label: '保存' });

  // 服务器拒收，草稿必须留在输入框里，否则用户得重新粘贴。
  expect(site.state().keyInput).toBe('oc_sk_test_0000000000000000');
  expect(site.state().keyHint).toBe('');
  expect(site.effects.map((effect) => (effect.type === 'ui.toast' ? effect.text : ''))).toEqual([
    '这不是 MiniMax 订阅 Key，应以 sk- 开头',
  ]);
});

test('an empty draft toasts instead of calling set_config', async () => {
  const calls: string[] = [];
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: {
      hud: { status: 'ok', totals, quota: null, note: '' },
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
    id: 'mcode-usage-viewer',
    // 种下上一次成功的额度：unauthorized 只是「不能再展示」，不是「没有额度」。
    state: { hud: { status: 'ok', totals, quota, note: '' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      // 与服务端一致：每个失败结果都带着自己的 provider，卡片归属只看这条结果。
      if (tool === 'provider_quota') return reply({ ok: false, reason: 'unauthorized', provider: 'minimax', label: 'MiniMax' });
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });
  expect(site.state().provider).toBe('minimax');
  expect(find(site, { text: /订阅 Key 无效或已过期/ })).toBeDefined();
  expect(find(site, { text: 'Key 无效' })).toBeDefined();
  expect(find(site, { type: 'Input' })).toBeDefined();
  expect(find(site, { label: '保存' })).toBeDefined();
  // 上一次成功的百分比仍可展示，但状态绝不能还是绿色的「已连接」。
  expect(find(site, { text: /5 小时剩余 62%/ })).toBeDefined();
  expect(find(site, { text: '已连接' })).toBe(undefined);
});

test('pane reopens the key form when the key was cleared outside the pane', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'ok', totals, quota: null, note: '' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(minimaxNoKey);
      // 掩码提示可能还停在旧 Key 上：额度说「没有 Key」时必须优先暴露表单。
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });
  expect(find(site, { label: '订阅 Key' })).toBeDefined();
  expect(find(site, { label: '保存' })).toBeDefined();
  expect(find(site, { text: '未配置订阅 Key，额度不可查。' })).toBeDefined();
  expect(find(site, { text: /Key 已配置/ })).toBe(undefined);
  expect(find(site, { text: /5 小时剩余/ })).toBe(undefined);
});

// M1：状态条的额度新鲜度由 `quotaNote` 决定（§8）。种子不手写 `quotaNote`，让
// `session.start` 用与真实链路相同的转移写出来，避免播种被激活抹掉的假绿。

test('an unauthorized key replaces the last good percentages with a danger marker', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'ok', totals, quota, note: '', quotaNote: '' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') {
        return reply({ ok: false, reason: 'unauthorized', provider: 'minimax', label: 'MiniMax' });
      }
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });
  expect(find(site, { text: 'Key 失效' })).toBeDefined();
  expect(find(site, { text: /5h / })).toBe(undefined);
  expect(find(site, { text: '额度过期' })).toBe(undefined);
});

test('a quota refresh failure keeps the percentages and marks them expired', async () => {
  for (const reason of ['network', 'parse', 'io']) {
    const site = await mount({
      register,
      site: 'above-prompt',
      state: { hud: { status: 'ok', totals, quota, note: '', quotaNote: '' } },
      mcp: async (server, tool) => {
        if (tool === 'session_stats') return reply({ ok: true, ...totals });
        if (tool === 'provider_quota') return reply({ ok: false, reason, provider: 'minimax', label: 'MiniMax' });
        return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
      },
    });
    expect(find(site, { text: '5h 62%' })).toBeDefined();
    expect(find(site, { text: '周 83%' })).toBeDefined();
    expect(find(site, { text: '额度过期' })).toBeDefined();
    expect(find(site, { text: 'Key 失效' })).toBe(undefined);
  }
});

test('a quota failure with no last good value draws no freshness marker', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'ok', totals, quota: null, note: '', quotaNote: '' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply({ ok: false, reason: 'network', provider: 'minimax', label: 'MiniMax' });
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });
  expect(find(site, { text: '额度过期' })).toBe(undefined);
  expect(find(site, { text: /5h / })).toBe(undefined);
  expect(find(site, { text: '输入 10.0k · 输出 200' })).toBeDefined();
});

test('a stale quota note replaces the plain stale marker instead of doubling it', async () => {
  // 用真实转移构造 seed：额度失败留下「额度过期」，统计失败再把会话标成 stale。
  const stale = hudAfterStats(
    hudAfterQuota(
      { status: 'ok', totals, quota, note: '', quotaNote: '' },
      { ok: false, reason: 'network', provider: 'minimax', label: 'MiniMax' },
    ),
    { ok: false, reason: 'db-busy' },
  );
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: stale },
  });
  expect(stale.status).toBe('stale');
  expect(stale.quotaNote).toBe('network');
  // 只看 Tag key：「额度过期」存在，而单独的「过期」Tag 没有被推上来。
  expect(find(site, { key: 'stale' })).toBe(undefined);
  expect(find(site, { key: 'quota-stale' })).toBeDefined();
  expect(find(site, { text: '额度过期' })).toBeDefined();
});

// M2：重置倒计时与「最近查询」的纯格式化，以及详情页对两者的绘制。

test('formatResetCountdown covers the boundary cases', () => {
  expect(formatResetCountdown(null, 0)).toBe('');
  expect(formatResetCountdown(1_000, 1_000)).toBe('已过期');
  expect(formatResetCountdown(999, 1_000)).toBe('已过期');
  expect(formatResetCountdown(1_000 + 12 * 60_000, 1_000)).toBe('12 分钟后重置');
  expect(formatResetCountdown(1_000 + (3 * 60 + 20) * 60_000, 1_000)).toBe('3 小时 20 分后重置');
  expect(formatResetCountdown(1_000 + 2 * 3_600_000, 1_000)).toBe('2 小时后重置');
});

test('formatClock prints the local HH:MM of a timestamp', () => {
  expect(formatClock(null)).toBe('');
  const at = 1_795_959_000_000;
  const date = new Date(at);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  expect(formatClock(at)).toBe(`${hh}:${mm}`);
});

const futureQuota = {
  ok: true,
  provider: 'minimax',
  label: 'MiniMax',
  plan: null,
  windows: [
    { id: '5h', label: '5 小时', usedPercent: 38, remainingPercent: 62, resetAtMs: 9_999_999_999_999 },
    { id: 'week', label: '周', usedPercent: 17, remainingPercent: 83, resetAtMs: 9_999_999_999_999 },
  ],
  fetchedAtMs: 1_795_959_000_000,
};

test('pane draws both reset countdowns and the last-query clock', async () => {
  const fetched = new Date(futureQuota.fetchedAtMs);
  const hh = String(fetched.getHours()).padStart(2, '0');
  const mm = String(fetched.getMinutes()).padStart(2, '0');
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'ok', totals, quota: null, note: '' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(futureQuota);
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });
  // 倒计时由一个假时钟的「现在」算出来，数值随宿主假时钟变化，只钉住形状与百分比。
  expect(find(site, { text: /5 小时剩余 62%，\d+ 小时( \d+ 分)?后重置/ })).toBeDefined();
  expect(find(site, { text: /周剩余 83%，\d+ 小时( \d+ 分)?后重置/ })).toBeDefined();
  expect(find(site, { text: `最近查询 ${hh}:${mm}` })).toBeDefined();
});

// v2：provider 感知的额度。

test('the band shows only the first two windows of a three-window provider', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'ok', totals, quota: openCodeQuota, note: '', quotaNote: '' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(openCodeQuota);
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });
  expect(find(site, { text: '5h 91%' })).toBeDefined();
  expect(find(site, { text: '周 80%' })).toBeDefined();
  expect(find(site, { text: '月 90%' })).toBe(undefined);
});

test('no-provider hides the quota section in the band and the pane', async () => {
  const fake = async (server: string, tool: string) => {
    if (tool === 'session_stats') return reply({ ok: true, ...totals });
    // 未注册的 provider 也带着自己的标识：它不是 MiniMax，所以连 Key 表单都不能出现。
    if (tool === 'provider_quota') return reply({ ok: false, reason: 'no-provider', provider: 'anthropic', label: '' });
    return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
  };

  const band = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'ok', totals, quota, note: '', quotaNote: '' } },
    mcp: fake,
  });
  expect(find(band, { text: /5h / })).toBe(undefined);
  expect(find(band, { text: '额度过期' })).toBe(undefined);
  expect(find(band, { text: 'Key 失效' })).toBe(undefined);

  const pane = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'ok', totals, quota, note: '', quotaNote: '' } },
    mcp: fake,
  });
  expect(find(pane, { text: '会话状态' })).toBeDefined();
  // 描述行里也有「套餐额度」四个字，用锚点只匹配分组标题。
  expect(find(pane, { text: /^套餐额度$/ })).toBe(undefined);
  expect(find(pane, { text: /5 小时剩余/ })).toBe(undefined);
  expect(find(pane, { label: '刷新' })).toBe(undefined);
  expect(find(pane, { text: /最近查询/ })).toBe(undefined);
});

test('a zai result renders the provider, the plan and the tool window in the pane', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: {
      hud: { status: 'ok', totals, quota: null, note: '' },
    },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(zaiQuota);
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });
  expect(find(site, { text: 'Zai GLM · max' })).toBeDefined();
  expect(find(site, { text: /5 小时剩余 91%/ })).toBeDefined();
  expect(find(site, { text: /周剩余 7%/ })).toBeDefined();
  expect(find(site, { text: /工具调用剩余 87%/ })).toBeDefined();
  expect(find(site, { label: '刷新' })).toBeDefined();
  expect(find(site, { type: 'Input' })).toBe(undefined);
  expect(find(site, { label: '保存' })).toBe(undefined);
});

test('a non-minimax provider without a key shows the hint sentence and no input', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: {
      hud: { status: 'ok', totals, quota: null, note: '' },
    },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') {
        // 「没有 Key」也带着 provider：卡片归属只看这条结果，不看激活时的模型。
        return reply({ ok: false, reason: 'no-key', provider: 'custom_provider:zai', label: 'Zai GLM' });
      }
      // 即使存过 MiniMax 的 Key，也不能在 zai 的卡片里回显或露出表单。
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });
  expect(find(site, { text: '未在 app 配置中找到该 provider 的 Key。' })).toBeDefined();
  expect(find(site, { type: 'Input' })).toBe(undefined);
  expect(find(site, { label: '保存' })).toBe(undefined);
  expect(find(site, { text: /未配置订阅 Key/ })).toBe(undefined);
  expect(find(site, { text: /Key 已配置/ })).toBe(undefined);
});

// MF4：卡片归属只认「最近一次 provider_quota 结果」。`state.provider` 曾在激活时只写一次，
// 会话中途换 provider 后表单就开在了别人的卡片上（也正是那把跨 provider 的 Key 的来路）。

test('a stale seeded provider cannot open the MiniMax form on another card', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: {
      hud: { status: 'ok', totals, quota: null, note: '' },
      // 上一次绘制留下的 provider；最近一次结果已经换到 OpenCode。
      provider: 'minimax',
    },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') {
        return reply({ ok: false, reason: 'no-key', provider: 'custom_provider:opencode-go', label: 'OpenCode Go' });
      }
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });
  expect(find(site, { type: 'Input' })).toBe(undefined);
  expect(find(site, { label: '保存' })).toBe(undefined);
  expect(find(site, { text: '未在 app 配置中找到该 provider 的 Key。' })).toBeDefined();
});

test('a switch to MiniMax brings the key form back', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: {
      hud: { status: 'ok', totals, quota: null, note: '' },
      // 上一次绘制还是 OpenCode；最近一次结果是 MiniMax 且没有 Key。
      provider: 'custom_provider:opencode-go',
    },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(minimaxNoKey);
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });
  expect(find(site, { type: 'Input' })).toBeDefined();
  expect(find(site, { label: '保存' })).toBeDefined();
  expect(find(site, { text: '未配置订阅 Key，额度不可查。' })).toBeDefined();
});

test('a provider switch on refresh retargets the card', async () => {
  let quotaCalls = 0;
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'ok', totals, quota: null, note: '' } },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') {
        quotaCalls += 1;
        return quotaCalls === 1 ? reply(minimaxNoKey) : reply(openCodeQuota);
      }
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });

  // 第一帧：MiniMax 没有 Key，表单在场。
  expect(find(site, { type: 'Input' })).toBeDefined();
  await press(site, { label: '刷新' });

  // 刷新时模型已经换成 OpenCode：表单收起，卡片换成 OpenCode 的窗口。
  expect(quotaCalls).toBe(2);
  expect(site.state().provider).toBe('custom_provider:opencode-go');
  expect(find(site, { type: 'Input' })).toBe(undefined);
  expect(find(site, { text: 'OpenCode Go' })).toBeDefined();
  expect(find(site, { text: /5 小时剩余 91%/ })).toBeDefined();
});

// v3 详情页：模型行、主会话与子代理拆分、上下文卡片。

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
    id: 'mcode-usage-viewer',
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
  // 宿主会用一个默认 session.model 覆盖播种值；断言「面板显示的就是 state 里的模型」而不是某个固定串。
  const shownModel = String(site.state().model ?? '');
  expect(shownModel.length > 0).toBe(true);
  expect(find(site, { text: shownModel })).toBeDefined();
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
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'ok', totals: alone, quota: null, note: '', quotaNote: '' }, model: 'minimax/MiniMax-M3' },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...alone });
      if (tool === 'provider_quota') return reply(minimaxNoKey);
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });
  expect(find(site, { text: /子代理：/ })).toBe(undefined);
});

const balanceQuota = {
  ok: true,
  provider: 'custom_provider:deepseek',
  kind: 'balance',
  adapter: 'deepseek',
  label: 'DeepSeek',
  balance: { amount: 42.1, currency: 'CNY' },
  fetchedAtMs: 1,
};

test('formatMoney and balanceLabel stay readable for every currency', () => {
  expect(formatMoney(42.1, 'CNY')).toBe('¥42.10');
  expect(formatMoney(12.5, 'USD')).toBe('$12.50');
  expect(formatMoney(3, 'EUR')).toBe('3.00 EUR');
  expect(balanceLabel(null)).toBe(undefined);
  expect(balanceLabel({ amount: 42.1, currency: 'CNY' })).toBe('余额 ¥42.10');
});

test('the band shows a balance instead of quota windows', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'ok', totals, quota: balanceQuota, note: '', quotaNote: '' } },
  });
  expect(find(site, { text: '余额 ¥42.10' })).toBeDefined();
  expect(find(site, { text: /5h / })).toBe(undefined);
});

test('the pane shows one balance line and no reset countdown', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'ok', totals, quota: balanceQuota, note: '', quotaNote: '' }, model: 'custom_provider:deepseek/deepseek-chat' },
    mcp: async (server, tool) => {
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(balanceQuota);
      return reply({ ok: true, hasKey: false, keyHint: '', region: 'cn' });
    },
  });
  expect(find(site, { text: 'DeepSeek' })).toBeDefined();
  expect(find(site, { text: '余额 ¥42.10' })).toBeDefined();
  expect(find(site, { text: /后重置/ })).toBe(undefined);
});

test('a stale balance keeps the amount and says it is expired', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'ok', totals, quota: balanceQuota, note: '', quotaNote: 'network' } },
  });
  expect(find(site, { text: '余额 ¥42.10' })).toBeDefined();
  expect(find(site, { text: '额度过期' })).toBeDefined();
});

// 更新提示：状态条最多挂一个 Tag，不加按钮；安装与回滚在详情页。

const availableUpdate = {
  ok: true,
  currentVersion: '0.1.2',
  autoCheck: true,
  devMode: false,
  latest: { version: '0.2.0', notes: '- 新增版本管理', publishedAt: '2026-11-30' },
  available: true,
  checkedAt: 1796000000000,
  backup: null,
};

function updateMcp(update: unknown) {
  return async (_server: string, tool: string) => {
    if (tool === 'update_status') return reply(update);
    if (tool === 'session_stats') return reply({ ok: true, ...totals });
    if (tool === 'provider_quota') return reply(quota);
    return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn', autoCheck: true });
  };
}

test('an available release adds exactly one update tag', async () => {
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'idle', totals: null, quota: null, note: '' }, update: { ...EMPTY_UPDATE } },
    mcp: updateMcp(availableUpdate),
  });
  expect(find(site, { text: '新版 0.2.0' })).toBeDefined();
  expect(find(site, { key: 'update-available' })).toBeDefined();
  const buttons = findAll(site, { type: 'Button' }).map((node) => (node.node as { key?: string }).key);
  expect(buttons).toEqual(['refresh', 'open']);
});

test('an installed but unloaded version asks for a restart', async () => {
  // 重启判断读的是服务进程启动时报告的 runningVersion，不是宿主注入的版本。
  const pending = { ...availableUpdate, currentVersion: '0.3.0', runningVersion: '0.2.0', available: false, latest: { version: '0.3.0', notes: '', publishedAt: '' } };
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'idle', totals: null, quota: null, note: '' }, update: { ...EMPTY_UPDATE } },
    mcp: updateMcp(pending),
  });
  expect(find(site, { text: '待重启' })).toBeDefined();
  expect(find(site, { key: 'update-restart' })).toBeDefined();
});

// 宿主注入的版本与清单版本不一致时，状态条曾经一直显示「待重启」。现在以服务进程启动时
// 读到的版本为准：它和磁盘版本相同，就说明代码已经是新的，不需要重启。
test('a mismatched host version alone does not ask for a restart', async () => {
  const healthy = { ...availableUpdate, currentVersion: '0.2.0', runningVersion: '0.2.0', available: false, latest: { version: '0.2.0', notes: '', publishedAt: '' } };
  const site = await mount({
    register,
    site: 'above-prompt',
    state: { hud: { status: 'idle', totals: null, quota: null, note: '' }, update: { ...EMPTY_UPDATE } },
    mcp: updateMcp(healthy),
  });
  expect(find(site, { key: 'update-restart' })).toBe(undefined);
  expect(find(site, { text: '待重启' })).toBe(undefined);
});

// 详情页的「版本与更新」卡片：状态条只挂一个 Tag，安装、回滚、检查与开关都在这一张卡里。

test('the pane card shows an available release and its notes', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'ok', totals, quota, note: '' }, update: { ...EMPTY_UPDATE } },
    mcp: updateMcp(availableUpdate),
  });
  expect(find(site, { text: '最新 v0.2.0' })).toBeDefined();
  expect(find(site, { text: '- 新增版本管理' })).toBeDefined();
  expect(find(site, { key: 'install-update' })).toBeDefined();
  expect(find(site, { key: 'check-update' })).toBeDefined();
});

test('dev mode hides install and explains why', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'ok', totals, quota, note: '' }, update: { ...EMPTY_UPDATE } },
    mcp: updateMcp({ ...availableUpdate, devMode: true }),
  });
  expect(find(site, { text: '开发预览不参与自动更新' })).toBeDefined();
  expect(find(site, { key: 'install-update' })).toBe(undefined);
  // 开发预览谈不上下次自动检查，开关整块不画；手动检查仍然保留。
  expect(find(site, { key: 'auto-check-update' })).toBe(undefined);
  expect(find(site, { key: 'check-update' })).toBeDefined();
});

test('a backup surfaces the rollback button', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'ok', totals, quota, note: '' }, update: { ...EMPTY_UPDATE } },
    mcp: updateMcp({ ...availableUpdate, currentVersion: '0.2.0', available: false, latest: { version: '0.2.0', notes: '', publishedAt: '' }, backup: { version: '0.1.2' } }),
  });
  expect(find(site, { key: 'rollback-update' })).toBeDefined();
});

// 服务器拒写配置走的是正常返回（`{ ok: false, reason: 'io' }`），不是抛错：开关必须回弹并说明。
test('a rejected auto-check write flips the switch back and toasts', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'ok', totals, quota, note: '' }, update: { ...EMPTY_UPDATE } },
    mcp: async (server, tool) => {
      if (tool === 'update_status') return reply(availableUpdate);
      if (tool === 'set_config') return reply({ ok: false, reason: 'io' });
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(quota);
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });
  expect((site.state().update as { autoCheck: boolean }).autoCheck).toBe(true);

  await press(site, { key: 'auto-check-update' }, false);

  // 没有真的落盘：界面必须回到原值，否则用户以为已经关掉了自动检查。
  expect((site.state().update as { autoCheck: boolean }).autoCheck).toBe(true);
  expect(site.effects.map((effect) => (effect.type === 'ui.toast' ? effect.text : ''))).toEqual([
    '自动检查设置保存失败',
  ]);
});

// 安装失败和联网检查失败共用 `failed` 状态：句子必须说「更新失败」，不能报成「检查失败」。
test('a failed install says 更新失败 instead of 检查失败', async () => {
  let installs = 0;
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'ok', totals, quota, note: '' }, update: { ...EMPTY_UPDATE } },
    mcp: async (server, tool) => {
      if (tool === 'update_status') return reply(availableUpdate);
      if (tool === 'install_update') {
        installs += 1;
        return reply({ ok: false, reason: 'verify' });
      }
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(quota);
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });

  await press(site, { key: 'install-update' });

  expect(installs).toBe(1);
  expect(find(site, { text: '更新失败（更新包校验失败）' })).toBeDefined();
  expect(find(site, { text: /检查失败/ })).toBe(undefined);
  expect((site.state().update as { failedAction: string }).failedAction).toBe('install');
  // 缓存里的新版还在：安装按钮不能收起来，否则用户只能先去点一次「检查更新」才能重试。
  expect(find(site, { key: 'install-update' })).toBeDefined();
  expect(site.effects.map((effect) => (effect.type === 'ui.toast' ? effect.text : ''))).toEqual([
    '更新失败：更新包校验失败，未改动文件',
  ]);
});

// 安装走 MCP 调用，宿主超时或进程中断时客户端只知道「没拿到可用结果」：服务端可能仍在写文件，
// 此时说「未改动文件」是假话。文案改成让用户用「检查更新」确认实际结果。
// 超时会让调用直接抛错，半截响应则解析失败，两者落进同一个 catch。
test('an interrupted install asks the user to re-check instead of claiming untouched files', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'ok', totals, quota, note: '' }, update: { ...EMPTY_UPDATE } },
    mcp: async (server, tool) => {
      if (tool === 'update_status') return reply(availableUpdate);
      if (tool === 'install_update') {
        // 非 JSON 文本：结果不可读，和调用被中断一样拿不到 {ok, reason}。
        return { content: [{ type: 'text', text: 'upstream request timed out' }] } as McpResult;
      }
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(quota);
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });

  await press(site, { key: 'install-update' });

  expect(site.effects.map((effect) => (effect.type === 'ui.toast' ? effect.text : ''))).toEqual([
    '更新请求超时或中断，请用「检查更新」确认结果',
  ]);
});

// 检查失败不能把「缓存里有一个可装的新版」一起丢掉：卡片要同时说清失败，并继续给安装入口。
test('a failed check with a cached newer release still offers install', async () => {
  const site = await mount({
    register,
    site: 'pane',
    id: 'mcode-usage-viewer',
    state: { hud: { status: 'ok', totals, quota, note: '' }, update: { ...EMPTY_UPDATE } },
    mcp: async (server, tool) => {
      if (tool === 'update_status') return reply(availableUpdate);
      if (tool === 'check_update') return reply({ ok: false, reason: 'network' });
      if (tool === 'session_stats') return reply({ ok: true, ...totals });
      if (tool === 'provider_quota') return reply(quota);
      return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
    },
  });

  await press(site, { key: 'check-update' });

  expect((site.state().update as { available: boolean }).available).toBe(true);
  expect(find(site, { text: '检查失败（网络不可用）' })).toBeDefined();
  expect(find(site, { key: 'install-update' })).toBeDefined();
});

// 自动检查的触发条件：关掉开关或处在开发预览时一次都不请求；开着则恰好一次。
test('session start auto-checks once only when enabled outside dev mode', async () => {
  const cases = [
    { label: 'autoCheck off', status: { ...availableUpdate, autoCheck: false }, expected: 0 },
    { label: 'dev mode', status: { ...availableUpdate, devMode: true }, expected: 0 },
    { label: 'enabled', status: availableUpdate, expected: 1 },
  ];
  for (const item of cases) {
    let checks = 0;
    const site = await mount({
      register,
      site: 'above-prompt',
      clock: 'fake',
      state: { hud: { status: 'idle', totals: null, quota: null, note: '' }, update: { ...EMPTY_UPDATE } },
      mcp: async (server, tool) => {
        if (tool === 'update_status') return reply(item.status);
        if (tool === 'check_update') {
          checks += 1;
          return reply({ ok: true, currentVersion: '0.1.2', latestVersion: '0.2.0', available: true, notes: '', checkedAt: 1 });
        }
        if (tool === 'session_stats') return reply({ ok: true, ...totals });
        if (tool === 'provider_quota') return reply(quota);
        return reply({ ok: true, hasKey: true, keyHint: 'sk-cp-…wxyz', region: 'cn' });
      },
    });

    // 自动检查延后 1.5 秒，避免和首帧抢时间；推进假时钟让它到点。
    await site.advance(2000);
    expect(checks).toBe(item.expected);
  }
});
