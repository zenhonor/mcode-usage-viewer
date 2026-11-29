export function formatCount(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

export function formatTps(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(1)} t/s`;
}

export function hitTone(hitRate: number): 'warning' | undefined {
  return hitRate < 30 ? 'warning' : undefined;
}

export type QuotaView = {
  ok: boolean;
  reason?: string;
  fiveHour?: { remainingPercent: number | null; resetAtMs: number | null };
  weekly?: { remainingPercent: number | null; resetAtMs: number | null };
};

export function quotaLabel(quota: QuotaView | null): string | undefined {
  if (!quota || !quota.ok) return undefined;
  const five = quota.fiveHour?.remainingPercent;
  const week = quota.weekly?.remainingPercent;
  if (five == null && week == null) return undefined;
  const parts: string[] = [];
  if (five != null) parts.push(`5h ${Math.round(five)}%`);
  if (week != null) parts.push(`周 ${Math.round(week)}%`);
  return parts.join(' · ');
}

export function quotaNeedsWarning(quota: QuotaView | null): boolean {
  if (!quota || !quota.ok) return false;
  const values = [quota.fiveHour?.remainingPercent, quota.weekly?.remainingPercent];
  return values.some((value) => value != null && value < 10);
}

// 额度重置倒计时。剩余不足一分钟按一分钟向上取整，避免「还剩 0 分钟」和「已过期」混在一起。
// `nowMs` 由调用方传入（绘图里来自 `ctx.clock.now()`），这里只做纯计算。
export function formatResetCountdown(resetAtMs: number | null, nowMs: number): string {
  if (resetAtMs === null || !Number.isFinite(resetAtMs) || !Number.isFinite(nowMs)) return '';
  const remainingMs = resetAtMs - nowMs;
  if (remainingMs <= 0) return '已过期';
  const totalMinutes = Math.ceil(remainingMs / 60_000);
  if (totalMinutes < 60) return `${totalMinutes} 分钟后重置`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours} 小时后重置` : `${hours} 小时 ${minutes} 分后重置`;
}

// 「最近查询」的本地时刻，只有服务器给过 `fetchedAtMs` 才有值。
export function formatClock(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '';
  const at = new Date(ms);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}
