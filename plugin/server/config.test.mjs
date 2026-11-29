import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { configPath, keyHint, readConfig, writeConfig } from './config.mjs';

test('writes and reads the key, and never returns it through keyHint', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hud-config-'));
  const env = { MINIMAX_DATA_DIR: dir };
  try {
    assert.deepEqual(readConfig(env), { subscriptionKey: '', region: 'cn' });
    writeConfig({ subscriptionKey: 'sk-cp-1234567890abcd', region: 'global' }, env);
    assert.deepEqual(readConfig(env), { subscriptionKey: 'sk-cp-1234567890abcd', region: 'global' });
    assert.equal(keyHint('sk-cp-1234567890abcd'), 'sk-cp-…abcd');
    assert.equal(keyHint('abcdefghij'), '…');
    assert.ok(configPath(env).startsWith(dir));
    assert.ok(configPath(env).endsWith(join('v2', 'plugin-data', 'session-hud', 'config.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readConfig trims a blank key and falls back on unusable json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hud-config-'));
  const env = { MINIMAX_DATA_DIR: dir };
  try {
    const path = configPath(env);
    mkdirSync(dirname(path), { recursive: true });

    writeFileSync(path, JSON.stringify({ subscriptionKey: '   ', region: 'global' }));
    assert.deepEqual(readConfig(env), { subscriptionKey: '', region: 'global' });

    writeFileSync(path, 'not json');
    assert.deepEqual(readConfig(env), { subscriptionKey: '', region: 'cn' });

    writeFileSync(path, 'null');
    assert.deepEqual(readConfig(env), { subscriptionKey: '', region: 'cn' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readConfig reports real io failures instead of returning defaults', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hud-config-'));
  const env = { MINIMAX_DATA_DIR: dir };
  try {
    mkdirSync(configPath(env), { recursive: true });
    assert.throws(() => readConfig(env));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
