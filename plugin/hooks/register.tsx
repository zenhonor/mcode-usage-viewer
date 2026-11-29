import type { Register, RenderTree } from '@minimax/mcode-plugin-extension';
import { Box, Button, Tag } from '@minimax/mcode-plugin-extension/ui';

import { formatCount, formatTps, hitTone, quotaLabel, quotaNeedsWarning } from './format';

export { state } from './state';

type Totals = {
  turns: number;
  input: number;
  cacheRead: number;
  output: number;
  hitRate: number;
  tps: number | null;
  durationMs: number;
};

type HudState = {
  status: 'idle' | 'ok' | 'stale' | 'failed';
  totals: Totals | null;
  quota: any;
  note: string;
  quotaNote: string;
};

function payloadOf(result: { content: readonly { type: string; text?: string }[] }): any {
  const body = result.content.map((part) => (part.type === 'text' && part.text ? part.text : '')).join('');
  return JSON.parse(body);
}

const tag = (key: string, label: string, warning = false) =>
  warning ? Tag({ key, label, tone: 'warning' }) : Tag({ key, label });

export const register: Register = (on) => {
  const readHud = (ctx: any): HudState => ctx.state.get('hud') as HudState;

  const refreshStats = async (ctx: any) => {
    const hud = readHud(ctx);
    try {
      const data = payloadOf(await ctx.mcp.call('hud', 'session_stats', { sessionId: ctx.session.id }));
      if (data?.ok) {
        await ctx.state.set('hud', {
          ...hud,
          status: data.turns > 0 ? 'ok' : 'idle',
          totals: data,
          note: '',
        });
        return;
      }
      await ctx.state.set('hud', { ...hud, status: hud.totals ? 'stale' : 'failed', note: String(data?.reason ?? '') });
    } catch {
      await ctx.state.set('hud', { ...hud, status: hud.totals ? 'stale' : 'failed', note: 'mcp' });
    }
  };

  let quotaDelayMs = 300_000;
  let nextQuotaAt = 0;

  const refreshQuota = async (ctx: any) => {
    const hud = readHud(ctx);
    try {
      const data = payloadOf(await ctx.mcp.call('hud', 'plan_quota', {}));
      if (data?.ok) {
        quotaDelayMs = 300_000;
        await ctx.state.set('hud', { ...hud, quota: data, quotaNote: '' });
        return true;
      }
      // 保留上一次成功的额度，只记下这次的失败原因，避免数字闪成 0 或消失。
      await ctx.state.set('hud', { ...hud, quota: hud.quota, quotaNote: String(data?.reason ?? 'network') });
      if (data?.reason !== 'no-key') quotaDelayMs = Math.min(quotaDelayMs * 2, 1_800_000);
      return false;
    } catch {
      await ctx.state.set('hud', { ...hud, quota: hud.quota, quotaNote: 'network' });
      quotaDelayMs = Math.min(quotaDelayMs * 2, 1_800_000);
      return false;
    }
  };

  on('session.start', async (ctx) => {
    await refreshStats(ctx);
    await refreshQuota(ctx);
    nextQuotaAt = ctx.clock.now() + quotaDelayMs;
    ctx.clock.every(60_000, async () => {
      if (ctx.clock.now() < nextQuotaAt) return;
      await refreshQuota(ctx);
      nextQuotaAt = ctx.clock.now() + quotaDelayMs;
    });
  });

  on('turn.complete', async (ctx) => {
    await refreshStats(ctx);
  });

  on('ui.render', { site: 'above-prompt' }, async (ctx, e, next) => {
    const hud = readHud(ctx);
    const row: RenderTree[] = [];

    if ((hud.status === 'ok' || hud.status === 'stale') && hud.totals) {
      const totals = hud.totals;
      if (totals.turns > 0) {
        row.push(tag('hit', `缓存 ${Math.round(totals.hitRate)}%`, hitTone(totals.hitRate) === 'warning'));
        row.push(tag('tps', formatTps(totals.tps)));
        row.push(tag('io', `入 ${formatCount(totals.input + totals.cacheRead)} · 出 ${formatCount(totals.output)}`));
      }
      const label = quotaLabel(hud.quota);
      if (label) row.push(tag('quota', label, quotaNeedsWarning(hud.quota)));
      if (hud.status === 'stale') row.push(tag('stale', '过期'));
    } else if (hud.status === 'failed') {
      row.push(tag('none', '—'));
    }

    row.push(
      Button({
        key: 'open',
        label: '详情',
        icon: 'list',
        variant: 'plain',
        onPress: () => ctx.ui.open({ id: 'session-hud', title: '会话状态', focus: true }),
      }),
    );

    return Box({
      direction: 'column',
      gap: '1',
      children: [
        Box({ direction: 'row', wrap: true, gap: '2', align: 'center', children: row }),
        await next(),
      ],
    });
  });
};
