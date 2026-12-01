import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const SERVER_DIR = fileURLToPath(new URL('.', import.meta.url));
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));

function makeDataDir() {
  const root = mkdtempSync(join(tmpdir(), 'hud-data-'));
  mkdirSync(join(root, 'v2', 'sqlite'), { recursive: true });
  const dbPath = join(root, 'v2', 'sqlite', 'runtime-state.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE local_runtime_message_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL, msg_id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL, data_json TEXT NOT NULL)`);
  db.prepare('INSERT INTO local_runtime_message_rows (session_id, msg_id, created_at_ms, data_json) VALUES (?,?,?,?)')
    .run('mvs_test', 'm1', 10, JSON.stringify({ usage: { input_tokens: 100, output_tokens: 10, cache_read: 900, request_duration_ms: 1000 } }));
  db.close();
  return root;
}

function handshake(env, messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['hud-server.mjs'], { cwd: SERVER_DIR, env: { ...process.env, ...env } });
    const replies = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('server timed out'));
    }, 8000);
    createInterface({ input: child.stdout }).on('line', (line) => {
      replies.push(JSON.parse(line));
      if (replies.length >= messages.length) {
        clearTimeout(timer);
        child.kill();
        resolve(replies);
      }
    });
    for (const message of messages) child.stdin.write(JSON.stringify(message) + '\n');
  });
}

function toolPayload(reply) {
  return JSON.parse(reply.result.content[0].text);
}

function configPayload(overrides = {}) {
  return { ok: true, hasKey: false, keyHint: '', region: 'cn', autoCheck: true, ...overrides };
}

function byId(replies) {
  return new Map(replies.map((reply) => [reply.id, reply]));
}

function freshConfigDir() {
  return mkdtempSync(join(tmpdir(), 'hud-config-'));
}

test('answers initialize, lists tools and returns session stats', async () => {
  const dataDir = makeDataDir();
  try {
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'session_stats', arguments: { sessionId: 'mvs_test' } } },
    ]);

    assert.equal(replies[0].result.serverInfo.name, 'hud');
    // The handshake must advertise the packaged version, not a hardcoded one: the whole
    // update flow trusts plugin.json as the single source of the installed version.
    assert.equal(
      replies[0].result.serverInfo.version,
      JSON.parse(readFileSync(join(PACKAGE_ROOT, '.minimax-plugin', 'plugin.json'), 'utf8')).version,
    );
    const names = replies[1].result.tools.map((tool) => tool.name);
    assert.deepEqual([...names].sort(), [
      'check_update',
      'get_config',
      'install_update',
      'provider_quota',
      'rollback_update',
      'session_stats',
      'set_config',
      'update_status',
    ]);

    const payload = JSON.parse(replies[2].result.content[0].text);
    assert.equal(payload.ok, true);
    assert.equal(payload.turns, 1);
    assert.equal(payload.input, 100);
    assert.equal(payload.cacheRead, 900);
    assert.equal(payload.hitRate, 90);
    assert.equal(payload.calls, 1);
    assert.equal(payload.tpsGen, null);
    assert.equal(payload.tpsE2E, 10);
    assert.equal(payload.groups.main.calls, 1);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('reports a missing database instead of crashing', async () => {
  const replies = await handshake({ MINIMAX_DATA_DIR: join(tmpdir(), 'hud-no-such-dir') }, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'session_stats', arguments: { sessionId: 'mvs_test' } } },
  ]);
  const payload = JSON.parse(replies[1].result.content[0].text);
  assert.equal(payload.ok, false);
  assert.equal(payload.reason, 'db-missing');
});

test('the bundled declaration resolves from both the json directory and the package root', () => {
  const declarationPath = resolve(PACKAGE_ROOT, 'hud.mcp.json');
  const declaration = JSON.parse(readFileSync(declarationPath, 'utf8'));
  const server = declaration.mcpServers.hud;

  assert.equal(server.type, 'stdio');
  assert.equal(server.command, 'node');

  const expected = resolve(PACKAGE_ROOT, 'server', 'hud-server.mjs');
  assert.ok(existsSync(expected), `expected the bundled server at ${expected}`);

  const fromDeclarationDir = server.args.map((arg) => resolve(dirname(declarationPath), arg));
  const fromPackageRoot = server.args.map((arg) => resolve(PACKAGE_ROOT, arg));
  assert.deepEqual(fromDeclarationDir, [expected]);
  assert.deepEqual(fromPackageRoot, [expected]);
  assert.ok(existsSync(fromDeclarationDir[0]));
  assert.ok(existsSync(fromPackageRoot[0]));

  const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, '.minimax-plugin', 'plugin.json'), 'utf8'));
  assert.deepEqual(manifest.mcpServers, ['hud.mcp.json']);
});

test('get_config starts empty and set_config stores a masked key', async () => {
  const dataDir = freshConfigDir();
  const key = 'sk-cp-test-abcdefghijklmnop';
  try {
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_config', arguments: {} } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'set_config', arguments: { subscriptionKey: key, region: 'global' } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_config', arguments: {} } },
    ]);
    const repliesById = byId(replies);

    assert.deepEqual(toolPayload(repliesById.get(1)), configPayload());

    const saved = toolPayload(repliesById.get(2));
    assert.deepEqual(saved, configPayload({ hasKey: true, keyHint: 'sk-cp-…mnop', region: 'global' }));
    assert.ok(!saved.keyHint.includes('abcdefghij'));

    assert.deepEqual(toolPayload(repliesById.get(3)), saved);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('set_config with only a region keeps the stored key', async () => {
  const dataDir = freshConfigDir();
  const key = 'sk-cp-region-keep-00000001';
  const configFile = join(dataDir, 'v2', 'plugin-data', 'mcode-usage-viewer', 'config.json');
  try {
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_config', arguments: { subscriptionKey: key, region: 'cn' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'set_config', arguments: { region: 'global' } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_config', arguments: {} } },
    ]);
    const repliesById = byId(replies);
    const stored = toolPayload(repliesById.get(1));
    assert.equal(stored.hasKey, true);

    const moved = toolPayload(repliesById.get(2));
    assert.equal(moved.ok, true);
    assert.equal(moved.hasKey, true, 'a region-only call must not clear the stored key');
    assert.equal(moved.region, 'global');
    assert.equal(moved.keyHint, stored.keyHint);
    assert.equal(moved.autoCheck, true);

    const after = toolPayload(repliesById.get(3));
    assert.equal(after.hasKey, true);
    assert.equal(after.region, 'global');
    assert.equal(after.autoCheck, true);

    const onDisk = JSON.parse(readFileSync(configFile, 'utf8'));
    assert.equal(onDisk.keys.minimax, key);
    assert.equal(onDisk.region, 'global');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('set_config clears the stored key only for an explicit empty string', async () => {
  const dataDir = freshConfigDir();
  try {
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_config', arguments: { subscriptionKey: 'sk-cp-clear-me-000000000000', region: 'cn' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'set_config', arguments: { subscriptionKey: '' } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_config', arguments: {} } },
    ]);
    const repliesById = byId(replies);
    assert.equal(toolPayload(repliesById.get(1)).hasKey, true);

    const cleared = configPayload();
    assert.deepEqual(toolPayload(repliesById.get(2)), cleared);
    assert.deepEqual(toolPayload(repliesById.get(3)), cleared);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('provider_quota reports no-provider without a key or a network call', async () => {
  const dataDir = freshConfigDir();
  try {
    // No key is stored anywhere. A registered provider would answer `no-key` here, so
    // `no-provider` proves the registry check short-circuits before any fetch.
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'provider_quota', arguments: { model: 'acme/whatever' } } },
    ]);
    assert.deepEqual(toolPayload(replies[0]), {
      ok: false,
      reason: 'no-provider',
      provider: 'acme',
      kind: null,
      adapter: '',
      label: '',
    });
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('provider_quota keeps the v3 shape for an unregistered custom provider', async () => {
  const dataDir = freshConfigDir();
  try {
    // `custom_provider:` is source-qualified, so `detectProvider` keeps the prefix and the
    // registry misses. The v3 fields must still be present and empty, not missing: the hook
    // reads `kind` to pick a panel and would otherwise fall back to a plan layout.
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'provider_quota', arguments: { model: 'custom_provider:nobody/model' } } },
    ]);
    const payload = toolPayload(replies[0]);
    assert.equal(payload.ok, false);
    assert.equal(payload.reason, 'no-provider');
    assert.equal(payload.provider, 'custom_provider:nobody');
    assert.equal(payload.kind, null);
    assert.equal(payload.adapter, '');
    assert.equal(payload.label, '');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('provider_quota reports no-key when config.yaml holds no usable key', async () => {
  const dataDir = freshConfigDir();
  try {
    writeFileSync(join(dataDir, 'config.yaml'), [
      'custom_provider:',
      '  opencode-go:',
      '    options:',
      '      apiKey: sk-xxx',
      '',
    ].join('\n'), 'utf8');
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'provider_quota', arguments: { model: 'custom_provider:opencode-go/x' } } },
    ]);
    assert.deepEqual(toolPayload(replies[0]), {
      ok: false,
      reason: 'no-key',
      provider: 'custom_provider:opencode-go',
      kind: 'plan',
      adapter: 'opencode',
      label: 'OpenCode',
    });
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('set_config rejects another provider\'s key and keeps the stored MiniMax key', async () => {
  const dataDir = freshConfigDir();
  const key = 'sk-cp-keep-me-000000000000';
  try {
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_config', arguments: { subscriptionKey: key, region: 'cn' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'set_config', arguments: { subscriptionKey: 'oc_sk_test_0000000000000000' } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_config', arguments: {} } },
    ]);
    const repliesById = byId(replies);
    assert.equal(toolPayload(repliesById.get(1)).hasKey, true);

    const rejected = toolPayload(repliesById.get(2));
    assert.deepEqual(rejected, { ok: false, reason: 'not-minimax' });
    assert.equal(repliesById.get(2).result.isError, undefined);

    // 被拒的那次没有写盘：原 Key 仍在。
    assert.equal(toolPayload(repliesById.get(3)).hasKey, true);
    assert.equal(toolPayload(repliesById.get(3)).keyHint, 'sk-cp-…0000');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('set_config reports an io failure instead of a JSON-RPC error', async () => {
  const dataDir = freshConfigDir();
  try {
    mkdirSync(join(dataDir, 'v2', 'plugin-data'), { recursive: true });
    writeFileSync(join(dataDir, 'v2', 'plugin-data', 'mcode-usage-viewer'), 'not a directory');
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_config', arguments: { subscriptionKey: 'sk-cp-io-failure-0000000001' } } },
    ]);
    assert.deepEqual(toolPayload(replies[0]), { ok: false, reason: 'io' });
    assert.equal(replies[0].result.isError, undefined);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('get_config and provider_quota answer an unreadable config with the io shape', async () => {
  const dataDir = freshConfigDir();
  try {
    // A file where the mcode-usage-viewer directory belongs does NOT make `readConfig` throw:
    // `existsSync(config.json)` just returns false. A directory at the config path does:
    // `existsSync` is true and `readFileSync` fails with EISDIR (not a SyntaxError).
    mkdirSync(join(dataDir, 'v2', 'plugin-data', 'mcode-usage-viewer', 'config.json'), { recursive: true });
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_config', arguments: {} } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'provider_quota', arguments: { model: 'custom_provider:opencode-go/x' } } },
    ]);
    const repliesById = byId(replies);
    assert.deepEqual(toolPayload(repliesById.get(1)), { ok: false, reason: 'io' });
    // readConfig throws before the provider registry or any fetch is reached.
    assert.deepEqual(toolPayload(repliesById.get(2)), { ok: false, reason: 'io' });
    assert.equal(repliesById.get(1).result.isError, undefined);
    assert.equal(repliesById.get(2).result.isError, undefined);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('update_status reports the installed version and dev mode', async () => {
  const dataDir = freshConfigDir();
  try {
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_status', arguments: {} } },
    ]);
    const payload = toolPayload(replies[0]);
    assert.equal(payload.ok, true);
    assert.equal(payload.currentVersion, JSON.parse(readFileSync(join(PACKAGE_ROOT, '.minimax-plugin', 'plugin.json'), 'utf8')).version);
    // 刚启动的进程读到的版本就是它正在跑的版本；状态条靠这条判断是否需要重启。
    assert.equal(payload.runningVersion, payload.currentVersion);
    assert.equal(typeof payload.devMode, 'boolean');
    assert.equal(payload.autoCheck, true);
    assert.equal(payload.backup, null);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('set_config stores the auto-check switch', async () => {
  const dataDir = freshConfigDir();
  try {
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_config', arguments: { autoCheck: false } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_config', arguments: {} } },
    ]);
    const repliesById = byId(replies);
    assert.equal(toolPayload(repliesById.get(1)).autoCheck, false);
    assert.equal(toolPayload(repliesById.get(2)).autoCheck, false);
    assert.equal(toolPayload(repliesById.get(2)).hasKey, false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
