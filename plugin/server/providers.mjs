import { isUsableKey, looksLikeMinimaxKey, readProviderEntry } from './app-config.mjs';

// MiniMax 的订阅额度分两个区域；其余 provider 只有一个端点，与 region 无关。
const MINIMAX_URLS = {
  cn: 'https://api.minimaxi.com/v1/token_plan/remains',
  global: 'https://api.minimax.io/v1/token_plan/remains',
};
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
    const match = list.find(
      (item) =>
        finite(item?.current_interval_remaining_percent) !== null ||
        finite(item?.current_interval_total_count) !== null,
    );
    return match ?? list[0] ?? {};
  }
  const data = payload?.data;
  if (data && typeof data === 'object') return data;
  return payload && typeof payload === 'object' ? payload : {};
}

// 上游的百分比是「剩余」；只给 counts 的账号没有百分比字段，用 total - used 折算（v1 行为）。
function minimaxRemaining(node, remainingKey, totalKey, usedKey) {
  const remaining = finite(node[remainingKey]);
  if (remaining !== null) return remaining;
  const total = finite(node[totalKey]);
  const used = finite(node[usedKey]);
  if (total !== null && total > 0 && used !== null) return ((total - used) / total) * 100;
  return null;
}

// 200 响应里的业务错误：MiniMax 用 `base_resp.status_code` 表达「登录态没了」。
// 登录/鉴权类归 unauthorized（详情页据此重新给出 Key 表单），其余业务错误归 parse。
function minimaxBusinessError(payload) {
  const code = finite(payload?.base_resp?.status_code);
  if (code === null || code === 0) return null;
  const message = String(payload?.base_resp?.status_msg ?? '');
  return /login|auth|key|secret/i.test(message) ? 'unauthorized' : 'parse';
}

function parseMinimax(payload) {
  const node = minimaxNode(payload);
  const windows = [];

  const fiveHour = minimaxRemaining(
    node,
    'current_interval_remaining_percent',
    'current_interval_total_count',
    'current_interval_usage_count',
  );
  if (fiveHour !== null) {
    const resetAtMs = finite(node.end_time) ?? finite(node.current_interval_end_time);
    windows.push(windowOf('5h', '5 小时', 100 - fiveHour, resetAtMs));
  }

  const weekly = minimaxRemaining(
    node,
    'current_weekly_remaining_percent',
    'current_weekly_total_count',
    'current_weekly_usage_count',
  );
  if (weekly !== null) {
    windows.push(windowOf('week', '周', 100 - weekly, finite(node.weekly_end_time)));
  }

  return windows.length ? { windows, plan: null } : null;
}

const PROVIDERS = new Map([
  [
    'minimax',
    {
      label: 'MiniMax',
      url: (region) => MINIMAX_URLS[region] ?? MINIMAX_URLS.cn,
      parse: parseMinimax,
      failure: minimaxBusinessError,
    },
  ],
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
  // 插件自己存的那把 Key 只属于 MiniMax，而且必须是 MiniMax 的形态；别的 provider 的 Key
  // 曾经被粘进 v1 表单里，这里必须拒掉，否则它会被发往 api.minimaxi.com。
  if (provider === 'minimax' && looksLikeMinimaxKey(storedKey)) return storedKey.trim();
  const { section, name } = configNameOf(provider);
  const { apiKey } = readProviderEntry(section, name, env);
  return isUsableKey(apiKey) ? apiKey.trim() : '';
}

export async function fetchProviderQuota({
  model,
  storedKey = '',
  region = 'cn',
  env = process.env,
  fetchImpl,
  now = () => Date.now(),
} = {}) {
  const provider = detectProvider(model);
  const entry = PROVIDERS.get(provider);
  // 每个结果都带上 provider：详情页的表单开关只能看「最近一次结果」，不能停在激活时的模型上。
  const label = entry?.label ?? '';
  if (!entry) return { ok: false, reason: 'no-provider', provider, label };

  const key = resolveKey(provider, storedKey, env);
  if (!key) return { ok: false, reason: 'no-key', provider, label };

  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  if (typeof doFetch !== 'function') return { ok: false, reason: 'network', provider, label };

  const url = typeof entry.url === 'function' ? entry.url(region) : entry.url;

  let response;
  try {
    response = await doFetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    });
  } catch {
    return { ok: false, reason: 'network', provider, label };
  }

  if (!response || typeof response !== 'object') return { ok: false, reason: 'network', provider, label };
  if (response.status === 401 || response.status === 403) {
    return { ok: false, reason: 'unauthorized', provider, label };
  }
  if (!response.ok) return { ok: false, reason: 'network', provider, label };

  let payload;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, reason: 'parse', provider, label };
  }

  // 200 里的业务错误必须在解析之前判掉：这类响应往往带着上一版字段，能解析出数字来。
  let businessFailure = null;
  try {
    businessFailure = entry.failure ? entry.failure(payload) : null;
  } catch {
    businessFailure = 'parse';
  }
  if (businessFailure) return { ok: false, reason: businessFailure, provider, label };

  let parsed;
  try {
    parsed = entry.parse(payload);
  } catch {
    return { ok: false, reason: 'parse', provider, label };
  }
  if (!parsed || !Array.isArray(parsed.windows) || parsed.windows.length === 0) {
    return { ok: false, reason: 'parse', provider, label };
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
