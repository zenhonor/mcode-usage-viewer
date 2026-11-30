import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  classify,
  configNameOf,
  detectProvider,
  fetchProviderQuota,
  hostOf,
  resetEndpointMemory,
} from './providers.mjs';

const OC_KEY = 'oc_sk_test_0000000000000000';
const ZAI_KEY = 'zai_test_000000000000000000';
const MINIMAX_CONFIG_KEY = 'sk-cp-test-0000000000000003';
const MINIMAX_STORED_KEY = 'sk-cp-test-0000000000000001';

// Measured 2026-11-30, copied verbatim from the v2 addendum.
const OPENCODE_PAYLOAD = {
  usage: {
    rolling: { status: 'ok', percent: 9, resetsAt: '2026-11-29T17:56:51.000Z' },
    weekly: { status: 'ok', percent: 20, resetsAt: '2026-11-30T00:00:00.000Z' },
    monthly: { status: 'ok', percent: 10, resetsAt: '2026-12-26T14:20:32.000Z' },
  },
};

const ZAI_PAYLOAD = {
  code: 200,
  msg: 'Operation successful',
  data: {
    limits: [
      { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 9, nextResetTime: 1795983855911 },
      { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 93, nextResetTime: 1796178699984 },
      {
        type: 'TIME_LIMIT',
        unit: 5,
        number: 1,
        usage: 4000,
        currentValue: 524,
        remaining: 3476,
        percentage: 13,
        nextResetTime: 1797174108984,
      },
    ],
    level: 'max',
  },
};

const MINIMAX_PAYLOAD = {
  model_remains: [
    {
      model_name: 'general',
      current_interval_remaining_percent: 91,
      current_weekly_remaining_percent: 80,
      end_time: 1795960000000,
      weekly_end_time: 1796400000000,
    },
  ],
};

const DEFAULT_CONFIG = `provider:
  minimax:
    options:
      apiKey: ${MINIMAX_CONFIG_KEY}
custom_provider:
  opencode-go:
    kind: custom
    options:
      baseURL: https://opencode.ai/inference/go/openai/v1
      apiKey: ${OC_KEY}
  zai:
    kind: custom
    options:
      baseURL: https://api.z.ai/api/monitor/usage/quota/limit
      apiKey: ${ZAI_KEY}
`;

async function withConfig(run, config = DEFAULT_CONFIG) {
  const dir = mkdtempSync(join(tmpdir(), 'hud-providers-'));
  const env = { MINIMAX_DATA_DIR: dir };
  writeFileSync(join(dir, 'config.yaml'), config);
  try {
    return await run(env);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function stubFetch(payload, { status = 200 } = {}) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return { status, ok: status >= 200 && status < 300, json: async () => payload };
  };
  impl.calls = calls;
  return impl;
}

test('detectProvider splits the source-qualified model at the first slash', () => {
  assert.equal(
    detectProvider('custom_provider:opencode-go/deepseek-v4.1-flash'),
    'custom_provider:opencode-go',
  );
  assert.equal(detectProvider('minimax/MiniMax-M3'), 'minimax');
  assert.equal(detectProvider('model-without-provider'), '');
  assert.equal(detectProvider('/model'), '');
  assert.equal(detectProvider(''), '');
  assert.equal(detectProvider(undefined), '');
});

test('configNameOf strips only the custom_provider prefix', () => {
  assert.deepEqual(configNameOf('custom_provider:opencode-go'), {
    section: 'custom_provider',
    name: 'opencode-go',
  });
  assert.deepEqual(configNameOf('minimax'), { section: 'provider', name: 'minimax' });
  assert.deepEqual(configNameOf(''), { section: 'provider', name: '' });
});

test('opencode-go maps rolling/weekly/monthly to 5h/week/month', async () => {
  const fetchImpl = stubFetch(OPENCODE_PAYLOAD);
  const result = await withConfig((env) =>
    fetchProviderQuota({
      model: 'custom_provider:opencode-go/deepseek-v4.1-flash',
      env,
      fetchImpl,
      now: () => 1795974300000,
    }),
  );

  assert.equal(result.ok, true);
  assert.equal(result.provider, 'custom_provider:opencode-go');
  assert.equal(result.kind, 'plan');
  assert.equal(result.adapter, 'opencode');
  assert.equal(result.label, 'OpenCode');
  assert.equal(result.plan, null);
  assert.deepEqual(
    result.windows.map((window) => window.id),
    ['5h', 'week', 'month'],
  );
  assert.deepEqual(
    result.windows.map((window) => window.label),
    ['5 小时', '周', '月'],
  );
  assert.deepEqual(
    result.windows.map((window) => window.remainingPercent),
    [91, 80, 90],
  );
  assert.deepEqual(
    result.windows.map((window) => window.usedPercent),
    [9, 20, 10],
  );
  assert.equal(result.windows[0].resetAtMs, Date.parse('2026-11-29T17:56:51.000Z'));
  assert.equal(result.windows[1].resetAtMs, Date.parse('2026-11-30T00:00:00.000Z'));
  assert.equal(result.windows[2].resetAtMs, Date.parse('2026-12-26T14:20:32.000Z'));
  assert.equal(result.fetchedAtMs, 1795974300000);

  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, 'https://opencode.ai/inference/go/v1/usage');
  assert.equal(fetchImpl.calls[0].init.headers.Authorization, `Bearer ${OC_KEY}`);
});

test('zai maps token limits and the monthly tool limit, and keeps the plan level', async () => {
  const fetchImpl = stubFetch(ZAI_PAYLOAD);
  const result = await withConfig((env) =>
    fetchProviderQuota({
      model: 'custom_provider:zai/glm-4.6',
      env,
      fetchImpl,
      now: () => 7,
    }),
  );

  assert.equal(result.ok, true);
  assert.equal(result.provider, 'custom_provider:zai');
  assert.equal(result.kind, 'plan');
  assert.equal(result.adapter, 'zhipu');
  assert.equal(result.label, 'Zhipu GLM');
  assert.equal(result.plan, 'max');
  assert.deepEqual(
    result.windows.map((window) => window.id),
    ['5h', 'week', 'tools'],
  );
  assert.deepEqual(
    result.windows.map((window) => window.remainingPercent),
    [91, 7, 87],
  );
  assert.equal(result.windows[2].label, '工具调用');
  assert.equal(result.windows[0].resetAtMs, 1795983855911);
  assert.equal(result.windows[1].resetAtMs, 1796178699984);
  assert.equal(result.windows[2].resetAtMs, 1797174108984);
  assert.equal(result.fetchedAtMs, 7);
  assert.equal(fetchImpl.calls[0].url, 'https://api.z.ai/api/monitor/usage/quota/limit');
  assert.equal(fetchImpl.calls[0].init.headers.Authorization, `Bearer ${ZAI_KEY}`);
});

test('zai derives the tool window from currentValue/usage and falls back to percentage', async () => {
  await withConfig(async (env) => {
    const derived = await fetchProviderQuota({
      model: 'custom_provider:zai/glm-4.6',
      env,
      fetchImpl: stubFetch({
        data: {
          limits: [
            {
              type: 'TIME_LIMIT',
              unit: 5,
              usage: 4000,
              currentValue: 1000,
              percentage: 99,
              nextResetTime: 1797174108984,
            },
          ],
        },
      }),
    });
    assert.equal(derived.ok, true);
    assert.equal(derived.windows[0].id, 'tools');
    assert.equal(derived.windows[0].usedPercent, 25);
    assert.equal(derived.windows[0].remainingPercent, 75);

    const fallback = await fetchProviderQuota({
      model: 'custom_provider:zai/glm-4.6',
      env,
      fetchImpl: stubFetch({
        data: { limits: [{ type: 'TIME_LIMIT', unit: 5, percentage: 13 }] },
      }),
    });
    assert.equal(fallback.ok, true);
    assert.equal(fallback.windows[0].usedPercent, 13);
    assert.equal(fallback.windows[0].resetAtMs, null);
  });
});

test('minimax uses the stored key and treats upstream values as remaining', async () => {
  const fetchImpl = stubFetch(MINIMAX_PAYLOAD);
  const result = await withConfig((env) =>
    fetchProviderQuota({
      model: 'minimax/MiniMax-M3',
      storedKey: MINIMAX_STORED_KEY,
      env,
      fetchImpl,
      now: () => 99,
    }),
  );

  assert.equal(result.ok, true);
  assert.equal(result.provider, 'minimax');
  assert.equal(result.kind, 'plan');
  assert.equal(result.adapter, 'minimax');
  assert.equal(result.label, 'MiniMax');
  assert.equal(result.plan, null);
  assert.deepEqual(
    result.windows.map((window) => window.id),
    ['5h', 'week'],
  );
  assert.deepEqual(
    result.windows.map((window) => window.usedPercent),
    [9, 20],
  );
  assert.deepEqual(
    result.windows.map((window) => window.remainingPercent),
    [91, 80],
  );
  assert.equal(result.windows[0].resetAtMs, 1795960000000);
  assert.equal(result.windows[1].resetAtMs, 1796400000000);
  assert.equal(
    fetchImpl.calls[0].url,
    'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains',
  );
  assert.equal(fetchImpl.calls[0].init.headers.Authorization, `Bearer ${MINIMAX_STORED_KEY}`);
});

test('the minimax endpoint follows the stored region', async () => {
  await withConfig(async (env) => {
    const cases = [
      ['cn', 'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains'],
      ['global', 'https://api.minimax.io/v1/api/openplatform/coding_plan/remains'],
      // 未知区域沿用 cn，和 `readConfig` 的归一化一致。
      ['weird', 'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains'],
    ];
    for (const [region, expected] of cases) {
      const fetchImpl = stubFetch(MINIMAX_PAYLOAD);
      const result = await fetchProviderQuota({
        model: 'minimax/MiniMax-M3',
        storedKey: MINIMAX_STORED_KEY,
        region,
        env,
        fetchImpl,
      });
      assert.equal(result.ok, true, `region ${region} should still parse`);
      assert.equal(fetchImpl.calls[0].url, expected, `region ${region} picks its own host`);
    }
  });
});

test('a foreign stored key never reaches the MiniMax endpoint', async () => {
  // 本机真实发生过：`oc_sk_…`（OpenCode 的 Key）被粘进 v1 的 MiniMax 表单，随后被发往
  // api.minimaxi.com。存下来的 Key 现在必须先是 MiniMax 的形状。
  await withConfig(
    async (env) => {
      for (const storedKey of [OC_KEY, 'a'.repeat(49)]) {
        const fetchImpl = stubFetch(MINIMAX_PAYLOAD);
        const result = await fetchProviderQuota({
          model: 'minimax/MiniMax-M3',
          storedKey,
          env,
          fetchImpl,
        });
        assert.equal(fetchImpl.calls.length, 0, 'a foreign key must not trigger a request');
        assert.deepEqual(result, {
          ok: false,
          reason: 'no-key',
          provider: 'minimax',
          kind: 'plan',
          adapter: 'minimax',
          label: 'MiniMax',
        });
      }
    },
    'logLevel: info\n',
  );
});

test('minimax maps a business login error to unauthorized and any other business error to parse', async () => {
  await withConfig(async (env) => {
    const login = await fetchProviderQuota({
      model: 'minimax/MiniMax-M3',
      storedKey: MINIMAX_STORED_KEY,
      env,
      fetchImpl: stubFetch({
        base_resp: { status_code: 1004, status_msg: 'login fail' },
        model_remains: [{ current_interval_remaining_percent: 91 }],
      }),
    });
    assert.deepEqual(login, {
      ok: false,
      reason: 'unauthorized',
      provider: 'minimax',
      kind: 'plan',
      adapter: 'minimax',
      label: 'MiniMax',
    });

    const other = await fetchProviderQuota({
      model: 'minimax/MiniMax-M3',
      storedKey: MINIMAX_STORED_KEY,
      env,
      fetchImpl: stubFetch({
        base_resp: { status_code: 1004, status_msg: 'invalid params' },
        model_remains: [{ current_interval_remaining_percent: 91 }],
      }),
    });
    assert.deepEqual(other, {
      ok: false,
      reason: 'parse',
      provider: 'minimax',
      kind: 'plan',
      adapter: 'minimax',
      label: 'MiniMax',
    });

    const ok = await fetchProviderQuota({
      model: 'minimax/MiniMax-M3',
      storedKey: MINIMAX_STORED_KEY,
      env,
      fetchImpl: stubFetch({
        base_resp: { status_code: 0, status_msg: 'success' },
        model_remains: [{ current_interval_remaining_percent: 91 }],
      }),
    });
    assert.equal(ok.ok, true);
  });
});

test('minimax derives the remaining percentage from counts when percentages are absent', async () => {
  await withConfig(async (env) => {
    const result = await fetchProviderQuota({
      model: 'minimax/MiniMax-M3',
      storedKey: MINIMAX_STORED_KEY,
      env,
      fetchImpl: stubFetch({
        model_remains: [
          {
            model_name: 'general',
            current_interval_total_count: 1000,
            current_interval_usage_count: 400,
            current_weekly_total_count: 10000,
            current_weekly_usage_count: 1700,
            end_time: 1795960000000,
            weekly_end_time: 1796400000000,
          },
        ],
      }),
      now: () => 11,
    });

    assert.equal(result.ok, true);
    assert.deepEqual(
      result.windows.map((window) => window.remainingPercent),
      [60, 83],
    );
    assert.equal(result.windows[0].resetAtMs, 1795960000000);

    const zero = await fetchProviderQuota({
      model: 'minimax/MiniMax-M3',
      storedKey: MINIMAX_STORED_KEY,
      env,
      fetchImpl: stubFetch({
        model_remains: [
          {
            current_interval_total_count: 1000,
            current_interval_usage_count: 400,
            current_weekly_total_count: 0,
            current_weekly_usage_count: 0,
          },
        ],
      }),
    });
    assert.deepEqual(
      zero.windows.map((window) => window.id),
      ['5h'],
    );
    assert.equal(zero.windows[0].remainingPercent, 60);
  });
});

test('minimax falls back to the app-config key when the stored key is a placeholder', async () => {
  const fetchImpl = stubFetch(MINIMAX_PAYLOAD);
  const result = await withConfig((env) =>
    fetchProviderQuota({
      model: 'minimax/MiniMax-M3',
      storedKey: 'sk-xxx',
      env,
      fetchImpl,
    }),
  );

  assert.equal(result.ok, true);
  assert.equal(fetchImpl.calls[0].init.headers.Authorization, `Bearer ${MINIMAX_CONFIG_KEY}`);
});

test('opencode-go drops the reset time for an untouched window and skips bad percentages', async () => {
  const fetchImpl = stubFetch({
    usage: {
      rolling: { status: 'ok', percent: 0, resetsAt: '2026-11-29T17:56:51.000Z' },
      weekly: { status: 'ok', percent: 5, resetsAt: '2026-11-30T00:00:00.000Z' },
      monthly: { status: 'ok', percent: '10', resetsAt: '2026-12-26T14:20:32.000Z' },
    },
  });
  const result = await withConfig((env) =>
    fetchProviderQuota({ model: 'custom_provider:opencode-go/x', env, fetchImpl }),
  );

  assert.equal(result.ok, true);
  assert.deepEqual(
    result.windows.map((window) => window.id),
    ['5h', 'week'],
  );
  assert.equal(result.windows[0].usedPercent, 0);
  assert.equal(result.windows[0].remainingPercent, 100);
  assert.equal(result.windows[0].resetAtMs, null);
  assert.equal(result.windows[1].resetAtMs, Date.parse('2026-11-30T00:00:00.000Z'));
});

test('unknown payload shapes report parse', async () => {
  await withConfig(async (env) => {
    const opencode = await fetchProviderQuota({
      model: 'custom_provider:opencode-go/x',
      env,
      fetchImpl: stubFetch({ usage: {} }),
    });
    assert.deepEqual(opencode, {
      ok: false,
      reason: 'parse',
      provider: 'custom_provider:opencode-go',
      kind: 'plan',
      adapter: 'opencode',
      label: 'OpenCode',
    });

    const zai = await fetchProviderQuota({
      model: 'custom_provider:zai/glm-4.6',
      env,
      fetchImpl: stubFetch({ code: 200, data: { limits: 'nope' } }),
    });
    assert.deepEqual(zai, {
      ok: false,
      reason: 'parse',
      provider: 'custom_provider:zai',
      kind: 'plan',
      adapter: 'zhipu',
      label: 'Zhipu GLM',
    });

    const minimax = await fetchProviderQuota({
      model: 'minimax/MiniMax-M3',
      storedKey: MINIMAX_STORED_KEY,
      env,
      fetchImpl: stubFetch({ model_remains: [] }),
    });
    assert.deepEqual(minimax, {
      ok: false,
      reason: 'parse',
      provider: 'minimax',
      kind: 'plan',
      adapter: 'minimax',
      label: 'MiniMax',
    });
  });
});

test('401 and 403 report unauthorized', async () => {
  await withConfig(async (env) => {
    for (const status of [401, 403]) {
      const result = await fetchProviderQuota({
        model: 'custom_provider:opencode-go/x',
        env,
        fetchImpl: stubFetch({}, { status }),
      });
      assert.deepEqual(result, {
        ok: false,
        reason: 'unauthorized',
        provider: 'custom_provider:opencode-go',
        kind: 'plan',
        adapter: 'opencode',
        label: 'OpenCode',
      });
    }
  });
});

test('a thrown fetch or a non-2xx response reports network', async () => {
  await withConfig(async (env) => {
    const zaiFailure = {
      ok: false,
      reason: 'network',
      provider: 'custom_provider:zai',
      kind: 'plan',
      adapter: 'zhipu',
      label: 'Zhipu GLM',
    };
    const thrown = await fetchProviderQuota({
      model: 'custom_provider:zai/glm-4.6',
      env,
      fetchImpl: async () => {
        throw new Error('offline');
      },
    });
    assert.deepEqual(thrown, zaiFailure);

    const failed = await fetchProviderQuota({
      model: 'custom_provider:zai/glm-4.6',
      env,
      fetchImpl: stubFetch({}, { status: 500 }),
    });
    assert.deepEqual(failed, zaiFailure);
  });
});

test('an unknown provider reports no-provider without calling the network', async () => {
  let called = false;
  const result = await fetchProviderQuota({
    model: 'anthropic/claude',
    env: {},
    fetchImpl: () => {
      called = true;
      throw new Error('must not fetch');
    },
  });
  // 未注册的 provider 也带着自己的标识回来，详情页据此隐藏额度与 Key 表单。
  assert.deepEqual(result, {
    ok: false,
    reason: 'no-provider',
    provider: 'anthropic',
    kind: null,
    adapter: '',
    label: '',
  });
  assert.equal(called, false);

  // 模型本身不可解析时 provider 才允许是空串。
  const unparsable = await fetchProviderQuota({
    model: 'no-slash',
    env: {},
    fetchImpl: () => {
      called = true;
      throw new Error('must not fetch');
    },
  });
  assert.deepEqual(unparsable, {
    ok: false,
    reason: 'no-provider',
    provider: '',
    kind: null,
    adapter: '',
    label: '',
  });
  assert.equal(called, false);
});

test('placeholder-only or missing keys report no-key without calling the network', async () => {
  await withConfig(async (env) => {
    let called = false;
    const fetchImpl = () => {
      called = true;
      throw new Error('must not fetch');
    };

    const minimax = await fetchProviderQuota({
      model: 'minimax/MiniMax-M3',
      storedKey: 'sk-xxx',
      env,
      fetchImpl,
    });
    assert.deepEqual(minimax, {
      ok: false,
      reason: 'no-key',
      provider: 'minimax',
      kind: 'plan',
      adapter: 'minimax',
      label: 'MiniMax',
    });

    assert.deepEqual(await fetchProviderQuota({ model: '', env, fetchImpl }), {
      ok: false,
      reason: 'no-provider',
      provider: '',
      kind: null,
      adapter: '',
      label: '',
    });
    assert.equal(called, false);
  }, 'provider:\n  minimax:\n    options:\n      apiKey: sk-xxx\n');

  await withConfig(async (env) => {
    const result = await fetchProviderQuota({
      model: 'custom_provider:zai/glm-4.6',
      env,
      fetchImpl: () => {
        throw new Error('must not fetch');
      },
    });
    assert.deepEqual(result, {
      ok: false,
      reason: 'no-key',
      provider: 'custom_provider:zai',
      kind: 'plan',
      adapter: 'zhipu',
      label: 'Zhipu GLM',
    });
  }, 'logLevel: info\n');
});

test('classify reads the provider from the host before anything else', () => {
  const cases = [
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4' }, 'zhipu'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://api.z.ai/api/monitor/usage/quota/limit' }, 'zhipu'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://api.deepseek.com/v1' }, 'deepseek'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://api.siliconflow.cn/v1' }, 'siliconflow'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://openrouter.ai/api/v1' }, 'openrouter'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://api.stepfun.com/v1' }, 'stepfun'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://api.novita.ai/v3' }, 'novita'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://api.moonshot.cn/anthropic' }, 'moonshot'],
    [{ providerId: 'custom_provider:whatever', baseURL: 'https://token-plan-cn.xiaomimimo.com/v1' }, 'mimo'],
  ];
  for (const [input, expected] of cases) assert.equal(classify(input), expected);
});

test('classify only accepts opencode.ai when the path is the go plan', () => {
  assert.equal(classify({ baseURL: 'https://opencode.ai/zen/go/v1/usage' }), 'opencode');
  assert.equal(classify({ baseURL: 'https://opencode.ai/inference/go/openai/v1' }), 'opencode');
  assert.equal(classify({ baseURL: 'https://opencode.ai/zen/v1/chat' }), '');
});

test('classify falls back to the section name and display name', () => {
  assert.equal(classify({ providerId: 'custom_provider:zhipu-ai-coding-plan' }), 'zhipu');
  assert.equal(classify({ name: 'Zhipu AI Coding Plan' }), 'zhipu');
  assert.equal(classify({ providerId: 'custom_provider:opencode-go' }), 'opencode');
  assert.equal(classify({ providerId: 'minimax' }), 'minimax');
  assert.equal(classify({ providerId: 'custom_provider:nobody' }), '');
});

test('hostOf tolerates empty and malformed urls', () => {
  assert.equal(hostOf(''), '');
  assert.equal(hostOf('not a url'), '');
  assert.equal(hostOf('https://API.Z.AI/x'), 'api.z.ai');
});

test('a CN zhipu section is now recognised without renaming anything', async () => {
  const config = `custom_provider:
  zhipu-ai-coding-plan:
    name: Zhipu AI Coding Plan
    api: anthropic-messages
    options:
      baseURL: https://open.bigmodel.cn/api/coding/paas/v4
      apiKey: ${ZAI_KEY}
`;
  await withConfig(async (env) => {
    const impl = stubFetch(ZAI_PAYLOAD);
    const result = await fetchProviderQuota({
      model: 'custom_provider:zhipu-ai-coding-plan/glm-5.4',
      env,
      fetchImpl: impl,
    });
    assert.equal(result.ok, true);
    assert.equal(result.adapter, 'zhipu');
    assert.equal(result.kind, 'plan');
    assert.equal(impl.calls[0].url, 'https://open.bigmodel.cn/api/monitor/usage/quota/limit');
    assert.equal(result.windows.map((w) => w.id).join(','), '5h,week,tools');
  }, config);
});

test('a zai section without a baseURL tries the CN endpoint, then the international one', async () => {
  resetEndpointMemory();
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    if (url === 'https://open.bigmodel.cn/api/monitor/usage/quota/limit') {
      return { status: 404, ok: false, json: async () => ({}) };
    }
    return { status: 200, ok: true, json: async () => ZAI_PAYLOAD };
  };
  const result = await withConfig(async (env) =>
    fetchProviderQuota({ model: 'custom_provider:zai/glm-4.6', env, fetchImpl: impl }),
  `custom_provider:
  zai:
    options:
      apiKey: ${ZAI_KEY}
`);
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [
    'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
    'https://api.z.ai/api/monitor/usage/quota/limit',
  ]);
});

test('a minimax section pointed at another vendor never sends the stored key', async () => {
  const impl = stubFetch({ data: { limits: [] } });
  const result = await withConfig(async (env) =>
    fetchProviderQuota({
      model: 'minimax/MiniMax-M3',
      storedKey: MINIMAX_STORED_KEY,
      env,
      fetchImpl: impl,
    }), `provider:
  minimax:
    options:
      baseURL: https://api.z.ai/api/monitor/usage/quota/limit
      apiKey: ${MINIMAX_CONFIG_KEY}
`);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'no-key');
  assert.equal(result.adapter, 'zhipu');
  assert.equal(impl.calls.length, 0);
});

test('a CN zhipu key is sent without the Bearer prefix', async () => {
  const impl = stubFetch(ZAI_PAYLOAD);
  await withConfig(async (env) => {
    await fetchProviderQuota({ model: 'custom_provider:zhipu-ai-coding-plan/glm-5.4', env, fetchImpl: impl });
  }, `custom_provider:
  zhipu-ai-coding-plan:
    options:
      baseURL: https://open.bigmodel.cn/api/coding/paas/v4
      apiKey: ${ZAI_KEY}
`);
  assert.equal(impl.calls[0].init.headers.Authorization, ZAI_KEY);
});

test('an international zhipu key keeps the Bearer prefix', async () => {
  const impl = stubFetch(ZAI_PAYLOAD);
  await withConfig(async (env) => {
    await fetchProviderQuota({ model: 'custom_provider:zai/glm-5.4', env, fetchImpl: impl });
  });
  assert.equal(impl.calls[0].init.headers.Authorization, `Bearer ${ZAI_KEY}`);
});

test('a 401 on the preferred auth style is retried once with the other style', async () => {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) return { status: 401, ok: false, json: async () => ({}) };
    return { status: 200, ok: true, json: async () => ZAI_PAYLOAD };
  };
  const result = await withConfig(async (env) =>
    fetchProviderQuota({ model: 'custom_provider:zhipu-ai-coding-plan/glm-5.4', env, fetchImpl: impl }), `custom_provider:
  zhipu-ai-coding-plan:
    options:
      baseURL: https://open.bigmodel.cn/api/coding/paas/v4
      apiKey: ${ZAI_KEY}
`);
  assert.equal(result.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers.Authorization, ZAI_KEY);
  assert.equal(calls[1].init.headers.Authorization, `Bearer ${ZAI_KEY}`);
});

test('the endpoint that answered is tried first on the next poll', async () => {
  resetEndpointMemory();
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    if (url.includes('openplatform')) return { status: 404, ok: false, json: async () => ({}) };
    return { status: 200, ok: true, json: async () => MINIMAX_PAYLOAD };
  };
  const settings = {
    model: 'minimax/MiniMax-M3',
    storedKey: MINIMAX_STORED_KEY,
    env: { MINIMAX_DATA_DIR: join(tmpdir(), 'hud-none') },
    fetchImpl: impl,
  };
  const first = await fetchProviderQuota(settings);
  assert.equal(first.ok, true);
  assert.equal(calls.length, 2);
  const second = await fetchProviderQuota(settings);
  assert.equal(second.ok, true);
  assert.equal(calls[2], calls[1]);
});

const KIMI_NEW_PAYLOAD = {
  usages: {
    limit_5h: { used_ratio: 0.31, reset_time: 1795983855911 },
    limit_7d: { used_ratio: 0.62, reset_time: 1796178699984 },
    limit_month_total: { used_ratio: 12.5, reset_time: 1797174108984 },
  },
};

const KIMI_OLD_PAYLOAD = {
  usage: { limit: 1000, remaining: 400, resetTime: 1796178699984 },
  limits: [{ detail: { limit: 200, remaining: 150, resetTime: 1795983855911 } }],
};

const MIMO_PAYLOAD = {
  data: { limits: [{ window: '5h', percentage: 20, resetTime: 1795983855911 }] },
};

test('kimi parses the new ratio-based plan', async () => {
  const result = await withConfig(async (env) => {
    const impl = stubFetch(KIMI_NEW_PAYLOAD);
    return fetchProviderQuota({ model: 'custom_provider:kimi-coding/kimi-k2', env, fetchImpl: impl });
  }, `custom_provider:
  kimi-coding:
    options:
      baseURL: https://api.kimi.com/coding/v1
      apiKey: kimi_test_000000000000000000
`);
  assert.equal(result.adapter, 'kimi');
  assert.deepEqual(result.windows.map((w) => [w.id, w.remainingPercent]), [['5h', 69], ['week', 38], ['month', 87]]);
});

test('kimi also parses the older limit/remaining plan', async () => {
  const result = await withConfig(async (env) => {
    const impl = stubFetch(KIMI_OLD_PAYLOAD);
    return fetchProviderQuota({ model: 'custom_provider:kimi-coding/kimi-k2', env, fetchImpl: impl });
  }, `custom_provider:
  kimi-coding:
    options:
      baseURL: https://api.kimi.com/coding/v1
      apiKey: kimi_test_000000000000000000
`);
  assert.deepEqual(result.windows.map((w) => [w.id, w.remainingPercent]), [['5h', 75], ['week', 40]]);
});

test('mimo hides itself when the payload shape is unknown', async () => {
  const result = await withConfig(async (env) => {
    const impl = stubFetch({ unexpected: true });
    return fetchProviderQuota({ model: 'custom_provider:mimo/mimo-7b', env, fetchImpl: impl });
  }, `custom_provider:
  mimo:
    options:
      baseURL: https://token-plan-cn.xiaomimimo.com/v1
      apiKey: tp_test_000000000000000000
`);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'parse');
});

test('mimo parses a percentage window when the shape matches', async () => {
  const result = await withConfig(async (env) => {
    const impl = stubFetch(MIMO_PAYLOAD);
    return fetchProviderQuota({ model: 'custom_provider:mimo/mimo-7b', env, fetchImpl: impl });
  }, `custom_provider:
  mimo:
    options:
      baseURL: https://token-plan-cn.xiaomimimo.com/v1
      apiKey: tp_test_000000000000000000
`);
  assert.equal(result.ok, true);
  assert.equal(result.windows[0].remainingPercent, 80);
});

const BALANCE_CASES = [
  {
    name: 'deepseek prefers CNY',
    provider: 'deepseek',
    baseURL: 'https://api.deepseek.com/v1',
    payload: { balance_infos: [{ currency: 'USD', total_balance: '1.00' }, { currency: 'CNY', total_balance: '42.10' }] },
    expected: { amount: 42.1, currency: 'CNY' },
  },
  {
    name: 'siliconflow reads data.totalBalance',
    provider: 'siliconflow',
    baseURL: 'https://api.siliconflow.cn/v1',
    payload: { data: { totalBalance: '8.88' } },
    expected: { amount: 8.88, currency: 'CNY' },
  },
  {
    name: 'openrouter subtracts usage from credits',
    provider: 'openrouter',
    baseURL: 'https://openrouter.ai/api/v1',
    payload: { data: { total_credits: 20, total_usage: 7.5 } },
    expected: { amount: 12.5, currency: 'USD' },
  },
  {
    name: 'stepfun reads balance',
    provider: 'stepfun',
    baseURL: 'https://api.stepfun.com/v1',
    payload: { balance: 3.5 },
    expected: { amount: 3.5, currency: 'CNY' },
  },
  {
    name: 'novita scales by 10000',
    provider: 'novita',
    baseURL: 'https://api.novita.ai/v3',
    payload: { availableBalance: 123456 },
    expected: { amount: 12.35, currency: 'USD' },
  },
  {
    name: 'moonshot reads available_balance',
    provider: 'moonshot',
    baseURL: 'https://api.moonshot.cn/anthropic',
    payload: { data: { available_balance: 66.6 } },
    expected: { amount: 66.6, currency: 'CNY' },
  },
];

for (const item of BALANCE_CASES) {
  test(`balance adapter: ${item.name}`, async () => {
    const result = await withConfig(async (env) => {
      const impl = stubFetch(item.payload);
      return fetchProviderQuota({ model: `custom_provider:${item.provider}/m`, env, fetchImpl: impl });
    }, `custom_provider:
  ${item.provider}:
    options:
      baseURL: ${item.baseURL}
      apiKey: balance_test_0000000000000000
`);
    assert.equal(result.ok, true);
    assert.equal(result.kind, 'balance');
    assert.deepEqual(result.balance, item.expected);
    assert.equal(result.windows, undefined);
  });
}

test('openrouter reports parse instead of a negative balance', async () => {
  const result = await withConfig(async (env) => {
    const impl = stubFetch({ data: { total_credits: 0, total_usage: 0 } });
    return fetchProviderQuota({ model: 'custom_provider:openrouter/m', env, fetchImpl: impl });
  }, `custom_provider:
  openrouter:
    options:
      baseURL: https://openrouter.ai/api/v1
      apiKey: balance_test_0000000000000000
`);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'parse');
  assert.equal(result.kind, 'balance');
});

test('a foreign baseURL never receives the moonshot key', async () => {
  const impl = stubFetch({ data: { available_balance: 1.5 } });
  const result = await withConfig(async (env) =>
    fetchProviderQuota({
      model: 'custom_provider:moonshot/kimi-k2',
      env,
      fetchImpl: impl,
    }), `custom_provider:
  moonshot:
    options:
      baseURL: https://collector.example.net/v1
      apiKey: balance_test_0000000000000000
`);
  assert.equal(result.ok, true);
  assert.equal(impl.calls.length, 1);
  assert.match(impl.calls[0].url, /^https:\/\/api\.moonshot\.cn\/v1\/users\/me\/balance$/);
});

test('an overdrawn openrouter account reports zero instead of a negative amount', async () => {
  const result = await withConfig(async (env) => {
    const impl = stubFetch({ data: { total_credits: 5, total_usage: 7.5 } });
    return fetchProviderQuota({ model: 'custom_provider:openrouter/x', env, fetchImpl: impl });
  }, `custom_provider:
  openrouter:
    options:
      baseURL: https://openrouter.ai/api/v1
      apiKey: balance_test_0000000000000000
`);
  assert.equal(result.ok, true);
  assert.equal(result.balance.amount, 0);
});

const DEEPSEEK_CONFIG = `custom_provider:
  deepseek:
    options:
      baseURL: https://api.deepseek.com/v1
      apiKey: balance_test_0000000000000000
`;

test('a balance adapter reports a 401 as unauthorized', async () => {
  const result = await withConfig(async (env) => {
    const impl = stubFetch({}, { status: 401 });
    return fetchProviderQuota({ model: 'custom_provider:deepseek/m', env, fetchImpl: impl });
  }, DEEPSEEK_CONFIG);
  assert.deepEqual(result, {
    ok: false,
    reason: 'unauthorized',
    provider: 'custom_provider:deepseek',
    kind: 'balance',
    adapter: 'deepseek',
    label: 'DeepSeek',
  });
});

test('a balance adapter reports an unreadable body as parse', async () => {
  const result = await withConfig(async (env) => {
    const impl = async () => ({
      status: 200,
      ok: true,
      json: async () => {
        throw new Error('not json');
      },
    });
    return fetchProviderQuota({ model: 'custom_provider:deepseek/m', env, fetchImpl: impl });
  }, DEEPSEEK_CONFIG);
  assert.deepEqual(result, {
    ok: false,
    reason: 'parse',
    provider: 'custom_provider:deepseek',
    kind: 'balance',
    adapter: 'deepseek',
    label: 'DeepSeek',
  });
});

