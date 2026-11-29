import type { Register, RenderTree } from '@minimax/mcode-plugin-extension';
import { Box, Button, Input, Tag, Text } from '@minimax/mcode-plugin-extension/ui';

import {
  formatClock,
  formatCount,
  formatResetCountdown,
  formatTps,
  hitTone,
  quotaLabel,
  quotaNeedsWarning,
} from './format';
import { hudAfterQuota, hudAfterStats, nextQuotaDelay } from './hud';
import type { HudState, Totals } from './hud';

export { state } from './state';

// The host statically scans this module and rejects any `ctx` that is destructured, aliased or
// passed on: every `ctx.<domain>.<method>(…)` call has to stay inline in a hook body.

type RecentTurn = {
  atMs: number;
  input: number;
  cacheRead: number;
  output: number;
  tps: number | null;
};

// `Totals` covers the sums the band needs; the server also sends the per-turn tail it draws in the
// pane. Declared here instead of widening `hud.ts` so the pure transitions stay untouched.
type TotalsView = Totals & { recent?: readonly RecentTurn[] };

function payloadOf(result: { content: readonly { type: string; text?: string }[] }): any {
  const body = result.content.map((part) => (part.type === 'text' && part.text ? part.text : '')).join('');
  return JSON.parse(body);
}

// Error codes come from the MCP server; the pane shows a sentence, never a raw stack.
function reasonText(code: string): string {
  if (code === 'no-key') return '未配置订阅 Key';
  if (code === 'unauthorized') return 'Key 无效或已过期';
  if (code === 'network') return '网络不可用';
  if (code === 'db-missing') return '找不到会话数据库';
  if (code === 'db-busy') return '会话数据库正忙';
  if (code === 'unsupported-runtime') return '当前运行时不受支持';
  if (code === 'parse') return '数据格式无法解析';
  if (code === 'io') return '配置文件读写出错';
  if (code === 'mcp') return 'MCP 调用失败';
  return code || '未知原因';
}

// 状态标签只跟最近一次额度查询的结果走：`unauthorized` 绝不能配上一个绿色的「已连接」。
function quotaTag(label: string | undefined, quotaNote: string): RenderTree {
  if (quotaNote === 'unauthorized') return Tag({ key: 'quota-state', label: 'Key 无效', tone: 'danger' });
  if (quotaNote === 'no-key') return Tag({ key: 'quota-state', label: '未配置' });
  if (quotaNote) return Tag({ key: 'quota-state', label: '额度异常', tone: 'warning' });
  if (label) return Tag({ key: 'quota-state', label: '已连接', tone: 'success' });
  return Tag({ key: 'quota-state', label: '未配置' });
}

let quotaDelayMs = 300_000;
let nextQuotaAt = 0;

const tag = (key: string, label: string, warning = false) =>
  warning ? Tag({ key, label, tone: 'warning' }) : Tag({ key, label });

export const register: Register = (on) => {
  on('session.start', async (ctx) => {
    // 上一次激活里没保存成功的明文 Key 不能跨激活留在 state 里。
    try {
      await ctx.state.set('keyInput', '');
    } catch {
      // A failed clear must not block activation.
    }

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

    // The pane draws the masked hint from state, so the read has to land here, not in the drawing.
    // A failed read keeps the last hint: a transient MCP error must not flip the pane back to
    // "not configured" and invite the user to overwrite a working key.
    try {
      const data = payloadOf(await ctx.mcp.call('hud', 'get_config', {}));
      if (data?.ok) await ctx.state.set('keyHint', String(data?.keyHint ?? ''));
    } catch {
      // Keep the previous hint.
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

  on('ui.render', { site: 'pane', id: 'session-hud' }, async (ctx, e, next) => {
    // 绘制只读 state：所有 MCP 调用与 state 写入都在下面 Button / Input 的回调里。
    const hud = ctx.state.get('hud') as HudState;
    const totals = hud.totals as TotalsView | null;
    const quota = hud.quota;
    const label = quotaLabel(quota);
    const quotaNote = String(hud.quotaNote ?? '');
    // 倒计时需要一个「现在」；`clock.now()` 是绘图里允许的纯读取。
    const nowMs = ctx.clock.now();
    const keyHint = ctx.state.get('keyHint');
    // A live quota proves the key exists even when the `get_config` read failed on activation.
    const hasKey = keyHint !== '' || Boolean(label);
    // Key 缺失、被外部清空、或被服务器判定失效时，表单都必须能回来；否则这三种状态都是死路。
    const canEditKey = !hasKey || quotaNote === 'no-key' || quotaNote === 'unauthorized';
    const keyInvalid = quotaNote === 'unauthorized';

    const usageChildren: RenderTree[] = [
      Text({ key: 'usage-title', size: 'sm', weight: 'medium', children: '会话用量' }),
    ];
    if (totals && totals.turns > 0) {
      usageChildren.push(
        Text({
          key: 'usage-io',
          size: 'base',
          tone: 'secondary',
          children: `${totals.turns} 轮 · 入 ${formatCount(totals.input)}（缓存 ${formatCount(totals.cacheRead)}）· 出 ${formatCount(totals.output)}`,
        }),
        Text({
          key: 'usage-rate',
          size: 'base',
          tone: 'secondary',
          children: `缓存命中 ${Math.round(totals.hitRate)}% · ${formatTps(totals.tps)} · 累计 ${Math.round(totals.durationMs / 1000)}s`,
        }),
      );
      if (hud.status === 'stale' && hud.note) {
        usageChildren.push(
          Text({
            key: 'usage-note',
            size: 'sm',
            tone: 'secondary',
            children: `上次读取失败：${reasonText(hud.note)}，显示的是上次结果。`,
          }),
        );
      }
    } else if (hud.status === 'failed') {
      usageChildren.push(
        Text({
          key: 'usage-error',
          size: 'base',
          tone: 'secondary',
          children: `用量读取失败（${reasonText(hud.note)}）。`,
        }),
        Tag({ key: 'usage-failed', label: '读取失败', tone: 'danger' }),
        Button({
          key: 'retry-stats',
          label: '重试',
          icon: 'refresh',
          variant: 'plain',
          onPress: async () => {
            try {
              const data = payloadOf(await ctx.mcp.call('hud', 'session_stats', { sessionId: ctx.session.id }));
              const nextHud = ctx.state.get('hud') as HudState;
              await ctx.state.set('hud', hudAfterStats(nextHud, data));
            } catch {
              const nextHud = ctx.state.get('hud') as HudState;
              await ctx.state.set('hud', hudAfterStats(nextHud, { ok: false, reason: 'mcp' }));
            }
          },
        }),
      );
    } else {
      usageChildren.push(
        Text({ key: 'usage-empty', size: 'base', tone: 'secondary', children: '还没有可用的用量数据' }),
      );
    }

    const quotaChildren: RenderTree[] = [
      Text({ key: 'quota-title', size: 'sm', weight: 'medium', children: '套餐额度' }),
    ];
    if (label) {
      quotaChildren.push(
        Text({ key: 'quota-value', size: 'base', tone: 'secondary', children: label }),
      );
      // 每个窗口一行「剩余百分比 + 重置倒计时」（§6.2-2）；倒计时未知时只画百分比。
      const windows = [
        { key: 'quota-five', name: '5 小时', window: quota?.fiveHour },
        { key: 'quota-week', name: '周', window: quota?.weekly },
      ];
      for (const item of windows) {
        const percent = item.window?.remainingPercent;
        if (percent == null || !Number.isFinite(percent)) continue;
        const countdown = formatResetCountdown(item.window?.resetAtMs ?? null, nowMs);
        quotaChildren.push(
          Text({
            key: item.key,
            size: 'base',
            tone: 'secondary',
            children: countdown
              ? `${item.name}剩余 ${Math.round(percent)}%，${countdown}`
              : `${item.name}剩余 ${Math.round(percent)}%`,
          }),
        );
      }
    }
    // 只画服务器给的掩码提示（`sk-cp-…1234`）；Key 被外部清空时（no-key）不再展示旧提示。
    if (keyHint && quotaNote !== 'no-key') {
      quotaChildren.push(
        Text({ key: 'key-hint', size: 'sm', tone: 'secondary', children: `Key 已配置：${keyHint}` }),
      );
    }
    if (canEditKey) {
      quotaChildren.push(
        Text({
          key: 'quota-none',
          size: 'base',
          tone: 'secondary',
          children: keyInvalid
            ? '订阅 Key 无效或已过期，请重新填写。'
            : '未配置订阅 Key，额度不可查。',
        }),
        quotaTag(label, quotaNote),
      );
    } else if (label) {
      quotaChildren.push(quotaTag(label, quotaNote));
      if (quotaNote) {
        quotaChildren.push(
          Text({
            key: 'quota-note',
            size: 'sm',
            tone: 'secondary',
            children: `上次查询失败：${reasonText(quotaNote)}，显示的是上次结果。`,
          }),
        );
      }
    } else {
      quotaChildren.push(
        Text({
          key: 'quota-error',
          size: 'base',
          tone: 'secondary',
          children: `额度读取失败（${reasonText(quotaNote || 'network')}）。`,
        }),
        quotaTag(label, quotaNote),
        Button({
          key: 'retry-quota',
          label: '重试额度',
          icon: 'refresh',
          variant: 'plain',
          onPress: async () => {
            try {
              const data = payloadOf(await ctx.mcp.call('hud', 'plan_quota', {}));
              const nextHud = ctx.state.get('hud') as HudState;
              await ctx.state.set('hud', hudAfterQuota(nextHud, data));
              quotaDelayMs = nextQuotaDelay(quotaDelayMs, data);
              nextQuotaAt = ctx.clock.now() + quotaDelayMs;
            } catch {
              const nextHud = ctx.state.get('hud') as HudState;
              await ctx.state.set('hud', hudAfterQuota(nextHud, { ok: false, reason: 'network' }));
              quotaDelayMs = nextQuotaDelay(quotaDelayMs, { ok: false, reason: 'network' });
              nextQuotaAt = ctx.clock.now() + quotaDelayMs;
            }
          },
        }),
      );
    }

    if (canEditKey) {
      quotaChildren.push(
        Input({
          key: 'key-input',
          label: '订阅 Key',
          value: String(ctx.state.get('keyInput') ?? ''),
          placeholder: 'sk-cp-…',
          onInput: (value: string) => ctx.state.set('keyInput', value),
        }),
        Button({
          key: 'save-key',
          label: '保存',
          icon: 'check',
          onPress: async () => {
            const draft = String(ctx.state.get('keyInput') ?? '').trim();
            if (!draft) {
              await ctx.ui.toast('先填入订阅 Key');
              return;
            }
            let saved = false;
            let hint = '';
            try {
              // 省略 region：服务器保留已存的区域，不会把 global 用户改回 cn。
              const data = payloadOf(await ctx.mcp.call('hud', 'set_config', { subscriptionKey: draft }));
              saved = Boolean(data?.ok);
              hint = String(data?.keyHint ?? '');
            } catch {
              saved = false;
            }
            if (!saved) {
              await ctx.ui.toast('保存失败，请检查 Key 或稍后重试');
              return;
            }
            // Key 已经落盘：之后的 state 写入失败只影响本页提示，不能把结果报成保存失败。
            try {
              await ctx.state.set('keyHint', hint);
              await ctx.state.set('keyInput', '');
            } catch {
              // 下次激活会重新读回 hint；Key 本身已保存。
            }
            try {
              const data = payloadOf(await ctx.mcp.call('hud', 'plan_quota', {}));
              const nextHud = ctx.state.get('hud') as HudState;
              await ctx.state.set('hud', hudAfterQuota(nextHud, data));
              quotaDelayMs = nextQuotaDelay(quotaDelayMs, data);
              nextQuotaAt = ctx.clock.now() + quotaDelayMs;
              await ctx.ui.toast('已保存，额度已刷新');
            } catch {
              const nextHud = ctx.state.get('hud') as HudState;
              await ctx.state.set('hud', hudAfterQuota(nextHud, { ok: false, reason: 'network' }));
              quotaDelayMs = nextQuotaDelay(quotaDelayMs, { ok: false, reason: 'network' });
              nextQuotaAt = ctx.clock.now() + quotaDelayMs;
              await ctx.ui.toast('已保存，额度查询失败，稍后自动重试');
            }
          },
        }),
      );
    }

    // 底部「最近查询 HH:MM」：只有拿过一次成功结果才有这个时刻（§6.2-2）。
    if (label) {
      const fetched = formatClock(quota?.fetchedAtMs ?? null);
      if (fetched) {
        quotaChildren.push(
          Text({ key: 'quota-fetched', size: 'sm', tone: 'secondary', children: `最近查询 ${fetched}` }),
        );
      }
    }

    // 每一支都保留刷新：未配置 Key 时也能强制重读一次统计与额度。
    quotaChildren.push(
      Button({
        key: 'refresh',
        label: '刷新',
        icon: 'refresh',
        variant: 'plain',
        onPress: async () => {
          try {
            const data = payloadOf(await ctx.mcp.call('hud', 'session_stats', { sessionId: ctx.session.id }));
            const nextHud = ctx.state.get('hud') as HudState;
            await ctx.state.set('hud', hudAfterStats(nextHud, data));
          } catch {
            const nextHud = ctx.state.get('hud') as HudState;
            await ctx.state.set('hud', hudAfterStats(nextHud, { ok: false, reason: 'mcp' }));
          }
          try {
            const data = payloadOf(await ctx.mcp.call('hud', 'plan_quota', {}));
            const nextHud = ctx.state.get('hud') as HudState;
            await ctx.state.set('hud', hudAfterQuota(nextHud, data));
            quotaDelayMs = nextQuotaDelay(quotaDelayMs, data);
            nextQuotaAt = ctx.clock.now() + quotaDelayMs;
          } catch {
            const nextHud = ctx.state.get('hud') as HudState;
            await ctx.state.set('hud', hudAfterQuota(nextHud, { ok: false, reason: 'network' }));
            quotaDelayMs = nextQuotaDelay(quotaDelayMs, { ok: false, reason: 'network' });
            nextQuotaAt = ctx.clock.now() + quotaDelayMs;
          }
        },
      }),
    );

    const recent = totals?.recent?.slice(0, 5) ?? [];
    const recentChildren: RenderTree[] = [
      Text({ key: 'recent-title', size: 'sm', weight: 'medium', children: '最近 5 轮' }),
    ];
    if (recent.length > 0) {
      recent.forEach((turn, index) => {
        recentChildren.push(
          Text({
            key: `turn-${index}`,
            size: 'sm',
            tone: 'secondary',
            children: `${formatCount(turn.input)} 入 / ${formatCount(turn.cacheRead)} 缓存 / ${formatCount(turn.output)} 出 · ${formatTps(turn.tps)}`,
          }),
        );
      });
    } else {
      recentChildren.push(
        Text({ key: 'recent-empty', size: 'sm', tone: 'secondary', children: '暂无记录' }),
      );
    }

    return Box({
      direction: 'column',
      gap: '4',
      children: [
        Text({ size: 'lg', weight: 'semibold', children: '会话状态' }),
        Text({ size: 'sm', tone: 'secondary', children: '本会话的用量与 MiniMax 套餐额度。' }),
        Box({ direction: 'column', border: true, radius: 'md', padding: '4', gap: '3', children: usageChildren }),
        Box({ direction: 'column', border: true, radius: 'md', padding: '4', gap: '3', children: quotaChildren }),
        Box({ direction: 'column', border: true, radius: 'md', padding: '4', gap: '2', children: recentChildren }),
        await next(),
      ],
    });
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
      const quotaNote = String(hud.quotaNote ?? '');
      const quotaView = quotaNote === 'no-key' ? null : hud.quota;
      const label = quotaLabel(quotaView);
      if (quotaNote === 'unauthorized') {
        // Key 失效时上一次的百分比不能再以「当前值」示人，只留一个危险标记（§8）。
        row.push(Tag({ key: 'quota-invalid', label: 'Key 失效', tone: 'danger' }));
      } else if (label) {
        row.push(tag('quota', label, quotaNeedsWarning(quotaView)));
        // 网络或解析失败时数字仍是上次的，必须显式说明它已经过期（§8）。
        if (quotaNote === 'network' || quotaNote === 'parse') row.push(tag('quota-stale', '额度过期'));
      }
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
