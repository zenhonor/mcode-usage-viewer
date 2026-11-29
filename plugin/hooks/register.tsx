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

// The host statically scans this module and rejects any `ctx` that is destructured, aliased or
// passed on: every `ctx.<domain>.<method>(…)` call has to stay inline in a hook body. So the
// transitions below are pure value→value helpers that never see `ctx`.

function payloadOf(result: { content: readonly { type: string; text?: string }[] }): any {
  const body = result.content.map((part) => (part.type === 'text' && part.text ? part.text : '')).join('');
  return JSON.parse(body);
}

// The state registry narrows `totals`/`quota` to the literal default `null`, so the helpers that
// produce the next `hud` value return `any`: they are the single untyped write boundary, exactly
// where the brief used `ctx: any` before the host forced the calls inline.
function hudAfterStats(hud: HudState, data: any): any {
  if (data?.ok) {
    return { ...hud, status: data.turns > 0 ? 'ok' : 'idle', totals: data, note: '' };
  }
  return { ...hud, status: hud.totals ? 'stale' : 'failed', note: String(data?.reason ?? '') };
}

function hudAfterQuota(hud: HudState, data: any): any {
  if (data?.ok) return { ...hud, quota: data, quotaNote: '' };
  // 保留上一次成功的额度，只记下这次的失败原因，避免数字闪成 0 或消失。
  return { ...hud, quota: hud.quota, quotaNote: String(data?.reason ?? 'network') };
}

function nextQuotaDelay(delayMs: number, data: any): number {
  if (data?.ok) return 300_000;
  if (data?.reason === 'no-key') return delayMs;
  return Math.min(delayMs * 2, 1_800_000);
}

let quotaDelayMs = 300_000;
let nextQuotaAt = 0;

const tag = (key: string, label: string, warning = false) =>
  warning ? Tag({ key, label, tone: 'warning' }) : Tag({ key, label });

export const register: Register = (on) => {
  on('session.start', async (ctx) => {
    const hud = ctx.state.get('hud') as HudState;
    try {
      const data = payloadOf(await ctx.mcp.call('hud', 'session_stats', { sessionId: ctx.session.id }));
      await ctx.state.set('hud', hudAfterStats(hud, data));
    } catch {
      await ctx.state.set('hud', hudAfterStats(hud, { ok: false, reason: 'mcp' }));
    }

    const quotaHud = ctx.state.get('hud') as HudState;
    try {
      const data = payloadOf(await ctx.mcp.call('hud', 'plan_quota', {}));
      await ctx.state.set('hud', hudAfterQuota(quotaHud, data));
      quotaDelayMs = nextQuotaDelay(quotaDelayMs, data);
    } catch {
      await ctx.state.set('hud', hudAfterQuota(quotaHud, { ok: false, reason: 'network' }));
      quotaDelayMs = nextQuotaDelay(quotaDelayMs, { ok: false, reason: 'network' });
    }

    nextQuotaAt = ctx.clock.now() + quotaDelayMs;
    ctx.clock.every(60_000, async () => {
      if (ctx.clock.now() < nextQuotaAt) return;
      const tickHud = ctx.state.get('hud') as HudState;
      try {
        const data = payloadOf(await ctx.mcp.call('hud', 'plan_quota', {}));
        await ctx.state.set('hud', hudAfterQuota(tickHud, data));
        quotaDelayMs = nextQuotaDelay(quotaDelayMs, data);
      } catch {
        await ctx.state.set('hud', hudAfterQuota(tickHud, { ok: false, reason: 'network' }));
        quotaDelayMs = nextQuotaDelay(quotaDelayMs, { ok: false, reason: 'network' });
      }
      nextQuotaAt = ctx.clock.now() + quotaDelayMs;
    });
  });

  on('turn.complete', async (ctx) => {
    const hud = ctx.state.get('hud') as HudState;
    try {
      const data = payloadOf(await ctx.mcp.call('hud', 'session_stats', { sessionId: ctx.session.id }));
      await ctx.state.set('hud', hudAfterStats(hud, data));
    } catch {
      await ctx.state.set('hud', hudAfterStats(hud, { ok: false, reason: 'mcp' }));
    }
  });

  on('ui.render', { site: 'above-prompt' }, async (ctx, e, next) => {
    const hud = ctx.state.get('hud') as HudState;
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
