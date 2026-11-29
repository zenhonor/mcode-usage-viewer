import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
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

test('answers initialize, lists tools and returns session stats', async () => {
  const dataDir = makeDataDir();
  try {
    const replies = await handshake({ MINIMAX_DATA_DIR: dataDir }, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'session_stats', arguments: { sessionId: 'mvs_test' } } },
    ]);

    assert.equal(replies[0].result.serverInfo.name, 'hud');
    const names = replies[1].result.tools.map((tool) => tool.name);
    assert.ok(names.includes('session_stats'));

    const payload = JSON.parse(replies[2].result.content[0].text);
    assert.equal(payload.ok, true);
    assert.equal(payload.turns, 1);
    assert.equal(payload.input, 100);
    assert.equal(payload.cacheRead, 900);
    assert.equal(payload.hitRate, 90);
    assert.equal(payload.tps, 10);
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
