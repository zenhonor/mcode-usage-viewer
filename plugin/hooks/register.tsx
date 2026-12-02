import type { Register, RenderTree } from '@minimax/mcode-plugin-extension';
import { Box, Button, Input, Spinner, Switch, Tag, Text } from '@minimax/mcode-plugin-extension/ui';

import {
  CONTEXT_LABELS,
  balanceLabel,
  contextTone,
  formatClock,
  formatCount,
  formatTime,
  formatTps,
  quotaHeading,
  quotaWindows,
  windowDetail,
  windowNeedsWarning,
  windowTagLabel,
} from './format';
import { hudAfterQuota, hudAfterStats, nextQuotaDelay, providerFromResult, quotaDue } from './hud';
import type { HudState, Totals } from './hud';
import {
  updateAfterCheck,
  updateAfterInstall,
  updateAfterRollback,
  updateAfterStatus,
  updateChecking,
  updateInstalling,
  updateRollingBack,
  versionsDiffer,
} from './update';
import type { UpdateFailedAction, UpdateState } from './update';

export { state } from './state';

// The host statically scans this module and rejects any `ctx` that is destructured, aliased or
// passed on: every `ctx.<domain>.<method>(…)` call has to stay inline in a hook body.

type RecentTurn = {
  atMs: number;
  group: 'main' | 'sub';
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
  if (code === 'no-provider') return '当前模型没有可查询额度的 provider';
  if (code === 'network') return '网络不可用';
  if (code === 'db-missing') return '找不到会话数据库';
  if (code === 'db-busy') return '会话数据库正忙';
  if (code === 'unsupported-runtime') return '当前运行时不受支持';
  if (code === 'parse') return '数据格式无法解析';
  if (code === 'io') return '文件读写出错';
  if (code === 'mcp') return 'MCP 调用失败';
  if (code === 'timeout') return '检查超时';
  if (code === 'verify') return '更新包校验失败';
  if (code === 'busy') return '另一个会话正在更新';
  if (code === 'no-backup') return '没有可回滚的备份';
  if (code === 'no-release') return '还没有发布版本';
  if (code === 'rate-limited') return 'GitHub 接口限流，稍后再试';
  if (code === 'dev-mode') return '开发预览不参与自动更新';
  if (code === 'already-current') return '已是最新';
  if (code === 'no-op') return '当前已是备份版本';
  return code || '未知原因';
}

// 安装、回滚、读本地状态和联网检查共用 `failed` 状态，但句子必须分开说：
// 用户看到「检查失败」时不会想到文件已经被换过或回滚过。
function updateFailureLabel(action: UpdateFailedAction): string {
  if (action === 'install') return '更新失败';
  if (action === 'rollback') return '回滚失败';
  if (action === 'status') return '读取失败';
  return '检查失败';
}

// `session.model` 是 `provider/model`；与服务器的 detectProvider 同一条规则（按第一个 `/` 切）。
// 绘图只能读 state，不能读 session，所以激活时把结果写进 state 供详情页分支。
function providerIdOf(model: string): string {
  if (typeof model !== 'string') return '';
  const slash = model.indexOf('/');
  return slash > 0 ? model.slice(0, slash).trim() : '';
}

// 卡片归属的 provider 来自最近一次 `provider_quota` 结果（成功或失败都带），
// 只有结果没带（MCP 调用抛错）时才回落到当前模型。
function providerOfResult(data: any, model: string): string {
  return providerFromResult(data) || providerIdOf(model);
}

let quotaDelayMs = 300_000;
let nextQuotaAt = 0;
// 最近一次查额度时的模型。会话中途切模型后靠它识别变化，不必等退避到点。
let lastModel = '';

export const register: Register = (on) => {
  on('session.start', async (ctx) => {
    // 上一次激活里没保存成功的明文 Key 不能跨激活留在 state 里。
    try {
      await ctx.state.set('keyInput', '');
    } catch {
      // A failed clear must not block activation.
    }

    // 详情页只能从 state 里认 provider；激活时先按模型写一次，之后每次额度查询都会覆盖它。
    try {
      const fromModel = providerIdOf(ctx.session.model);
      if (fromModel) await ctx.state.set('provider', fromModel);
    } catch {
      // Keep the previous provider; a successful quota payload still carries one.
    }

    // 详情页的模型行同样只能读 state。空模型不清掉上一次的值：绘图宁可显示旧模型，
    // 也不要因为一次读不到就把整行抹掉。
    try {
      const model = String(ctx.session.model ?? '');
      if (model) await ctx.state.set('model', model);
    } catch {
      // 模型行缺失不影响其它卡片；下一次激活会重写。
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
      const data = payloadOf(await ctx.mcp.call('hud', 'provider_quota', { model: ctx.session.model }));
      const hud = ctx.state.get('hud') as HudState;
      await ctx.state.set('hud', hudAfterQuota(hud, data));
      await ctx.state.set('provider', providerOfResult(data, ctx.session.model));
      quotaDelayMs = nextQuotaDelay(quotaDelayMs, data);
    } catch {
      const hud = ctx.state.get('hud') as HudState;
      await ctx.state.set('hud', hudAfterQuota(hud, { ok: false, reason: 'network' }));
      await ctx.state.set('provider', providerIdOf(ctx.session.model));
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

    // 更新状态先读本地（不联网）：版本、备份、开发预览标记都从这一条来。开发预览不检查更新，
    // 关掉自动检查的用户也不检查。
    try {
      const data = payloadOf(await ctx.mcp.call('hud', 'update_status', {}));
      const prev = ctx.state.get('update') as UpdateState;
      await ctx.state.set('update', updateAfterStatus(prev, data, ctx.plugin.version));
      if (data?.ok && data.autoCheck !== false && !data.devMode) {
        // 延后 1.5 秒：激活时先把界面画出来，联网检查不占首帧。回调里重读一次 autoCheck，
        // 因为用户可能在等待期间从详情页关掉了自动检查。
        ctx.clock.after(1500, async () => {
          const before = ctx.state.get('update') as UpdateState;
          if (!before.autoCheck) return;
          await ctx.state.set('update', updateChecking(before));
          try {
            const checked = payloadOf(await ctx.mcp.call('hud', 'check_update', { force: false }));
            const current = ctx.state.get('update') as UpdateState;
            await ctx.state.set('update', updateAfterCheck(current, checked));
          } catch {
            const current = ctx.state.get('update') as UpdateState;
            await ctx.state.set('update', updateAfterCheck(current, { ok: false, reason: 'mcp' }));
          }
        });
      }
    } catch {
      // 读不到就只记原因：状态条不显示更新 Tag，详情页据此提示。
      const prev = ctx.state.get('update') as UpdateState;
      await ctx.state.set('update', { ...prev, status: 'failed', reason: 'mcp', failedAction: 'status' });
    }

    nextQuotaAt = ctx.clock.now() + quotaDelayMs;
    lastModel = String(ctx.session.model ?? '');
    // `session.start` runs once per activation, so this is exactly one poller per activation,
    // bound to that activation's own `ctx`. A module-level flag cannot express that: module state
    // is process-wide, so it would starve every later conversation of its poller. A WeakSet keyed
    // by `ctx` is not available either — `ctx` must not be passed to a helper (the validator
    // rejects any `ctx` reference that is not `ctx.<domain>.<method>`), so it cannot be a key.
    //
    // 30 秒一拍只是为了「切模型后跟上」：没切模型时这一拍只做一次字符串比较，不发请求；
    // 切了模型就无视退避，马上查新 provider 的额度。
    ctx.clock.every(30_000, async () => {
      const model = String(ctx.session.model ?? '');
      if (!quotaDue(ctx.clock.now(), nextQuotaAt, model !== lastModel)) return;
      try {
        const data = payloadOf(await ctx.mcp.call('hud', 'provider_quota', { model: ctx.session.model }));
        const hud = ctx.state.get('hud') as HudState;
        await ctx.state.set('hud', hudAfterQuota(hud, data));
        await ctx.state.set('provider', providerOfResult(data, ctx.session.model));
        quotaDelayMs = nextQuotaDelay(quotaDelayMs, data);
      } catch {
        const hud = ctx.state.get('hud') as HudState;
        await ctx.state.set('hud', hudAfterQuota(hud, { ok: false, reason: 'network' }));
        await ctx.state.set('provider', providerIdOf(ctx.session.model));
        quotaDelayMs = nextQuotaDelay(quotaDelayMs, { ok: false, reason: 'network' });
      }
      lastModel = model;
      nextQuotaAt = ctx.clock.now() + quotaDelayMs;
    });
  });

  on('turn.complete', async (ctx) => {
    // 会话中途换模型后，详情页的模型行也要跟上；空模型只跳过这次写入。
    try {
      const model = String(ctx.session.model ?? '');
      if (model) await ctx.state.set('model', model);
    } catch {
      // 模型行缺失不影响本轮统计；下一次完成会再写一次。
    }

    try {
      const data = payloadOf(await ctx.mcp.call('hud', 'session_stats', { sessionId: ctx.session.id }));
      const hud = ctx.state.get('hud') as HudState;
      await ctx.state.set('hud', hudAfterStats(hud, data));
    } catch {
      const hud = ctx.state.get('hud') as HudState;
      await ctx.state.set('hud', hudAfterStats(hud, { ok: false, reason: 'mcp' }));
    }
  });

  on('ui.render', { site: 'pane', id: 'mcode-usage-viewer' }, async (ctx, e, next) => {
    // 绘制只读 state：所有 MCP 调用与 state 写入都在下面 Button / Input 的回调里。
    const hud = ctx.state.get('hud') as HudState;
    const totals = hud.totals as TotalsView | null;
    const quota = hud.quota;
    const quotaNote = String(hud.quotaNote ?? '');
    // 倒计时需要一个「现在」；`clock.now()` 是绘图里允许的纯读取。
    const nowMs = ctx.clock.now();
    const keyHint = ctx.state.get('keyHint');
    // 当前 provider：每次额度查询都会把结果里的 provider 写回来，所以这里是「最近一次结果」。
    // 成功的 quota 对象只作为显示兜底（激活后第一帧或状态还没写入时）。
    const provider = String(ctx.state.get('provider') || quota?.provider || '');
    // Key 表单只配置 MiniMax 的订阅 Key；provider 未知时沿用 v1 的 MiniMax 兜底。
    const isMinimax = provider === 'minimax' || provider === '';
    const heading = quotaHeading(quota);
    // 详情页画全部窗口；状态条只画前两个。
    const quotaWindowList = quotaWindows(quota);
    // A live quota proves the key exists even when the `get_config` read failed on activation.
    const hasKey = keyHint !== '' || quotaWindowList.length > 0;
    // Key 缺失、被外部清空、或被服务器判定失效时，表单都必须能回来；否则这三种状态都是死路。
    const canEditKey = !hasKey || quotaNote === 'no-key' || quotaNote === 'unauthorized';
    const showMinimaxForm = isMinimax && canEditKey;

    const usageChildren: RenderTree[] = [
      Text({ key: 'usage-title', size: 'sm', weight: 'medium', children: '会话用量' }),
    ];
    const model = String(ctx.state.get('model') ?? '');
    if (model) {
      usageChildren.push(Text({ key: 'usage-model', size: 'sm', tone: 'secondary', children: model }));
    }
    if (totals && totals.calls > 0) {
      usageChildren.push(
        Text({
          key: 'usage-io',
          size: 'base',
          tone: 'secondary',
          children: `${totals.turns} 轮 · ${totals.calls} 次调用 · 入 ${formatCount(totals.input + totals.cacheRead)}（缓存 ${formatCount(totals.cacheRead)}）· 出 ${formatCount(totals.output)}`,
        }),
        Text({
          key: 'usage-rate',
          size: 'base',
          tone: 'secondary',
          children: `缓存命中 ${Math.round(totals.hitRate)}% · 生成 ${formatTps(totals.tpsGen)} · 端到端 ${formatTps(totals.tpsE2E)}`,
        }),
        Text({
          key: 'usage-dur',
          size: 'sm',
          tone: 'secondary',
          children: `累计生成 ${Math.round(totals.decodeMs / 1000)}s · 请求总时长 ${Math.round(totals.requestMs / 1000)}s`,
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

    // 子代理一次都没跑过时整张卡片不画：没有拆分就没有「合计」可言。
    const groupChildren: RenderTree[] = [];
    if (totals?.groups && totals.groups.sub.calls > 0) {
      const { main, sub } = totals.groups;
      groupChildren.push(
        Text({ key: 'group-title', size: 'sm', weight: 'medium', children: '主会话与子代理' }),
        Text({
          key: 'group-main',
          size: 'sm',
          tone: 'secondary',
          children: `主会话：${main.calls} 次 · 出 ${formatCount(main.output)} · ${formatTps(main.tpsGen)}`,
        }),
        Text({
          key: 'group-sub',
          size: 'sm',
          tone: 'secondary',
          children: `子代理：${sub.calls} 次 · 出 ${formatCount(sub.output)} · ${formatTps(sub.tpsGen)}`,
        }),
        Text({
          key: 'group-total',
          size: 'sm',
          tone: 'secondary',
          children: `合计：${totals.calls} 次 · 出 ${formatCount(totals.output)} · ${formatTps(totals.tpsGen)}`,
        }),
      );
    }

    const contextChildren: RenderTree[] = [];
    if (totals?.context) {
      const usage = totals.context;
      contextChildren.push(
        Text({ key: 'ctx-title', size: 'sm', weight: 'medium', children: '上下文' }),
        Text({
          key: 'ctx-used',
          size: 'base',
          tone: 'secondary',
          children: `${formatCount(usage.used)} / ${formatCount(usage.window)}（${usage.percent.toFixed(1)}%）`,
        }),
      );
      // 服务器只送六种 kind；0 token 的段与界面无关，不画。
      usage.components
        .filter((part) => part.tokens > 0)
        .forEach((part) => {
          contextChildren.push(
            Text({
              key: `ctx-part-${part.kind}`,
              size: 'sm',
              tone: 'secondary',
              children: `${CONTEXT_LABELS[part.kind] ?? part.kind} ${formatCount(part.tokens)}`,
            }),
          );
        });
    }

    const quotaChildren: RenderTree[] = [
      Text({ key: 'quota-title', size: 'sm', weight: 'medium', children: '套餐额度' }),
    ];
    if (heading) {
      quotaChildren.push(
        Text({ key: 'quota-provider', size: 'base', tone: 'secondary', children: heading }),
      );
    }
    if (quota?.kind === 'balance') {
      const label = balanceLabel(quota.balance);
      if (label) {
        quotaChildren.push(Text({ key: 'quota-balance', size: 'base', tone: 'secondary', children: label }));
      }
    }
    // 每个窗口一行「剩余百分比 + 重置倒计时」；服务器已按展示顺序排好。
    const windowList = quota?.kind === 'balance' ? [] : quotaWindowList;
    windowList.forEach((slot) => {
      quotaChildren.push(
        Text({
          key: `quota-window-${slot.id}`,
          size: 'base',
          tone: 'secondary',
          children: windowDetail(slot, nowMs),
        }),
      );
    });
    // 掩码提示只属于 MiniMax 的兜底 Key；其它 provider 不展示。
    if (isMinimax && keyHint && quotaNote !== 'no-key') {
      quotaChildren.push(
        Text({ key: 'key-hint', size: 'sm', tone: 'secondary', children: `Key 已配置：${keyHint}` }),
      );
    }

    if (quotaNote === 'no-key') {
      if (isMinimax) {
        quotaChildren.push(
          Text({
            key: 'quota-none',
            size: 'base',
            tone: 'secondary',
            children: '未配置订阅 Key，额度不可查。',
          }),
          Tag({ key: 'quota-state', label: '未配置' }),
        );
      } else {
        // 非 MiniMax 的 provider 从 app 配置取 Key，这里没有可填的东西。
        quotaChildren.push(
          Text({
            key: 'quota-hint',
            size: 'base',
            tone: 'secondary',
            children: '未在 app 配置中找到该 provider 的 Key。',
          }),
        );
      }
    } else if (quotaNote === 'unauthorized') {
      quotaChildren.push(
        Text({
          key: 'quota-none',
          size: 'base',
          tone: 'secondary',
          children: isMinimax
            ? '订阅 Key 无效或已过期，请重新填写。'
            : '该 provider 的 Key 无效或已过期，请在 app 配置中更新。',
        }),
        Tag({ key: 'quota-state', label: 'Key 无效', tone: 'danger' }),
      );
    } else if (!heading) {
      quotaChildren.push(
        Text({
          key: 'quota-error',
          size: 'base',
          tone: 'secondary',
          children: `额度读取失败（${reasonText(quotaNote || 'network')}）。`,
        }),
        Tag({ key: 'quota-state', label: '额度异常', tone: 'warning' }),
        Button({
          key: 'retry-quota',
          label: '重试额度',
          icon: 'refresh',
          variant: 'plain',
          onPress: async () => {
            try {
              const data = payloadOf(await ctx.mcp.call('hud', 'provider_quota', { model: ctx.session.model }));
              const nextHud = ctx.state.get('hud') as HudState;
              await ctx.state.set('hud', hudAfterQuota(nextHud, data));
              await ctx.state.set('provider', providerOfResult(data, ctx.session.model));
              quotaDelayMs = nextQuotaDelay(quotaDelayMs, data);
              nextQuotaAt = ctx.clock.now() + quotaDelayMs;
            } catch {
              const nextHud = ctx.state.get('hud') as HudState;
              await ctx.state.set('hud', hudAfterQuota(nextHud, { ok: false, reason: 'network' }));
              await ctx.state.set('provider', providerIdOf(ctx.session.model));
              quotaDelayMs = nextQuotaDelay(quotaDelayMs, { ok: false, reason: 'network' });
              nextQuotaAt = ctx.clock.now() + quotaDelayMs;
            }
          },
        }),
      );
    } else if (quotaNote) {
      quotaChildren.push(
        Tag({ key: 'quota-state', label: '额度异常', tone: 'warning' }),
        Text({
          key: 'quota-note',
          size: 'sm',
          tone: 'secondary',
          children: `上次查询失败：${reasonText(quotaNote)}，显示的是上次结果。`,
        }),
      );
    } else {
      quotaChildren.push(Tag({ key: 'quota-state', label: '已连接', tone: 'success' }));
    }

    // MiniMax 的兜底 Key 表单：只在 provider 是 minimax（或未知）且谓词允许时出现。
    if (showMinimaxForm) {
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
            let failure = '';
            try {
              // 省略 region：服务器保留已存的区域，不会把 global 用户改回 cn。
              const data = payloadOf(await ctx.mcp.call('hud', 'set_config', { subscriptionKey: draft }));
              saved = Boolean(data?.ok);
              hint = String(data?.keyHint ?? '');
              failure = String(data?.reason ?? '');
            } catch {
              saved = false;
            }
            if (!saved) {
              // 服务器拒收非 MiniMax 形状的 Key；草稿原样留在输入框里供用户改。
              await ctx.ui.toast(
                failure === 'not-minimax'
                  ? '这不是 MiniMax 订阅 Key，应以 sk- 开头'
                  : '保存失败，请检查 Key 或稍后重试',
              );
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
              const data = payloadOf(await ctx.mcp.call('hud', 'provider_quota', { model: ctx.session.model }));
              const nextHud = ctx.state.get('hud') as HudState;
              await ctx.state.set('hud', hudAfterQuota(nextHud, data));
              await ctx.state.set('provider', providerOfResult(data, ctx.session.model));
              quotaDelayMs = nextQuotaDelay(quotaDelayMs, data);
              nextQuotaAt = ctx.clock.now() + quotaDelayMs;
              await ctx.ui.toast('已保存，额度已刷新');
            } catch {
              const nextHud = ctx.state.get('hud') as HudState;
              await ctx.state.set('hud', hudAfterQuota(nextHud, { ok: false, reason: 'network' }));
              await ctx.state.set('provider', providerIdOf(ctx.session.model));
              quotaDelayMs = nextQuotaDelay(quotaDelayMs, { ok: false, reason: 'network' });
              nextQuotaAt = ctx.clock.now() + quotaDelayMs;
              await ctx.ui.toast('已保存，额度查询失败，稍后自动重试');
            }
          },
        }),
      );
    }

    // 底部「最近查询 HH:MM」：只有拿过一次成功结果才有这个时刻。
    if (heading) {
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
            const data = payloadOf(await ctx.mcp.call('hud', 'provider_quota', { model: ctx.session.model }));
            const nextHud = ctx.state.get('hud') as HudState;
            await ctx.state.set('hud', hudAfterQuota(nextHud, data));
            await ctx.state.set('provider', providerOfResult(data, ctx.session.model));
            quotaDelayMs = nextQuotaDelay(quotaDelayMs, data);
            nextQuotaAt = ctx.clock.now() + quotaDelayMs;
          } catch {
            const nextHud = ctx.state.get('hud') as HudState;
            await ctx.state.set('hud', hudAfterQuota(nextHud, { ok: false, reason: 'network' }));
            await ctx.state.set('provider', providerIdOf(ctx.session.model));
            quotaDelayMs = nextQuotaDelay(quotaDelayMs, { ok: false, reason: 'network' });
            nextQuotaAt = ctx.clock.now() + quotaDelayMs;
          }
        },
      }),
    );

    const recent = totals?.recent?.slice(0, 5) ?? [];
    const recentChildren: RenderTree[] = [
      Text({ key: 'recent-title', size: 'sm', weight: 'medium', children: '最近 5 次调用' }),
    ];
    if (recent.length > 0) {
      recent.forEach((turn, index) => {
        recentChildren.push(
          Text({
            key: `turn-${index}`,
            size: 'sm',
            tone: 'secondary',
            children: `${formatTime(turn.atMs)} · ${formatCount(turn.input)} 入 / ${formatCount(turn.cacheRead)} 缓存 / ${formatCount(turn.output)} 出 · ${formatTps(turn.tps)}${turn.group === 'sub' ? ' · 子' : ''}`,
          }),
        );
      });
    } else {
      recentChildren.push(
        Text({ key: 'recent-empty', size: 'sm', tone: 'secondary', children: '暂无记录' }),
      );
    }

    // 最后一张卡片：版本与更新。安装、回滚、检查都不在状态条上，状态条只留一个 Tag。
    // 运行版本来自激活时的 `ctx.plugin.version`，已装版本来自磁盘上的 plugin.json：两者不同
    // 说明文件换了但进程还是旧代码，必须重启才生效。
    const update = ctx.state.get('update') as UpdateState;
    const runningVersion = update.running;
    const currentVersion = update.current || runningVersion;
    const pendingRestart = versionsDiffer(currentVersion, runningVersion);
    const updateChildren: RenderTree[] = [
      Text({ key: 'update-title', size: 'sm', weight: 'medium', children: '版本与更新' }),
    ];

    if (currentVersion) {
      updateChildren.push(Text({
        key: 'update-current',
        size: 'base',
        tone: 'secondary',
        children: pendingRestart
          ? `已安装 v${currentVersion}，重启 MiniMax Code 后生效 · 当前运行 v${runningVersion}`
          : `当前版本 v${currentVersion}`,
      }));
    }

    // 一行说清「当前状态」：检查中、开发预览、失败、有新版、已是最新。
    // `failed` 排在 `available` 前面：检查失败但缓存里还有更新包时，既要报失败，又要留住安装入口。
    let latestLine = '尚未检查';
    if (update.status === 'checking') latestLine = '正在检查更新…';
    else if (update.devMode) latestLine = '开发预览不参与自动更新';
    else if (update.status === 'failed') latestLine = `${updateFailureLabel(update.failedAction)}（${reasonText(update.reason)}）`;
    else if (update.available && update.latest) latestLine = `最新 v${update.latest}`;
    else if (update.latest) latestLine = `已是最新（v${update.latest}）`;
    updateChildren.push(Text({ key: 'update-latest', size: 'base', tone: 'secondary', children: latestLine }));
    if (update.checkedAt) {
      updateChildren.push(Text({ key: 'update-checked', size: 'sm', tone: 'secondary', children: `最近检查 ${formatClock(update.checkedAt)}` }));
    }
    // 更新说明来自发布页，长度不受控：只画前 800 字，卡片不能被一段长文本撑开。
    // 截断时必须留下省略号，否则用户以为发布说明就这么短。
    if (update.available && update.notes) {
      const notes = update.notes.length > 800 ? `${update.notes.slice(0, 800)}…` : update.notes;
      updateChildren.push(Text({ key: 'update-notes', size: 'sm', tone: 'secondary', children: notes }));
    }

    // 三个耗时操作各自一个 Spinner，用户能看出「还在跑」而不是「点了没反应」。
    if (update.status === 'checking') {
      updateChildren.push(Spinner({ key: 'update-spinner', label: '正在检查更新…' }));
    } else if (update.status === 'installing') {
      updateChildren.push(Spinner({ key: 'update-spinner', label: `正在安装 v${update.latest}…` }));
    } else if (update.status === 'rolling-back') {
      updateChildren.push(Spinner({ key: 'update-spinner', label: '正在回滚…' }));
    }

    const updateButtons: RenderTree[] = [
      Button({
        key: 'check-update',
        label: '检查更新',
        icon: 'refresh',
        variant: 'plain',
        disabled: update.status === 'checking' || update.status === 'installing' || update.status === 'rolling-back',
        onPress: async () => {
          // 强制检查：用户点了按钮就不该吃 24 小时的缓存。
          const before = ctx.state.get('update') as UpdateState;
          await ctx.state.set('update', updateChecking(before));
          try {
            const data = payloadOf(await ctx.mcp.call('hud', 'check_update', { force: true }));
            const current = ctx.state.get('update') as UpdateState;
            await ctx.state.set('update', updateAfterCheck(current, data));
          } catch {
            const current = ctx.state.get('update') as UpdateState;
            await ctx.state.set('update', updateAfterCheck(current, { ok: false, reason: 'mcp' }));
          }
        },
      }),
    ];

    // 开发预览自己就是源码，不安装也不回滚；只有真发布版才给这两个按钮。
    // 条件只看 `available`：一次失败的检查会把 status 变成 failed，但缓存里的新版照样能装。
    if (!update.devMode && update.available && update.latest) {
      updateButtons.push(Button({
        key: 'install-update',
        label: `安装 v${update.latest}`,
        icon: 'check',
        onPress: async () => {
          const before = ctx.state.get('update') as UpdateState;
          await ctx.state.set('update', updateInstalling(before));
          let data: any;
          // MCP 调用本身失败（多半是宿主超时）时，服务端可能仍在写文件：不能声称「未改动文件」。
          let interrupted = false;
          try {
            data = payloadOf(await ctx.mcp.call('hud', 'install_update', {}));
          } catch {
            data = { ok: false, reason: 'mcp' };
            interrupted = true;
          }
          const current = ctx.state.get('update') as UpdateState;
          await ctx.state.set('update', updateAfterInstall(current, data));
          if (data?.ok) {
            // 装完再读一次本地状态：备份版本、真正的 current 都以磁盘为准。
            try {
              const status = payloadOf(await ctx.mcp.call('hud', 'update_status', {}));
              const latestState = ctx.state.get('update') as UpdateState;
              await ctx.state.set('update', updateAfterStatus(latestState, status, latestState.running));
            } catch {
              // 已装版本已经显示出来了，这次刷新失败不影响结论。
            }
          }
          // 三种失败要说清文件动了没有：换文件失败时可能是「已恢复」或「恢复也失败」。
          if (data?.ok) {
            await ctx.ui.toast(`已更新到 v${String(data?.installedVersion ?? '') || update.latest}，重启 MiniMax Code 后生效`);
          } else if (interrupted) {
            await ctx.ui.toast('更新请求超时或中断，请用「检查更新」确认结果');
          } else if (data?.restored === false) {
            await ctx.ui.toast(`更新失败：${reasonText(data?.reason ?? 'io')}，恢复也失败，请重跑安装脚本`);
          } else if (data?.restored === true) {
            await ctx.ui.toast(`更新失败：${reasonText(data?.reason ?? 'io')}，已恢复原版本`);
          } else {
            await ctx.ui.toast(`更新失败：${reasonText(data?.reason ?? 'io')}，未改动文件`);
          }
        },
      }));
    }

    // 备份版本和当前版本一样时回滚没有意义（等于原地不动），不画按钮。
    if (!update.devMode && update.backupVersion && update.backupVersion !== update.current) {
      updateButtons.push(Button({
        key: 'rollback-update',
        label: `回滚到 v${update.backupVersion}`,
        variant: 'plain',
        disabled: update.status === 'rolling-back' || update.status === 'installing' || update.status === 'checking',
        onPress: async () => {
          const before = ctx.state.get('update') as UpdateState;
          await ctx.state.set('update', updateRollingBack(before));
          let data: any;
          try {
            data = payloadOf(await ctx.mcp.call('hud', 'rollback_update', {}));
          } catch {
            data = { ok: false, reason: 'mcp' };
          }
          const current = ctx.state.get('update') as UpdateState;
          await ctx.state.set('update', updateAfterRollback(current, data));
          if (data?.ok) {
            try {
              const status = payloadOf(await ctx.mcp.call('hud', 'update_status', {}));
              const latestState = ctx.state.get('update') as UpdateState;
              await ctx.state.set('update', updateAfterStatus(latestState, status, latestState.running));
            } catch {
              // 保留乐观的回滚结果即可。
            }
            await ctx.ui.toast(`已回滚到 v${String(data?.restoredVersion ?? '') || update.backupVersion}；若运行版本不同，重启 MiniMax Code 后生效`);
          } else {
            await ctx.ui.toast(`回滚失败：${reasonText(data?.reason ?? 'io')}`);
          }
        },
      }));
    }

    updateChildren.push(Box({ direction: 'row', wrap: true, gap: '2', align: 'center', children: updateButtons }));

    // 开发预览不参与自动更新，开关整块不画：卡片上那句说明已经讲清楚了。
    // 开关先写本地再落盘，MCP 抛错或服务器用 `{ ok: false }` 正常拒绝都要回退到原值，
    // 界面不能停在「看起来开了、其实没存」的状态。
    if (!update.devMode) {
      updateChildren.push(Switch({
        key: 'auto-check-update',
        checked: update.autoCheck,
        label: '自动检查更新',
        onChange: async (checked: boolean) => {
          const before = ctx.state.get('update') as UpdateState;
          await ctx.state.set('update', { ...before, autoCheck: checked });
          // 服务器拒写是正常返回（`{ ok: false, reason }`），不抛错，所以必须看 payload。
          let saved = false;
          try {
            const data = payloadOf(await ctx.mcp.call('hud', 'set_config', { autoCheck: checked }));
            saved = Boolean(data?.ok);
          } catch {
            saved = false;
          }
          if (!saved) {
            await ctx.state.set('update', before);
            await ctx.ui.toast('自动检查设置保存失败');
          }
        },
      }));
    }

    return Box({
      direction: 'column',
      gap: '4',
      children: [
        Text({ size: 'lg', weight: 'semibold', children: '会话状态' }),
        Text({ size: 'sm', tone: 'secondary', children: '本会话的用量与当前 provider 的套餐额度。' }),
        Box({ direction: 'column', border: true, radius: 'md', padding: '4', gap: '3', children: usageChildren }),
        // 子代理为 0 时第二张卡片整张不画；上下文没有数据时同样不画。
        groupChildren.length > 0
          ? Box({ direction: 'column', border: true, radius: 'md', padding: '4', gap: '2', children: groupChildren })
          : null,
        contextChildren.length > 0
          ? Box({ direction: 'column', border: true, radius: 'md', padding: '4', gap: '2', children: contextChildren })
          : null,
        // 未注册的 provider 整组隐藏，而不是画一张空卡片。
        quotaNote === 'no-provider'
          ? null
          : Box({ direction: 'column', border: true, radius: 'md', padding: '4', gap: '3', children: quotaChildren }),
        Box({ direction: 'column', border: true, radius: 'md', padding: '4', gap: '2', children: recentChildren }),
        Box({ direction: 'column', border: true, radius: 'md', padding: '4', gap: '2', children: updateChildren }),
        await next(),
      ],
    });
  });

  on('ui.render', { site: 'above-prompt' }, async (ctx, e, next) => {
    const hud = ctx.state.get('hud') as HudState;
    // 输入框下方那条原生统计栏负责 TTFT、生成速度、总 token 和缓存命中率，
    // 这里只画它没有的：上下文占用、输入/输出拆分、套餐额度，以及插件自己的告警。
    // 排版也向那条栏靠拢：12px 次要色纯文本 + `·` 分隔，不再用带底色的芯片。
    type BandPart = { key: string; label: string; tone?: 'secondary' | 'warning' | 'danger' };
    const parts: BandPart[] = [];
    const addPart = (key: string, label: string, tone?: BandPart['tone']) => {
      if (label) parts.push({ key, label, tone });
    };

    if (hud.status === 'ok' || hud.status === 'stale') {
      const totals = hud.totals as TotalsView | null;
      // 固定顺序：上下文 → 输入输出 → 额度窗口 → 刷新/详情。
      if (totals && totals.calls > 0) {
        // 没有 context 就整块不画；有值才谈阈值。
        if (totals.context) {
          addPart('ctx', `上下文 ${Math.round(totals.context.percent)}%`, contextTone(totals.context.percent));
        }
        addPart('io', `输入 ${formatCount(totals.input + totals.cacheRead)} · 输出 ${formatCount(totals.output)}`);
      } else if (hud.status === 'stale') {
        addPart('none', '—');
      }
      // 没有 Key / 未注册 provider 时额度段整段隐藏；失败原因记在 `quotaNote`。
      const quotaNote = String(hud.quotaNote ?? '');
      const hiddenQuota = quotaNote === 'no-key' || quotaNote === 'no-provider';
      const quotaView = hiddenQuota ? null : hud.quota;
      const windows = quotaWindows(quotaView, 2);
      if (quotaNote === 'unauthorized') {
        // Key 失效时上一次的百分比不能再以「当前值」示人，只留一个危险标记（§8）。
        addPart('quota-invalid', 'Key 失效', 'danger');
      } else if (quotaView?.kind === 'balance') {
        addPart('balance', balanceLabel(quotaView.balance) ?? '');
      } else if (windows.length > 0) {
        // 只画前两个窗口；短名来自窗口 id，不用服务器 label。
        for (const slot of windows) {
          addPart(`quota-${slot.id}`, windowTagLabel(slot), windowNeedsWarning(slot) ? 'warning' : undefined);
        }
      }
      // 额度或余额只要还在显示上一次的值，取数失败就必须说明它已经过期。
      const showsQuota = windows.length > 0 || Boolean(balanceLabel(quotaView?.balance));
      if (showsQuota && (quotaNote === 'network' || quotaNote === 'parse' || quotaNote === 'io')) {
        addPart('quota-stale', '额度过期', 'warning');
      }
      // 「额度过期」已经说明取数失败，不再叠一个单独的「过期」。
      if (hud.status === 'stale' && !(showsQuota && (quotaNote === 'network' || quotaNote === 'parse' || quotaNote === 'io'))) {
        addPart('stale', '过期', 'warning');
      }
    } else if (hud.status === 'failed') {
      addPart('none', '—');
    }

    // 更新提示只挂一条：有可用新版时显示版本号；磁盘上已装好但本次运行还是旧版时提示重启。
    // 两者互斥，且开发预览一律不提示（自己就是源码，谈不上升级）。
    const update = ctx.state.get('update') as UpdateState;
    if (!update.devMode) {
      if (update.available && update.latest) {
        addPart('update-available', `新版 ${update.latest}`, 'warning');
      } else if (versionsDiffer(update.current, update.running)) {
        addPart('update-restart', '待重启', 'warning');
      }
    }

    // 纯文本项 + `·` 分隔，和输入框下面的原生栏保持一致；数字用等宽数字，刷新时不会跳宽。
    const row: RenderTree[] = [];
    parts.forEach((part, index) => {
      if (index > 0) {
        row.push(Text({ key: `sep-${part.key}`, size: 'sm', tone: 'tertiary', children: '·' }));
      }
      row.push(
        Text({
          key: part.key,
          size: 'sm',
          tone: part.tone ?? 'secondary',
          tabular: true,
          children: part.label,
        }),
      );
    });

    // 两个只有图标的按钮：先刷新、再详情。空 label 由宿主按「纯图标按钮」渲染。
    row.push(
      Button({
        key: 'refresh',
        label: '',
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
            const data = payloadOf(await ctx.mcp.call('hud', 'provider_quota', { model: ctx.session.model }));
            const nextHud = ctx.state.get('hud') as HudState;
            await ctx.state.set('hud', hudAfterQuota(nextHud, data));
            await ctx.state.set('provider', providerOfResult(data, ctx.session.model));
            quotaDelayMs = nextQuotaDelay(quotaDelayMs, data);
            nextQuotaAt = ctx.clock.now() + quotaDelayMs;
            lastModel = String(ctx.session.model ?? '');
          } catch {
            const nextHud = ctx.state.get('hud') as HudState;
            await ctx.state.set('hud', hudAfterQuota(nextHud, { ok: false, reason: 'network' }));
            await ctx.state.set('provider', providerIdOf(ctx.session.model));
            quotaDelayMs = nextQuotaDelay(quotaDelayMs, { ok: false, reason: 'network' });
            nextQuotaAt = ctx.clock.now() + quotaDelayMs;
          }
        },
      }),
      Button({
        key: 'open',
        label: '',
        icon: 'info',
        variant: 'plain',
        onPress: () => ctx.ui.open({ id: 'mcode-usage-viewer', title: '会话状态', focus: true }),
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
