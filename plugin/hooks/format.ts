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
