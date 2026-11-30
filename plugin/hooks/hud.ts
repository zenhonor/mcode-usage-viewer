// Pure state transitions for the session HUD.
//
// They live outside `register.tsx` because a hook module may only export its declared surface,
// and because the gate drives nothing but `ui.render`: these paths are covered by direct tests.
// Nothing here may touch the hook context; these helpers only see plain values.

// 上下文占用：服务器只取主会话最后一条带 `context_usage` 的调用。
export type ContextUsage = {
  used: number;
  window: number;
  percent: number;
  totalSource: string;
  components: readonly { kind: string; tokens: number }[];
};

// 主会话 / 子代理各自的合计；口径与 `Totals` 相同，只是没有 `turns` 与 `context`。
export type GroupTotals = {
  calls: number;
  input: number;
  cacheRead: number;
  output: number;
  hitRate: number;
  tpsGen: number | null;
  tpsE2E: number | null;
  decodeMs: number;
};

export type Totals = {
  turns: number;
  calls: number;
  input: number;
  cacheRead: number;
  output: number;
  hitRate: number;
  tpsGen: number | null;
  tpsE2E: number | null;
  decodeMs: number;
  requestMs: number;
  context: ContextUsage | null;
  groups?: { main: GroupTotals; sub: GroupTotals };
};

export type HudState = {
  status: 'idle' | 'ok' | 'stale' | 'failed';
  totals: Totals | null;
  quota: any;
  note: string;
  quotaNote: string;
};

// The state registry narrows `totals`/`quota` to the literal default `null`, so the helpers that
// produce the next `hud` value return `any`: they are the single untyped write boundary, exactly
// where the brief kept the write path untyped before the host forced the calls inline.

export function hudAfterStats(hud: HudState, data: any): any {
  if (data?.ok) {
    return { ...hud, status: data.turns > 0 ? 'ok' : 'idle', totals: data, note: '' };
  }
  return { ...hud, status: hud.totals ? 'stale' : 'failed', note: String(data?.reason ?? '') };
}

export function hudAfterQuota(hud: HudState, data: any): any {
  if (data?.ok) return { ...hud, quota: data, quotaNote: '' };
  // 清空 Key 意味着「已经没有额度」，不是「上次的值过期了」：直接丢掉旧对象。
  if (data?.reason === 'no-key') return { ...hud, quota: null, quotaNote: 'no-key' };
  // provider 换了以后，上一次成功的窗口属于上一家 provider，不能再挂在当前卡片上。
  const nextProvider = providerFromResult(data);
  const lastProvider = typeof hud.quota?.provider === 'string' ? hud.quota.provider : '';
  if (nextProvider && lastProvider && nextProvider !== lastProvider) {
    return { ...hud, quota: null, quotaNote: String(data?.reason ?? 'network') };
  }
  // 临时故障才保留上一次成功的额度，只记下原因，避免数字闪成 0 或消失。
  return { ...hud, quota: hud.quota, quotaNote: String(data?.reason ?? 'network') };
}

// 最近一次 `provider_quota` 结果自带的 provider。成功和失败都会带，所以它是详情页判断
// 「显示哪张卡片」的唯一实时来源；结果没带（MCP 抛错）时由调用方回落到模型推导值。
export function providerFromResult(data: any): string {
  return typeof data?.provider === 'string' ? data.provider : '';
}

export function nextQuotaDelay(delayMs: number, data: any): number {
  if (data?.ok) return 300_000;
  // 没有 Key / 没有 provider 都不是「服务端有问题」：不退避，下一拍就能跟上模型切换。
  if (data?.reason === 'no-key' || data?.reason === 'no-provider') return delayMs;
  return Math.min(delayMs * 2, 1_800_000);
}

// 额度轮询到点没到点。模型换了就不等退避：切到另一家后旧 provider 的数字已经无效，
// 继续压着反而是错的。没换模型时只做一次字符串比较，不发请求。
export function quotaDue(nowMs: number, nextAtMs: number, modelChanged: boolean): boolean {
  return modelChanged || nowMs >= nextAtMs;
}
