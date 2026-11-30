import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  checkForUpdate,
  isInstalledPackage,
  readUpdateStatus,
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
