import type { Register, RenderTree } from '@minimax/mcode-plugin-extension';
import { Box, Button, Tag } from '@minimax/mcode-plugin-extension/ui';

import { formatCount, formatTps, hitTone, quotaLabel, quotaNeedsWarning } from './format';
import { hudAfterQuota, hudAfterStats, nextQuotaDelay } from './hud';
import type { HudState } from './hud';

export { state } from './state';

// The host statically scans this module and rejects any `ctx` that is destructured, aliased or
// passed on: every `ctx.<domain>.<method>(…)` call has to stay inline in a hook body.

function payloadOf(result: { content: readonly { type: string; text?: string }[] }): any {
  const body = result.content.map((part) => (part.type === 'text' && part.text ? part.text : '')).join('');
  return JSON.parse(body);
}

let quotaDelayMs = 300_000;
let nextQuotaAt = 0;

const tag = (key: string, label: string, warning = false) =>
  warning ? Tag({ key, label, tone: 'warning' }) : Tag({ key, label });

export const register: Register = (on) => {
  on('session.start', async (ctx) => {
    try {
      const data = payloadOf(await ctx.mcp.call('hud', 'session_stats', { sessionId: ctx.session.id }));
      const hud = ctx.state.get('hud') as HudState;
      await ctx.state.set('hud', hudAfterStats(hud, data));
    } catch {
      const hud = ctx.state.get('hud') as HudState;
      await ctx.state.set('hud', hudAfterStats(hud, { ok: false, reason: 'mcp' }));
    }

    try {
      const data = payloadOf(await ctx.mcp.call('hud', 'plan_quota', {}));
      const hud = ctx.state.get('hud') as HudState;
      await ctx.state.set('hud', hudAfterQuota(hud, data));
      quotaDelayMs = nextQuotaDelay(quotaDelayMs, data);
    } catch {
      const hud = ctx.state.get('hud') as HudState;
      await ctx.state.set('hud', hudAfterQuota(hud, { ok: false, reason: 'network' }));
      quotaDelayMs = nextQuotaDelay(quotaDelayMs, { ok: false, reason: 'network' });
    }

    nextQuotaAt = ctx.clock.now() + quotaDelayMs;
    // `session.start` runs once per activation, so this is exactly one poller per activation,
    // bound to that activation's own `ctx`. A module-level flag cannot express that: module state
    // is process-wide, so it would starve every later conversation of its poller. A WeakSet keyed
    // by `ctx` is not available either — `ctx` must not be passed to a helper (the validator
    // rejects any `ctx` reference that is not `ctx.<domain>.<method>`), so it cannot be a key.
    ctx.clock.every(60_000, async () => {
      if (ctx.clock.now() < nextQuotaAt) return;
      try {
        const data = payloadOf(await ctx.mcp.call('hud', 'plan_quota', {}));
        const hud = ctx.state.get('hud') as HudState;
        await ctx.state.set('hud', hudAfterQuota(hud, data));
        quotaDelayMs = nextQuotaDelay(quotaDelayMs, data);
      } catch {
        const hud = ctx.state.get('hud') as HudState;
        await ctx.state.set('hud', hudAfterQuota(hud, { ok: false, reason: 'network' }));
        quotaDelayMs = nextQuotaDelay(quotaDelayMs, { ok: false, reason: 'network' });
      }
      nextQuotaAt = ctx.clock.now() + quotaDelayMs;
    });
  });

  on('turn.complete', async (ctx) => {
    try {
      const data = payloadOf(await ctx.mcp.call('hud', 'session_stats', { sessionId: ctx.session.id }));
      const hud = ctx.state.get('hud') as HudState;
      await ctx.state.set('hud', hudAfterStats(hud, data));
    } catch {
      const hud = ctx.state.get('hud') as HudState;
      await ctx.state.set('hud', hudAfterStats(hud, { ok: false, reason: 'mcp' }));
    }
  });

  on('ui.render', { site: 'above-prompt' }, async (ctx, e, next) => {
    const hud = ctx.state.get('hud') as HudState;
    const row: RenderTree[] = [];

    if (hud.status === 'ok' || hud.status === 'stale') {
      const totals = hud.totals;
      if (totals && totals.turns > 0) {
        row.push(tag('hit', `缓存 ${Math.round(totals.hitRate)}%`, hitTone(totals.hitRate) === 'warning'));
        row.push(tag('tps', formatTps(totals.tps)));
        row.push(tag('io', `入 ${formatCount(totals.input + totals.cacheRead)} · 出 ${formatCount(totals.output)}`));
      } else if (hud.status === 'stale') {
        row.push(tag('none', '—'));
      }
      // 没有 Key 时额度段整段隐藏；失败原因记在 `quotaNote`，上一次成功的对象只在临时故障时保留。
      const quotaView = hud.quotaNote === 'no-key' ? null : hud.quota;
      const label = quotaLabel(quotaView);
      if (label) row.push(tag('quota', label, quotaNeedsWarning(quotaView)));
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
