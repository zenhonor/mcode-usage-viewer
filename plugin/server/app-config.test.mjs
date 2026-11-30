import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { appConfigPath, isUsableKey, looksLikeMinimaxKey, readProviderEntry } from './app-config.mjs';

const EMPTY = { apiKey: '', baseURL: '', name: '', api: '' };
const OC_KEY = 'oc_sk_test_0000000000000000';
const ZAI_KEY = 'zai_test_000000000000000000';

function tempEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'hud-app-config-'));
  return { dir, env: { MINIMAX_DATA_DIR: dir } };
}

test('reads provider and custom_provider entries from the machine-written shape', () => {
  const { dir, env } = tempEnv();
  try {
    writeFileSync(
      appConfigPath(env),
      `provider:
  minimax:
    apiKey: sk-xxx
    options:
      baseURL: https://agent.minimax.cn/mavis/api/v1/llm/v1
custom_provider:
  opencode-go:
    kind: custom
    options:
      baseURL: https://opencode.ai/inference/go/openai/v1
      apiKey: ${OC_KEY}
`,
    );

    assert.deepEqual(readProviderEntry('custom_provider', 'opencode-go', env), {
      apiKey: OC_KEY,
      baseURL: 'https://opencode.ai/inference/go/openai/v1',
      name: '',
      api: '',
    });
    assert.deepEqual(readProviderEntry('provider', 'minimax', env), {
      apiKey: 'sk-xxx',
      baseURL: 'https://agent.minimax.cn/mavis/api/v1/llm/v1',
      name: '',
      api: '',
    });
    assert.deepEqual(readProviderEntry('provider', 'missing', env), EMPTY);
    assert.ok(appConfigPath(env).startsWith(dir));
    assert.ok(appConfigPath(env).endsWith('config.yaml'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('isUsableKey rejects placeholders and accepts long keys', () => {
  assert.equal(isUsableKey('sk-xxx'), false);
  assert.equal(isUsableKey('sk-XXX-placeholder'), false);
  assert.equal(isUsableKey('short'), false);
  assert.equal(isUsableKey(''), false);
  assert.equal(isUsableKey(undefined), false);
  assert.equal(isUsableKey(OC_KEY), true);
  assert.equal(isUsableKey('sk-cp-1234567890abcdefghijkl'), true);
  assert.equal(isUsableKey(`sk-cp-${'x'.repeat(30)}`), false);
});

test('looksLikeMinimaxKey accepts only MiniMax shapes', () => {
  // 前缀之后至少 20 个字符：`sk-` 总共 ≥ 23，`sk-cp-` 总共 ≥ 26。
  assert.equal(looksLikeMinimaxKey('sk-cp-test-0000000000000001'), true);
  assert.equal(looksLikeMinimaxKey('sk-abcdefghijklmnopqrst'), true);
  assert.equal(looksLikeMinimaxKey('  sk-cp-test-0000000000000001  '), true);

  assert.equal(looksLikeMinimaxKey('sk-abcdefghijklmnopqrs'), false);
  assert.equal(looksLikeMinimaxKey('sk-cp-short'), false);
  assert.equal(looksLikeMinimaxKey('sk-xxx'), false);
  assert.equal(looksLikeMinimaxKey(`sk-cp-${'x'.repeat(30)}`), false);
  // 实测粘错过的那两个：OpenCode 的 Key 与 49 位 hex 的 Zai Key。
  assert.equal(looksLikeMinimaxKey('oc_sk_test_0000000000000000'), false);
  assert.equal(looksLikeMinimaxKey('a'.repeat(49)), false);

  assert.equal(looksLikeMinimaxKey(''), false);
  assert.equal(looksLikeMinimaxKey(undefined), false);
  assert.equal(looksLikeMinimaxKey(null), false);
});

test('tolerates CRLF, quotes, comments, and blank lines', () => {
  const { dir, env } = tempEnv();
  try {
    const config = [
      '# machine-written config',
      'provider:',
      '  minimax:',
      '    apiKey: "sk-cp-quoted-value"   # trailing comment',
      '',
      'custom_provider:',
      "  opencode-go:",
      "    kind: 'custom'",
      '    options:',
      `      apiKey: "${OC_KEY}"`,
      "      baseURL: 'https://opencode.ai/inference/go/openai/v1'",
    ].join('\r\n');
    writeFileSync(appConfigPath(env), config);

    assert.deepEqual(readProviderEntry('custom_provider', 'opencode-go', env), {
      apiKey: OC_KEY,
      baseURL: 'https://opencode.ai/inference/go/openai/v1',
      name: '',
      api: '',
    });
    assert.deepEqual(readProviderEntry('provider', 'minimax', env), {
      apiKey: 'sk-cp-quoted-value',
      baseURL: '',
      name: '',
      api: '',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ignores keys that belong to a nested models block', () => {
  const { dir, env } = tempEnv();
  try {
    writeFileSync(
      appConfigPath(env),
      `custom_provider:
  opencode-go:
    name: OpenCode Go
    options:
      baseURL: https://opencode.ai/inference/go/openai/v1
      apiKey: ${OC_KEY}
    models:
      deepseek-v4.1-flash:
        options:
          apiKey: model-level-key-must-not-win
          baseURL: https://wrong.example/v1
  zai:
    options:
      apiKey: ${ZAI_KEY}
      name: options-level-name-must-not-win
      api: options-level-api-must-not-win
`,
    );

    assert.deepEqual(readProviderEntry('custom_provider', 'opencode-go', env), {
      apiKey: OC_KEY,
      baseURL: 'https://opencode.ai/inference/go/openai/v1',
      name: 'OpenCode Go',
      api: '',
    });
    assert.deepEqual(readProviderEntry('custom_provider', 'zai', env), {
      apiKey: ZAI_KEY,
      baseURL: '',
      name: '',
      api: '',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prefers a direct apiKey over one under options', () => {
  const { dir, env } = tempEnv();
  try {
    writeFileSync(
      appConfigPath(env),
      `provider:
  minimax:
    apiKey: direct-key-value
    options:
      apiKey: options-key-value
`,
    );
    assert.deepEqual(readProviderEntry('provider', 'minimax', env), {
      apiKey: 'direct-key-value',
      baseURL: '',
      name: '',
      api: '',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('returns empty strings for missing, malformed, and unreadable files', () => {
  const { dir, env } = tempEnv();
  try {
    assert.deepEqual(readProviderEntry('provider', 'minimax', env), EMPTY);

    writeFileSync(appConfigPath(env), 'not: [valid yaml\n\t- ]');
    assert.deepEqual(readProviderEntry('provider', 'minimax', env), EMPTY);

    writeFileSync(appConfigPath(env), 'provider:\n  minimax:\n    apiKey: "unterminated\n');
    assert.deepEqual(readProviderEntry('provider', 'minimax', env), {
      apiKey: '',
      baseURL: '',
      name: '',
      api: '',
    });

    rmSync(appConfigPath(env), { force: true });
    mkdirSync(appConfigPath(env), { recursive: true });
    assert.deepEqual(readProviderEntry('provider', 'minimax', env), EMPTY);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stops a section scan at the next top-level section', () => {
  const { dir, env } = tempEnv();
  try {
    writeFileSync(
      appConfigPath(env),
      `provider:
  minimax:
    apiKey: provider-section-key
custom_provider:
  zai:
    options:
      apiKey: custom-section-key
`,
    );
    assert.equal(readProviderEntry('provider', 'minimax', env).apiKey, 'provider-section-key');
    assert.equal(readProviderEntry('custom_provider', 'zai', env).apiKey, 'custom-section-key');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readProviderEntry also returns the display name and the api style', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hud-appcfg-'));
  try {
    writeFileSync(join(dir, 'config.yaml'), [
      'custom_provider:',
      '  zhipu-ai-coding-plan:',
      '    name: Zhipu AI Coding Plan',
      '    kind: custom',
      '    api: anthropic-messages',
      '    options:',
      '      baseURL: https://open.bigmodel.cn/api/coding/paas/v4',
      '      apiKey: sk-cp-0000000000000000000000000000',
      '',
    ].join('\n'), 'utf8');
    const entry = readProviderEntry('custom_provider', 'zhipu-ai-coding-plan', { MINIMAX_DATA_DIR: dir });
    assert.equal(entry.name, 'Zhipu AI Coding Plan');
    assert.equal(entry.api, 'anthropic-messages');
    assert.equal(entry.baseURL, 'https://open.bigmodel.cn/api/coding/paas/v4');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
