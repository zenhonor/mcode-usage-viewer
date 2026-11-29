// Pure state transitions for the session HUD.
//
// They live outside `register.tsx` because a hook module may only export its declared surface,
// and because the gate drives nothing but `ui.render`: these paths are covered by direct tests.
// Nothing here may touch the hook context; these helpers only see plain values.

export type Totals = {
  turns: number;
  input: number;
  cacheRead: number;
  output: number;
  hitRate: number;
  tps: number | null;
  durationMs: number;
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
  // 临时故障才保留上一次成功的额度，只记下原因，避免数字闪成 0 或消失。
  return { ...hud, quota: hud.quota, quotaNote: String(data?.reason ?? 'network') };
}

export function nextQuotaDelay(delayMs: number, data: any): number {
  if (data?.ok) return 300_000;
  if (data?.reason === 'no-key') return delayMs;
  return Math.min(delayMs * 2, 1_800_000);
}
