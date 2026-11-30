import { isUsableKey, looksLikeMinimaxKey, readProviderEntry } from './app-config.mjs';

const CUSTOM_PREFIX = 'custom_provider:';

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const asMs = (value) => {
  const ms = finite(value);
  return ms !== null && ms > 0 ? ms : null;
};
const clamp = (value) => Math.min(100, Math.max(0, Math.round(value)));

function windowOf(id, label, usedPercent, resetAtMs) {
  const used = clamp(usedPercent);
  return { id, label, usedPercent: used, remainingPercent: 100 - used, resetAtMs: asMs(resetAtMs) };
}

// ---------- 计划类解析器 ----------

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
    // 未使用过的窗口上游会给一个占位重置时间，`percent === 0` 时丢弃倒计时。
    const resetAtMs = used === 0 || typeof node.resetsAt !== 'string' ? null : Date.parse(node.resetsAt);
    windows.push(windowOf(spec.id, spec.label, used, resetAtMs));
  }
  return windows.length ? { windows, plan: null } : null;
}

const ZHIPU_TOKEN_WINDOWS = {
  3: { id: '5h', label: '5 小时' },
  6: { id: 'week', label: '周' },
};
const ZHIPU_ORDER = ['5h', 'week', 'tools'];

function parseZhipu(payload) {
  const data = payload?.data;
  if (!data || typeof data !== 'object') return null;
  const limits = Array.isArray(data.limits) ? data.limits : [];

  const windows = new Map();
  for (const limit of limits) {
    if (!limit || typeof limit !== 'object') continue;
    const unit = finite(limit.unit);

    if (limit.type === 'TOKENS_LIMIT') {
      const spec = unit === null ? undefined : ZHIPU_TOKEN_WINDOWS[unit];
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

  const ordered = ZHIPU_ORDER.map((id) => windows.get(id)).filter(Boolean);
  if (!ordered.length) return null;
  const plan = typeof data.level === 'string' && data.level.trim() ? data.level.trim() : null;
  return { windows: ordered, plan };
}

const KIMI_USAGES = [
  ['5h', '5 小时', 'limit_5h'],
  ['week', '7 天', 'limit_7d'],
  ['month', '月总额', 'limit_month_total'],
  ['code', '月编程', 'limit_month_code'],
];
const KIMI_ORDER = ['5h', 'week', 'month', 'code'];

function ratioPercent(node) {
  const raw =
    finite(node?.used_ratio) ?? finite(node?.usedRatio) ?? finite(node?.percentage) ?? null;
  if (raw === null) return null;
  return raw <= 1 ? raw * 100 : raw;
}

function limitPercent(node) {
  const total = finite(node?.limit);
  const remaining = finite(node?.remaining);
  if (total !== null && total > 0 && remaining !== null) return ((total - remaining) / total) * 100;
  return finite(node?.percentage);
}

// 新套餐按 used_ratio 给比例，老套餐按 limit/remaining 给数量；两套都要认，认不出就整块隐藏。
function parseKimi(payload) {
  const windows = new Map();

  const usages = payload?.usages;
  if (usages && typeof usages === 'object') {
    for (const [id, label, key] of KIMI_USAGES) {
      const node = usages[key];
      if (!node || typeof node !== 'object' || windows.has(id)) continue;
      const used = ratioPercent(node);
      if (used === null) continue;
      windows.set(id, windowOf(id, label, used, finite(node.reset_time) ?? finite(node.resetTime)));
    }
  }

  const weekly = payload?.usage;
  if (weekly && typeof weekly === 'object' && !windows.has('week')) {
    const used = limitPercent(weekly);
    if (used !== null) {
      windows.set('week', windowOf('week', '7 天', used, finite(weekly.resetTime) ?? finite(weekly.reset_time)));
    }
  }

  const limits = Array.isArray(payload?.limits) ? payload.limits : [];
  for (const limit of limits) {
    const detail = limit?.detail;
    if (!detail || typeof detail !== 'object' || windows.has('5h')) continue;
    const used = limitPercent(detail);
    if (used === null) continue;
    windows.set('5h', windowOf('5h', '5 小时', used, finite(detail.resetTime) ?? finite(detail.reset_time)));
  }

  const ordered = KIMI_ORDER.map((id) => windows.get(id)).filter(Boolean);
  return ordered.length ? { windows: ordered, plan: null } : null;
}

const MIMO_WINDOWS = [
  ['5h', '5 小时'],
  ['week', '周'],
  ['month', '月'],
];

// 小米的响应形态未实测（见 spec v3-10）：只认「limits[] 里带百分比与窗口名」这一种，认不出返回 null。
function parseMimo(payload) {
  const data = payload?.data ?? payload;
  const limits = Array.isArray(data?.limits) ? data.limits : [];
  const windows = [];

  for (const limit of limits) {
    if (!limit || typeof limit !== 'object') continue;
    const used =
      finite(limit.percentage) ?? finite(limit.usedPercent) ?? finite(limit.used_percent) ?? null;
    if (used === null) continue;
    const rawId = String(limit.window ?? limit.period ?? limit.type ?? '').toLowerCase();
    const spec = MIMO_WINDOWS.find(([id]) => rawId.includes(id)) ?? MIMO_WINDOWS[windows.length];
    if (!spec || windows.some((window) => window.id === spec[0])) continue;
    windows.push(windowOf(spec[0], spec[1], used, finite(limit.resetTime) ?? finite(limit.reset_time)));
  }

  return windows.length ? { windows, plan: null } : null;
}

const money = (value) => {
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};

function parseDeepseek(payload) {
  const infos = Array.isArray(payload?.balance_infos) ? payload.balance_infos : [];
  const pick =
    infos.find((info) => String(info?.currency ?? '').toUpperCase() === 'CNY') ?? infos[0];
  const amount = money(pick?.total_balance);
  if (amount === null) return null;
  return { amount, currency: String(pick?.currency ?? 'CNY').toUpperCase() };
}

function parseSiliconflow(payload) {
  const amount = money(payload?.data?.totalBalance);
  return amount === null ? null : { amount, currency: 'CNY' };
}

// 剩余额度 = 总授信 - 已用；没有授信的账户不显示，避免出现负数。
function parseOpenrouter(payload) {
  const credits = money(payload?.data?.total_credits);
  const used = money(payload?.data?.total_usage) ?? 0;
  if (credits === null || credits <= 0) return null;
  return { amount: Math.max(0, Math.round((credits - used) * 100) / 100), currency: 'USD' };
}

function parseStepfun(payload) {
  const amount = money(payload?.balance);
  return amount === null ? null : { amount, currency: 'CNY' };
}

function parseNovita(payload) {
  const raw = money(payload?.availableBalance);
  return raw === null ? null : { amount: Math.round((raw / 10000) * 100) / 100, currency: 'USD' };
}

function parseMoonshot(payload) {
  const amount = money(payload?.data?.available_balance);
  return amount === null ? null : { amount, currency: 'CNY' };
}

// 余额型的两个端点用配置里的 host 拼常量路径：只允许该 adapter 自己的域名，
// 否则一个改了 baseURL 的段名就能把 Key 带到别处。
function balanceHost(spec, host) {
  const allowed = Array.isArray(spec.hosts) ? spec.hosts : [];
  if (allowed.length === 0) return '';
  return allowed.includes(host) ? host : allowed[0];
}

const BALANCE_ADAPTERS = new Map([
  ['deepseek', { label: 'DeepSeek', url: 'https://api.deepseek.com/user/balance', parse: parseDeepseek }],
  [
    'siliconflow',
    {
      label: 'SiliconFlow',
      url: ({ host }) => `https://${host}/v1/user/info`,
      hosts: ['api.siliconflow.cn', 'api.siliconflow.com'],
      parse: parseSiliconflow,
    },
  ],
  ['openrouter', { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1/credits', parse: parseOpenrouter }],
  ['stepfun', { label: 'StepFun', url: 'https://api.stepfun.com/v1/accounts', parse: parseStepfun }],
  ['novita', { label: 'Novita', url: 'https://api.novita.ai/v3/user/balance', parse: parseNovita }],
  [
    'moonshot',
    {
      label: 'Moonshot',
      url: ({ host }) => `https://${host}/v1/users/me/balance`,
      hosts: ['api.moonshot.cn', 'api.moonshot.ai'],
      parse: parseMoonshot,
    },
  ],
]);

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

// 上游的百分比是「剩余」；只给 counts 的账号没有百分比字段，用 total - used 折算。
function minimaxRemaining(node, remainingKey, totalKey, usedKey) {
  const remaining = finite(node[remainingKey]);
  if (remaining !== null) return remaining;
  const total = finite(node[totalKey]);
  const used = finite(node[usedKey]);
  if (total !== null && total > 0 && used !== null) return ((total - used) / total) * 100;
  return null;
}

// 200 响应里的业务错误：MiniMax 用 `base_resp.status_code` 表达「登录态没了」。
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

// ---------- 身份识别 ----------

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

export function hostOf(url) {
  if (typeof url !== 'string' || !url) return '';
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return '';
  }
}

function pathOf(url) {
  if (typeof url !== 'string' || !url) return '';
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return '';
  }
}

const HOST_RULES = [
  ['minimax', ['api.minimaxi.com', 'api.minimax.io']],
  ['zhipu', ['open.bigmodel.cn', 'api.z.ai']],
  ['kimi', ['api.kimi.com']],
  ['moonshot', ['api.moonshot.cn', 'api.moonshot.ai']],
  ['mimo', ['xiaomimimo.com']],
  ['deepseek', ['api.deepseek.com']],
  ['siliconflow', ['api.siliconflow.cn', 'api.siliconflow.com']],
  ['openrouter', ['openrouter.ai']],
  ['stepfun', ['api.stepfun.com']],
  ['novita', ['api.novita.ai']],
];

const TOKEN_ALIASES = [
  ['zhipu', ['zai', 'zhipu', 'bigmodel', 'glm']],
  ['kimi', ['kimi']],
  ['moonshot', ['moonshot']],
  ['opencode', ['opencode', 'zen']],
  ['mimo', ['mimo', 'xiaomi']],
  ['minimax', ['minimax']],
  ['deepseek', ['deepseek']],
  ['siliconflow', ['siliconflow']],
  ['openrouter', ['openrouter']],
  ['stepfun', ['stepfun']],
  ['novita', ['novita']],
];

const OPENCODE_GO_PATHS = ['/zen/go', '/inference/go'];

export function classify({ providerId = '', baseURL = '', name = '' } = {}) {
  const host = hostOf(baseURL);
  // 同一个 opencode.ai 也承载普通 Zen 模型；只有 go 套餐的路径能查用量。
  if (host === 'opencode.ai') {
    const path = pathOf(baseURL);
    return OPENCODE_GO_PATHS.some((part) => path.includes(part)) ? 'opencode' : '';
  }
  for (const [adapter, hosts] of HOST_RULES) {
    if (hosts.some((candidate) => host === candidate || host.endsWith(`.${candidate}`))) return adapter;
  }
  const tokens = new Set(
    `${String(providerId).replace(CUSTOM_PREFIX, '')} ${String(name)}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(' ')
      .filter(Boolean),
  );
  for (const [adapter, words] of TOKEN_ALIASES) {
    if (words.some((word) => tokens.has(word))) return adapter;
  }
  return '';
}

// ---------- 注册表 ----------

const MINIMAX_URLS = {
  cn: [
    'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains',
    'https://api.minimaxi.com/v1/token_plan/remains',
  ],
  global: [
    'https://api.minimax.io/v1/api/openplatform/coding_plan/remains',
    'https://api.minimax.io/v1/token_plan/remains',
  ],
};
const ZHIPU_CN_URL = 'https://open.bigmodel.cn/api/monitor/usage/quota/limit';
const ZHIPU_INTL_URL = 'https://api.z.ai/api/monitor/usage/quota/limit';
const OPENCODE_URLS = {
  zen: 'https://opencode.ai/zen/go/v1/usage',
  inference: 'https://opencode.ai/inference/go/v1/usage',
};

const AUTH_STYLES = {
  bearer: (key) => ({ Authorization: `Bearer ${key}`, Accept: 'application/json' }),
  raw: (key) => ({ Authorization: key, Accept: 'application/json' }),
};

function otherStyle(style) {
  return style === 'raw' ? 'bearer' : 'raw';
}

// 成功过的端点按 adapter + region + host 记住；进程重启即失效，不需要落盘。
const endpointMemory = new Map();

// 测试需要干净的起点：模块级状态会跨用例残留，断言端点顺序的用例先调它。
export function resetEndpointMemory() {
  endpointMemory.clear();
}

const PLAN_ADAPTERS = new Map([
  [
    'minimax',
    {
      label: 'MiniMax',
      auth: () => 'bearer',
      endpoints: ({ region }) => MINIMAX_URLS[region] ?? MINIMAX_URLS.cn,
      parse: parseMinimax,
      failure: minimaxBusinessError,
    },
  ],
  [
    'zhipu',
    {
      label: 'Zhipu GLM',
      auth: ({ host }) => (host === 'api.z.ai' ? 'bearer' : 'raw'),
      retryOtherAuth: true,
      endpoints: ({ host }) => {
        if (host === 'api.z.ai') return [ZHIPU_INTL_URL, ZHIPU_CN_URL];
        if (host === 'open.bigmodel.cn') return [ZHIPU_CN_URL, ZHIPU_INTL_URL];
        // 没有 baseURL（或不是这两家）时不要假定是国内站：国内优先，但国际站也试一次。
        return [ZHIPU_CN_URL, ZHIPU_INTL_URL];
      },
      parse: parseZhipu,
    },
  ],
  [
    'opencode',
    {
      label: 'OpenCode',
      auth: () => 'bearer',
      endpoints: ({ path }) =>
        path.includes('/inference/go')
          ? [OPENCODE_URLS.inference, OPENCODE_URLS.zen]
          : [OPENCODE_URLS.zen, OPENCODE_URLS.inference],
      parse: parseOpenCodeGo,
    },
  ],
  [
    'kimi',
    {
      label: 'Kimi',
      auth: () => 'bearer',
      endpoints: () => ['https://api.kimi.com/coding/v1/usages'],
      parse: parseKimi,
    },
  ],
  [
    'mimo',
    {
      label: 'Xiaomi MiMo',
      auth: () => 'bearer',
      endpoints: () => ['https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan'],
      parse: parseMimo,
    },
  ],
]);

const EMPTY_ENTRY = { apiKey: '', baseURL: '', name: '', api: '' };

function readEntry(provider, env) {
  const { section, name } = configNameOf(provider);
  try {
    return readProviderEntry(section, name, env);
  } catch {
    return { ...EMPTY_ENTRY };
  }
}

function resolveKey(provider, adapter, storedKey, entry) {
  // 内置 provider 段（`provider: <id>`）的 Key 只属于该 id 自己的 adapter：
  // 一个把 baseURL 指到别家的 provider:minimax 段不能把它的 Key 带出去。
  if (!provider.startsWith(CUSTOM_PREFIX) && provider !== adapter) return '';
  // 插件自存的那把 Key 只属于 MiniMax，而且 adapter 也必须真的是 minimax：
  // 一个把 baseURL 指到别家的 provider:minimax 不能把这把 Key 带出去。
  if (provider === 'minimax' && adapter === 'minimax' && looksLikeMinimaxKey(storedKey)) {
    return storedKey.trim();
  }
  return isUsableKey(entry.apiKey) ? entry.apiKey.trim() : '';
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
  const entry = readEntry(provider, env);
  const adapter = classify({ providerId: provider, baseURL: entry.baseURL, name: entry.name });
  const plan = adapter ? PLAN_ADAPTERS.get(adapter) : undefined;
  const balance = adapter ? BALANCE_ADAPTERS.get(adapter) : undefined;
  if (!plan && !balance) {
    return { ok: false, reason: 'no-provider', provider, kind: null, adapter: '', label: '' };
  }
  const kind = plan ? 'plan' : 'balance';
  const label = (plan ?? balance).label;

  const key = resolveKey(provider, adapter, storedKey, entry);
  if (!key) return { ok: false, reason: 'no-key', provider, kind, adapter, label };

  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  if (typeof doFetch !== 'function') {
    return { ok: false, reason: 'network', provider, kind, adapter, label };
  }

  const host = hostOf(entry.baseURL);
  const path = pathOf(entry.baseURL);

  if (balance) {
    const safeHost = balanceHost(balance, host);
    const url = typeof balance.url === 'function' ? balance.url({ host: safeHost }) : balance.url;
    let response;
    try {
      response = await doFetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      });
    } catch {
      return { ok: false, reason: 'network', provider, kind, adapter, label };
    }
    if (!response || typeof response !== 'object') {
      return { ok: false, reason: 'network', provider, kind, adapter, label };
    }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, reason: 'unauthorized', provider, kind, adapter, label };
    }
    if (!response.ok) return { ok: false, reason: 'network', provider, kind, adapter, label };
    let payload;
    try {
      payload = await response.json();
    } catch {
      return { ok: false, reason: 'parse', provider, kind, adapter, label };
    }
    let parsed;
    try {
      parsed = balance.parse(payload);
    } catch {
      return { ok: false, reason: 'parse', provider, kind, adapter, label };
    }
    if (!parsed || !Number.isFinite(parsed.amount)) {
      return { ok: false, reason: 'parse', provider, kind, adapter, label };
    }
    return { ok: true, provider, kind, adapter, label, balance: parsed, fetchedAtMs: now() };
  }

  const preference = `${adapter}:${region}:${host}`;
  const preferredUrl = endpointMemory.get(preference);
  const endpoints = plan.endpoints({ region, host, path });
  const ordered = preferredUrl
    ? [preferredUrl, ...endpoints.filter((url) => url !== preferredUrl)]
    : endpoints;
  const style = plan.auth({ host });
  const styles = plan.retryOtherAuth ? [style, otherStyle(style)] : [style];

  let sawUnauthorized = false;
  let sawPayload = false;

  for (const url of ordered) {
    for (const candidate of styles) {
      let response;
      try {
        response = await doFetch(url, { method: 'GET', headers: AUTH_STYLES[candidate](key) });
      } catch {
        break;
      }
      if (!response || typeof response !== 'object') break;
      if (response.status === 401 || response.status === 403) {
        sawUnauthorized = true;
        continue;
      }
      if (!response.ok) break;

      let payload;
      try {
        payload = await response.json();
      } catch {
        break;
      }
      sawPayload = true;

      let businessFailure = null;
      try {
        businessFailure = plan.failure ? plan.failure(payload) : null;
      } catch {
        businessFailure = 'parse';
      }
      if (businessFailure === 'unauthorized') {
        sawUnauthorized = true;
        break;
      }
      if (businessFailure) break;

      let parsed;
      try {
        parsed = plan.parse(payload);
      } catch {
        break;
      }
      if (!parsed || !Array.isArray(parsed.windows) || parsed.windows.length === 0) break;

      endpointMemory.set(preference, url);
      return {
        ok: true,
        provider,
        kind: 'plan',
        adapter,
        label,
        plan: typeof parsed.plan === 'string' ? parsed.plan : null,
        windows: parsed.windows,
        fetchedAtMs: now(),
      };
    }
  }

  const reason = sawUnauthorized ? 'unauthorized' : sawPayload ? 'parse' : 'network';
  return { ok: false, reason, provider, kind, adapter, label };
}
