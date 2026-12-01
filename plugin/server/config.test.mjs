import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { configPath, keyHint, readConfig, writeConfig } from './config.mjs';

const MINIMAX_KEY = 'sk-cp-test-1234567890abcdef';
const OC_KEY = 'oc_sk_test_0000000000000000';
const ZAI_KEY = 'a'.repeat(49);

function tempEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'hud-config-'));
  return { dir, env: { MINIMAX_DATA_DIR: dir } };
}

test('writes and reads a provider-bound key, and never returns it through keyHint', () => {
  const { dir, env } = tempEnv();
  try {
    assert.deepEqual(readConfig(env), { keys: { minimax: '' }, region: 'cn', update: { autoCheck: true } });
    writeConfig({ keys: { minimax: MINIMAX_KEY }, region: 'global' }, env);
    assert.deepEqual(readConfig(env), { keys: { minimax: MINIMAX_KEY }, region: 'global', update: { autoCheck: true } });
    assert.deepEqual(JSON.parse(readFileSync(configPath(env), 'utf8')), {
      keys: { minimax: MINIMAX_KEY },
      region: 'global',
      update: { autoCheck: true },
    });
    assert.equal(keyHint(MINIMAX_KEY), 'sk-cp-…cdef');
    assert.equal(keyHint('abcdefghij'), '…');
    assert.ok(configPath(env).startsWith(dir));
    assert.ok(configPath(env).endsWith(join('v2', 'plugin-data', 'mcode-usage-viewer', 'config.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readConfig migrates a legacy flat key only when it is a MiniMax key', () => {
  const { dir, env } = tempEnv();
  try {
    const path = configPath(env);
    mkdirSync(dirname(path), { recursive: true });

    // v1 的 MiniMax Key：认，并折算到 keys.minimax。
    writeFileSync(path, JSON.stringify({ subscriptionKey: MINIMAX_KEY, region: 'cn' }));
    assert.deepEqual(readConfig(env), { keys: { minimax: MINIMAX_KEY }, region: 'cn', update: { autoCheck: true } });

    // 本机真实发生过：别的 provider 的 Key 被粘进了 v1 表单。必须丢弃。
    writeFileSync(path, JSON.stringify({ subscriptionKey: OC_KEY, region: 'cn' }));
    assert.deepEqual(readConfig(env), { keys: { minimax: '' }, region: 'cn', update: { autoCheck: true } });

    writeFileSync(path, JSON.stringify({ subscriptionKey: ZAI_KEY, region: 'global' }));
    assert.deepEqual(readConfig(env), { keys: { minimax: '' }, region: 'global', update: { autoCheck: true } });

    // 新形状优先于任何遗留字段。
    writeFileSync(path, JSON.stringify({ keys: { minimax: MINIMAX_KEY }, subscriptionKey: OC_KEY }));
    assert.deepEqual(readConfig(env), { keys: { minimax: MINIMAX_KEY }, region: 'cn', update: { autoCheck: true } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readConfig trims a blank key and falls back on unusable json', () => {
  const { dir, env } = tempEnv();
  try {
    const path = configPath(env);
    mkdirSync(dirname(path), { recursive: true });

    writeFileSync(path, JSON.stringify({ keys: { minimax: '   ' }, region: 'global' }));
    assert.deepEqual(readConfig(env), { keys: { minimax: '' }, region: 'global', update: { autoCheck: true } });

    writeFileSync(path, 'not json');
    assert.deepEqual(readConfig(env), { keys: { minimax: '' }, region: 'cn', update: { autoCheck: true } });

    writeFileSync(path, 'null');
    assert.deepEqual(readConfig(env), { keys: { minimax: '' }, region: 'cn', update: { autoCheck: true } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readConfig reports real io failures instead of returning defaults', () => {
  const { dir, env } = tempEnv();
  try {
    mkdirSync(configPath(env), { recursive: true });
    assert.throws(() => readConfig(env));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('round-trips the auto-check switch and defaults it to on', () => {
  const { dir, env } = tempEnv();
  try {
    assert.equal(readConfig(env).update.autoCheck, true);
    writeConfig({ keys: { minimax: '' }, region: 'cn', update: { autoCheck: false } }, env);
    assert.equal(readConfig(env).update.autoCheck, false);
    const raw = JSON.parse(readFileSync(configPath(env), 'utf8'));
    assert.deepEqual(raw.update, { autoCheck: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
