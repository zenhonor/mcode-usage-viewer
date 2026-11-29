import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { configPath, keyHint, readConfig, writeConfig } from './config.mjs';

test('writes and reads the key, and never returns it through keyHint', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hud-config-'));
  const env = { MINIMAX_DATA_DIR: dir };
  try {
    assert.deepEqual(readConfig(env), { subscriptionKey: '', region: 'cn' });
    writeConfig({ subscriptionKey: 'sk-cp-1234567890abcd', region: 'global' }, env);
    assert.deepEqual(readConfig(env), { subscriptionKey: 'sk-cp-1234567890abcd', region: 'global' });
    assert.equal(keyHint('sk-cp-1234567890abcd'), 'sk-cp-…abcd');
    assert.ok(configPath(env).endsWith(join('v2', 'plugin-data', 'session-hud', 'config.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
