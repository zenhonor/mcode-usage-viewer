export const ENDPOINTS = {
  cn: 'https://api.minimaxi.com/v1/token_plan/remains',
  global: 'https://api.minimax.io/v1/token_plan/remains',
};

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function pickNode(payload) {
  const list = payload?.model_remains ?? payload?.data?.model_remains;
  if (Array.isArray(list) && list.length) {
    return list.find((item) => num(item.current_interval_total_count) !== null) ?? list[0];
  }
  return payload?.data ?? payload ?? {};
}

function pick(node, ...keys) {
  for (const key of keys) {
    const value = num(node[key]);
    if (value !== null) return value;
  }
  return null;
}

function percent(remaining, total, used) {
  if (remaining !== null) return Math.round(remaining);
  if (total !== null && total > 0 && used !== null) return Math.round(((total - used) / total) * 100);
  return null;
}

export function parseQuota(payload) {
  const node = pickNode(payload);
  return {
    fiveHour: {
      remainingPercent: percent(
        pick(node, 'current_interval_remaining_percent'),
        pick(node, 'current_interval_total_count'),
        pick(node, 'current_interval_usage_count'),
      ),
      resetAtMs: pick(node, 'end_time', 'current_interval_end_time'),
    },
    weekly: {
      remainingPercent: percent(
        pick(node, 'current_weekly_remaining_percent'),
        pick(node, 'current_weekly_total_count'),
        pick(node, 'current_weekly_usage_count'),
      ),
      resetAtMs: pick(node, 'weekly_end_time'),
    },
  };
}

export async function fetchQuota({ key, region = 'cn', fetchImpl = fetch, now = () => Date.now() }) {
  if (!key) return { ok: false, reason: 'no-key' };
  const url = ENDPOINTS[region] ?? ENDPOINTS.cn;

  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    });
  } catch {
    return { ok: false, reason: 'network' };
  }

  if (response.status === 401 || response.status === 403) return { ok: false, reason: 'unauthorized' };
  if (!response.ok) return { ok: false, reason: 'network' };

  let payload;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, reason: 'parse' };
  }

  const statusCode = num(payload?.base_resp?.status_code);
  if (statusCode !== null && statusCode !== 0) {
    const message = String(payload?.base_resp?.status_msg ?? '');
    return { ok: false, reason: /login|auth|key|secret/i.test(message) ? 'unauthorized' : 'parse' };
  }

  const quota = parseQuota(payload);
  if (quota.fiveHour.remainingPercent === null && quota.weekly.remainingPercent === null) {
    return { ok: false, reason: 'parse' };
  }
  return { ok: true, ...quota, fetchedAtMs: now(), endpoint: region };
}
