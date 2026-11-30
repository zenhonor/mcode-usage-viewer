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

export type QuotaWindow = {
  id: string;
  label: string;
  usedPercent?: number;
  remainingPercent: number;
  resetAtMs: number | null;
};

// `provider_quota` 的归一化结果：`windows` 的 `remainingPercent` 已经是「剩余」。
export type ProviderQuota = {
  ok: boolean;
  provider?: string;
  kind?: 'plan' | 'balance';
  adapter?: string;
  label?: string;
  plan?: string | null;
  windows?: readonly QuotaWindow[];
  balance?: { amount: number; currency?: string };
  fetchedAtMs?: number;
};

const SHORT_WINDOW_NAMES: Record<string, string> = {
  '5h': '5h',
  week: '周',
  month: '月',
  tools: '工具',
};

// 状态条只认 id 派生的短名（`5h` / `周` / `月` / `工具`）；`label` 留给详情页整行。
export function windowShortName(window: QuotaWindow): string {
  return SHORT_WINDOW_NAMES[window.id] ?? window.id;
}

// `limit` 省略时返回全部窗口（详情页）；状态条固定传 2。
export function quotaWindows(quota: ProviderQuota | null, limit?: number): QuotaWindow[] {
  if (!quota || !quota.ok || !Array.isArray(quota.windows)) return [];
  const list = quota.windows.slice(0, limit ?? quota.windows.length);
  return list.filter((window) => window && Number.isFinite(window.remainingPercent));
}

export function windowTagLabel(window: QuotaWindow): string {
  return `${windowShortName(window)} ${Math.round(window.remainingPercent)}%`;
}

export function windowNeedsWarning(window: QuotaWindow): boolean {
  return Number.isFinite(window.remainingPercent) && window.remainingPercent < 10;
}

export function windowDetail(window: QuotaWindow, nowMs: number): string {
  const head = `${window.label || windowShortName(window)}剩余 ${Math.round(window.remainingPercent)}%`;
  const reset = formatResetCountdown(window.resetAtMs ?? null, nowMs);
  return reset ? `${head}，${reset}` : head;
}

// 详情页标题行：`Zai GLM · max`；没有档位时只有 provider 名。
export function quotaHeading(quota: ProviderQuota | null): string | undefined {
  if (!quota || !quota.ok) return undefined;
  const label = typeof quota.label === 'string' && quota.label ? quota.label : '';
  const plan = typeof quota.plan === 'string' && quota.plan ? quota.plan : '';
  if (label && plan) return `${label} · ${plan}`;
  return label || plan || undefined;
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

// 上下文占用阈值：>=90% 危险，>=70% 提醒。null 表示没有数据，不该染色。
export function contextTone(percent: number | null): 'warning' | 'danger' | undefined {
  if (percent === null || !Number.isFinite(percent)) return undefined;
  if (percent >= 90) return 'danger';
  if (percent >= 70) return 'warning';
  return undefined;
}

export function formatTime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '';
  const at = new Date(ms);
  return [at.getHours(), at.getMinutes(), at.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

// 服务端只送这六种 kind；未知 kind 不该出现在界面上。
export const CONTEXT_LABELS: Record<string, string> = {
  SYSTEM_PROMPT: '系统提示',
  MEMORY: '记忆',
  TOOLS: '工具',
  SKILLS: '技能',
  MESSAGES: '消息',
  OTHER: '其他',
};

const CURRENCY_SYMBOLS: Record<string, string> = { CNY: '¥', USD: '$' };

export function formatMoney(amount: number | null, currency = ''): string {
  if (amount === null || !Number.isFinite(amount)) return '—';
  const value = amount.toFixed(2);
  const symbol = CURRENCY_SYMBOLS[String(currency).toUpperCase()];
  return symbol ? `${symbol}${value}` : `${value} ${currency}`.trim();
}

export function balanceLabel(
  balance: { amount: number; currency?: string } | null | undefined,
): string | undefined {
  if (!balance || !Number.isFinite(balance.amount)) return undefined;
  return `余额 ${formatMoney(balance.amount, String(balance.currency ?? ''))}`;
}
