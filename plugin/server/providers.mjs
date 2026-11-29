import { isUsableKey, readProviderEntry } from './app-config.mjs';

const MINIMAX_URL = 'https://api.minimaxi.com/v1/token_plan/remains';
const OPENCODE_GO_URL = 'https://opencode.ai/zen/go/v1/usage';
const ZAI_URL = 'https://api.z.ai/api/monitor/usage/quota/limit';

const CUSTOM_PREFIX = 'custom_provider:';

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const asMs = (value) => {
  const ms = finite(value);
  return ms !== null && ms > 0 ? ms : null;
};
const clamp = (value) => Math.min(100, Math.max(0, Math.round(value)));

function windowOf(id, label, usedPercent, resetAtMs) {
  const used = clamp(usedPercent);
  return {
    id,
    label,
    usedPercent: used,
    remainingPercent: 100 - used,
    resetAtMs: asMs(resetAtMs),
  };
}

const OPENCODE_WINDOWS = [
  { source: 'rolling', id: '5h', label: '5 小时' },
  { source: 'weekly', id: 'week', label: '周' },
  { source: 'monthly', id: 'month', label: '月' },
];

function parseOpenCodeGo(payload) {
  const usage = payload?.usage;
  if (!usage || typeof usage !== 'object') return null;

  const windows = [];
  for (const spec of OPENCODE_WINDOWS) {
    const node = usage[spec.source];
    if (!node || typeof node !== 'object') continue;
    const used = finite(node.percent);
    if (used === null) continue;
    // Upstream sends a placeholder reset time while a window is untouched.
    const resetAtMs =
      used === 0 || typeof node.resetsAt !== 'string' ? null : Date.parse(node.resetsAt);
    windows.push(windowOf(spec.id, spec.label, used, resetAtMs));
  }
  return windows.length ? { windows, plan: null } : null;
}

const ZAI_TOKEN_WINDOWS = {
  3: { id: '5h', label: '5 小时' },
  6: { id: 'week', label: '周' },
};
const ZAI_ORDER = ['5h', 'week', 'tools'];

function parseZai(payload) {
  const data = payload?.data;
  if (!data || typeof data !== 'object') return null;
  const limits = Array.isArray(data.limits) ? data.limits : [];

  const windows = new Map();
  for (const limit of limits) {
    if (!limit || typeof limit !== 'object') continue;
    const unit = finite(limit.unit);

    if (limit.type === 'TOKENS_LIMIT') {
      const spec = unit === null ? undefined : ZAI_TOKEN_WINDOWS[unit];
      if (!spec || windows.has(spec.id)) continue;
      const used = finite(limit.percentage);
      if (used === null) continue;
      windows.set(spec.id, windowOf(spec.id, spec.label, used, limit.nextResetTime));
    } else if (limit.type === 'TIME_LIMIT' && unit === 5 && !windows.has('tools')) {
      const total = finite(limit.usage);
      const current = finite(limit.currentValue);
      const used =
        total !== null && total > 0 && current !== null
          ? (current / total) * 100
          : finite(limit.percentage);
      if (used === null) continue;
      windows.set('tools', windowOf('tools', '工具调用', used, limit.nextResetTime));
    }
  }

  const ordered = ZAI_ORDER.map((id) => windows.get(id)).filter(Boolean);
  if (!ordered.length) return null;
  const plan = typeof data.level === 'string' && data.level.trim() ? data.level.trim() : null;
  return { windows: ordered, plan };
}

function minimaxNode(payload) {
  const list = payload?.model_remains ?? payload?.data?.model_remains;
  if (Array.isArray(list) && list.length) {
    const match = list.find((item) => finite(item?.current_interval_remaining_percent) !== null);
    return match ?? list[0] ?? {};
  }
  const data = payload?.data;
  if (data && typeof data === 'object') return data;
  return payload && typeof payload === 'object' ? payload : {};
}

function parseMinimax(payload) {
  const node = minimaxNode(payload);
  const windows = [];

  const fiveHour = finite(node.current_interval_remaining_percent);
  if (fiveHour !== null) {
    const resetAtMs = finite(node.end_time) ?? finite(node.current_interval_end_time);
    windows.push(windowOf('5h', '5 小时', 100 - fiveHour, resetAtMs));
  }

  const weekly = finite(node.current_weekly_remaining_percent);
  if (weekly !== null) {
    windows.push(windowOf('week', '周', 100 - weekly, finite(node.weekly_end_time)));
  }

  return windows.length ? { windows, plan: null } : null;
}

const PROVIDERS = new Map([
  ['minimax', { label: 'MiniMax', url: MINIMAX_URL, parse: parseMinimax }],
  [
    'custom_provider:opencode-go',
    { label: 'OpenCode Go', url: OPENCODE_GO_URL, parse: parseOpenCodeGo },
  ],
  ['custom_provider:zai', { label: 'Zai GLM', url: ZAI_URL, parse: parseZai }],
]);

export function detectProvider(model) {
  if (typeof model !== 'string') return '';
  const slash = model.indexOf('/');
  if (slash <= 0) return '';
  return model.slice(0, slash).trim();
}

export function configNameOf(providerId) {
  if (typeof providerId !== 'string' || !providerId) return { section: 'provider', name: '' };
  if (providerId.startsWith(CUSTOM_PREFIX)) {
    return { section: 'custom_provider', name: providerId.slice(CUSTOM_PREFIX.length) };
  }
  return { section: 'provider', name: providerId };
}

function resolveKey(provider, storedKey, env) {
  // The stored key is a v1 fallback that belongs to minimax only; never reuse
  // it for another provider.
  if (provider === 'minimax' && isUsableKey(storedKey)) return storedKey.trim();
  const { section, name } = configNameOf(provider);
  const { apiKey } = readProviderEntry(section, name, env);
  return isUsableKey(apiKey) ? apiKey.trim() : '';
}

export async function fetchProviderQuota({
  model,
  storedKey = '',
  env = process.env,
  fetchImpl,
  now = () => Date.now(),
} = {}) {
  const provider = detectProvider(model);
  const entry = PROVIDERS.get(provider);
  if (!entry) return { ok: false, reason: 'no-provider' };

  const key = resolveKey(provider, storedKey, env);
  if (!key) return { ok: false, reason: 'no-key' };

  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  if (typeof doFetch !== 'function') return { ok: false, reason: 'network' };

  let response;
  try {
    response = await doFetch(entry.url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    });
  } catch {
    return { ok: false, reason: 'network' };
  }

  if (!response || typeof response !== 'object') return { ok: false, reason: 'network' };
  if (response.status === 401 || response.status === 403) {
    return { ok: false, reason: 'unauthorized' };
  }
  if (!response.ok) return { ok: false, reason: 'network' };

  let payload;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, reason: 'parse' };
  }

  let parsed;
  try {
    parsed = entry.parse(payload);
  } catch {
    return { ok: false, reason: 'parse' };
  }
  if (!parsed || !Array.isArray(parsed.windows) || parsed.windows.length === 0) {
    return { ok: false, reason: 'parse' };
  }

  return {
    ok: true,
    provider,
    label: entry.label,
    plan: typeof parsed.plan === 'string' ? parsed.plan : null,
    windows: parsed.windows,
    fetchedAtMs: now(),
  };
}
