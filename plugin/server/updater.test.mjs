import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  backupDir,
  checkForUpdate,
  installUpdate,
  isInstalledPackage,
  lockPath,
  orderFilesForWrite,
  readUpdateStatus,
  rollbackUpdate,
  updateStatePath,
} from './updater.mjs';

function makeEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'hud-update-env-'));
  return { dir, env: { MINIMAX_DATA_DIR: dir } };
}

function makePackage(version = '0.1.2', marker = true) {
  const root = mkdtempSync(join(tmpdir(), 'hud-update-plugin-'));
  mkdirSync(join(root, '.minimax-plugin'), { recursive: true });
  writeFileSync(join(root, '.minimax-plugin', 'plugin.json'), JSON.stringify({ version }));
  if (marker) writeFileSync(join(root, '.minimax-plugin', 'install.json'), JSON.stringify({ schemaVersion: 1 }));
  writeFileSync(join(root, 'hud.mcp.json'), '{}');
  return root;
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

test('reports disk version, autoCheck and devMode without touching the network', () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  try {
    const status = readUpdateStatus({ root, env, now: 1000 });
    assert.equal(status.ok, true);
    assert.equal(status.currentVersion, '0.1.2');
    assert.equal(status.autoCheck, true);
    assert.equal(status.devMode, false);
    assert.equal(status.available, false);
    assert.equal(status.backup, null);

    rmSync(join(root, '.minimax-plugin', 'install.json'));
    assert.equal(isInstalledPackage(root, env), false);
    assert.equal(readUpdateStatus({ root, env }).devMode, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('checks the latest release and caches success for 24 hours', async () => {
  const root = makePackage();
  const { dir, env } = makeEnv();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse({ schemaVersion: 1, version: '0.2.0', notes: '- new', publishedAt: '2026-11-30' });
  };
  try {
    const first = await checkForUpdate({ root, env, fetchImpl, now: 1_000_000 });
    assert.equal(first.ok, true);
    assert.equal(first.available, true);
    assert.equal(first.latestVersion, '0.2.0');
    assert.equal(first.cached, false);
    assert.equal(calls, 1);
    assert.equal(JSON.parse(readFileSync(updateStatePath(env), 'utf8')).latest.version, '0.2.0');

    const second = await checkForUpdate({ root, env, fetchImpl, now: 1_000_000 + 60_000 });
    assert.equal(second.cached, true);
    assert.equal(calls, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('backs off failures for 15 minutes and keeps the last good latest', async () => {
  const root = makePackage();
  const { dir, env } = makeEnv();
  let calls = 0;
  let fail = false;
  const fetchImpl = async () => {
    calls += 1;
    if (fail) return new Response('', { status: 500 });
    return jsonResponse({ schemaVersion: 1, version: '0.2.0', notes: '', publishedAt: '' });
  };
  try {
    await checkForUpdate({ root, env, fetchImpl, now: 1_000_000 });
    fail = true;
    const failed = await checkForUpdate({ root, env, fetchImpl, now: 1_000_000 + 60_000, force: true });
    assert.equal(failed.ok, false);
    assert.equal(failed.reason, 'network');
    assert.equal(failed.latestVersion, '0.2.0');
    assert.equal(calls, 2);

    const backedOff = await checkForUpdate({ root, env, fetchImpl, now: 1_000_000 + 120_000, force: true });
    assert.equal(backedOff.ok, false);
    assert.equal(backedOff.reason, 'network');
    assert.equal(calls, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

function entry(path, content) {
  const buffer = Buffer.from(content, 'utf8');
  return {
    path,
    size: buffer.length,
    sha256: createHash('sha256').update(buffer).digest('hex'),
    content: buffer.toString('base64'),
  };
}

function releaseBundle(version = '0.2.0') {
  return {
    schemaVersion: 1,
    version,
    files: [
      entry('.minimax-plugin/plugin.json', JSON.stringify({ version })),
      entry('.minimax-plugin/install.json', JSON.stringify({ schemaVersion: 1 })),
      entry('hud.mcp.json', '{}'),
      entry('server/hud-server.mjs', '// new version'),
    ],
  };
}

function releaseFetch({ version = '0.2.0', bundle = releaseBundle(version) } = {}) {
  return async (url) => {
    if (String(url).endsWith('/version.json')) {
      return jsonResponse({ schemaVersion: 1, version, notes: '- new', publishedAt: '2026-11-30' });
    }
    if (String(url).endsWith('/update.json')) return jsonResponse(bundle);
    return new Response('', { status: 404 });
  };
}

function read(path) {
  return readFileSync(path, 'utf8');
}

test('installs the manifest, backs up the old package and keeps the marker', async () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  mkdirSync(join(root, 'server'), { recursive: true });
  writeFileSync(join(root, 'server', 'hud-server.mjs'), '// old version');
  writeFileSync(join(root, 'old-only.mjs'), '// removed');
  try {
    const result = await installUpdate({ root, env, fetchImpl: releaseFetch(), now: 2_000_000 });
    assert.equal(result.ok, true);
    assert.equal(result.installedVersion, '0.2.0');
    assert.equal(result.backupVersion, '0.1.2');
    assert.equal(read(join(root, '.minimax-plugin', 'plugin.json')), JSON.stringify({ version: '0.2.0' }));
    assert.equal(read(join(root, 'server', 'hud-server.mjs')), '// new version');
    assert.equal(existsSync(join(root, 'old-only.mjs')), false);
    assert.equal(existsSync(join(root, '.minimax-plugin', 'install.json')), true);
    assert.equal(JSON.parse(read(join(backupDir(env), 'meta.json'))).version, '0.1.2');

    const rollback = rollbackUpdate({ root, env, now: 2_000_001 });
    assert.equal(rollback.ok, true);
    assert.equal(rollback.restoredVersion, '0.1.2');
    assert.equal(read(join(root, 'server', 'hud-server.mjs')), '// old version');
    assert.equal(read(join(root, 'old-only.mjs')), '// removed');
    assert.equal(rollbackUpdate({ root, env }).reason, 'no-op');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a bad hash changes nothing on disk', async () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  try {
    const bundle = releaseBundle();
    bundle.files[3] = { ...bundle.files[3], sha256: '0'.repeat(64) };
    const result = await installUpdate({ root, env, fetchImpl: releaseFetch({ bundle }), now: 2_000_000 });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'verify');
    assert.equal(read(join(root, '.minimax-plugin', 'plugin.json')), JSON.stringify({ version: '0.1.2' }));
    assert.equal(existsSync(join(root, 'server', 'hud-server.mjs')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a write failure restores the previous files', async () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  mkdirSync(join(root, 'server'), { recursive: true });
  writeFileSync(join(root, 'server', 'hud-server.mjs'), '// old version');
  try {
    const result = await installUpdate({
      root,
      env,
      fetchImpl: releaseFetch(),
      now: 2_000_000,
      writeFiles: () => {
        writeFileSync(join(root, 'server', 'hud-server.mjs'), '// half written');
        throw new Error('boom');
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'io');
    assert.equal(result.restored, true);
    assert.equal(read(join(root, 'server', 'hud-server.mjs')), '// old version');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a live lock returns busy and a stale lock is cleaned', async () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  try {
    mkdirSync(dirname(lockPath(env)), { recursive: true });
    writeFileSync(lockPath(env), JSON.stringify({ pid: process.pid, at: Date.now() }));
    const busy = await installUpdate({ root, env, fetchImpl: releaseFetch(), now: Date.now() });
    assert.equal(busy.reason, 'busy');

    writeFileSync(lockPath(env), JSON.stringify({ pid: 999999, at: 0 }));
    const ok = await installUpdate({ root, env, fetchImpl: releaseFetch(), now: 2_000_000 });
    assert.equal(ok.ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dev previews cannot install or roll back', async () => {
  const root = makePackage('0.1.2', false);
  const { dir, env } = makeEnv();
  try {
    assert.equal((await installUpdate({ root, env, fetchImpl: releaseFetch() })).reason, 'dev-mode');
    assert.equal(rollbackUpdate({ root, env }).reason, 'dev-mode');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('writes the version file last so a crash cannot claim a half-install', () => {
  const ordered = orderFilesForWrite([
    { path: '.minimax-plugin/plugin.json' },
    { path: 'server/hud-server.mjs' },
    { path: 'hooks/register.tsx' },
  ]);
  assert.deepEqual(ordered.map((file) => file.path), [
    'server/hud-server.mjs',
    'hooks/register.tsx',
    '.minimax-plugin/plugin.json',
  ]);
});
