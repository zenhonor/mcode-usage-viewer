import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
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
  restoreFromBackup,
  rollbackUpdate,
  updateStatePath,
  writePackageFiles,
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
    assert.equal(status.runningVersion, '');

    // 进程启动时读到的版本由调用方传入，去空白后原样带回：磁盘版本变了它不会变。
    assert.equal(readUpdateStatus({ root, env, runningVersion: ' 0.1.2 ' }).runningVersion, '0.1.2');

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
  const base = releaseFetch();
  const fetchImpl = async (url) => {
    if (String(url) === API_LATEST) calls += 1;
    return base(url);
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

test('backs off automatic failures for 15 minutes but a forced check retries at once', async () => {
  const root = makePackage();
  const { dir, env } = makeEnv();
  const DAY = 24 * 60 * 60 * 1000;
  let calls = 0;
  let fail = false;
  const base = releaseFetch({ version: '0.2.0' });
  const fetchImpl = async (url) => {
    if (String(url) === API_LATEST) calls += 1;
    if (fail) return new Response('', { status: 500 });
    return base(url);
  };
  try {
    await checkForUpdate({ root, env, fetchImpl, now: 1_000_000 });
    fail = true;
    // 成功缓存已经过期，这次失败才会落到失败退避上。
    const failed = await checkForUpdate({ root, env, fetchImpl, now: 1_000_000 + DAY + 60_000, force: true });
    assert.equal(failed.ok, false);
    assert.equal(failed.reason, 'network');
    assert.equal(failed.latestVersion, '0.2.0');
    assert.equal(calls, 2);

    // 自动检查仍吃退避：15 分钟内不再发请求。
    const backedOff = await checkForUpdate({ root, env, fetchImpl, now: 1_000_000 + DAY + 120_000 });
    assert.equal(backedOff.ok, false);
    assert.equal(backedOff.reason, 'network');
    assert.equal(backedOff.latestVersion, '0.2.0');
    assert.equal(calls, 2);

    // 用户点「检查更新」是 force：退避不能让按钮变成 15 分钟的摆设。
    const retried = await checkForUpdate({ root, env, fetchImpl, now: 1_000_000 + DAY + 180_000, force: true });
    assert.equal(retried.ok, false);
    assert.equal(retried.reason, 'network');
    assert.equal(calls, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('installs the cached latest without another version check', async () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  const now = 2_000_000;
  // 上一次检查成功缓存了 0.2.0，随后一次自动检查失败：15 分钟退避窗口还没过。
  mkdirSync(dirname(updateStatePath(env)), { recursive: true });
  writeFileSync(updateStatePath(env), JSON.stringify({
    lastSuccessAt: now - 120_000,
    lastAttemptAt: now - 60_000,
    latest: { schemaVersion: 1, version: '0.2.0', notes: '- new', publishedAt: '2026-11-30' },
    lastError: 'network',
  }));
  const base = releaseFetch({ version: '0.2.0' });
  const fetchImpl = async (url) => {
    // 安装不该再查一遍最新版本：缓存已经给出了用户确认的那一版。
    if (String(url) === API_LATEST) throw new Error('must not re-check before installing');
    return base(url);
  };
  try {
    const result = await installUpdate({ root, env, fetchImpl, now });
    assert.equal(result.ok, true);
    assert.equal(result.installedVersion, '0.2.0');
    assert.equal(result.backupVersion, '0.1.2');
    assert.equal(read(join(root, '.minimax-plugin', 'plugin.json')), JSON.stringify({ version: '0.2.0' }));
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

const API_LATEST = 'https://api.github.com/repos/zenhonor/mcode-usage-viewer/releases/latest';
const API_TAG = (version) => `https://api.github.com/repos/zenhonor/mcode-usage-viewer/releases/tags/v${version}`;
const API_ASSET = (id) => `https://api.github.com/repos/zenhonor/mcode-usage-viewer/releases/assets/${id}`;
const VERSION_ASSET_ID = 11;
const MANIFEST_ASSET_ID = 12;

function releaseObject(version, names = ['version.json', 'update.json']) {
  const ids = { 'version.json': VERSION_ASSET_ID, 'update.json': MANIFEST_ASSET_ID };
  return { tag_name: `v${version}`, assets: names.map((name) => ({ id: ids[name], name })) };
}

// 更新器只碰 api.github.com：先取 release 对象，再按资产 id 取 version.json / update.json。
function releaseFetch({ version = '0.2.0', bundle = releaseBundle(version), assets = ['version.json', 'update.json'] } = {}) {
  return async (url) => {
    const target = String(url);
    if (target === API_LATEST || target === API_TAG(version)) {
      return jsonResponse(releaseObject(version, assets));
    }
    if (target === API_ASSET(VERSION_ASSET_ID)) {
      return jsonResponse({ schemaVersion: 1, version, notes: '- new', publishedAt: '2026-11-30' });
    }
    if (target === API_ASSET(MANIFEST_ASSET_ID)) return jsonResponse(bundle);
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

test('a write failure whose restore also fails reports restored:false', async () => {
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
        // 备份清单没了就无法恢复：界面必须提示重跑安装脚本，不能谎报「已恢复」。
        rmSync(join(backupDir(env), 'meta.json'));
        throw new Error('boom');
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'io');
    assert.equal(result.restored, false);
    assert.equal(read(join(root, 'server', 'hud-server.mjs')), '// half written');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an up-to-date release reports already-current without downloading a manifest', async () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  const urls = [];
  const base = releaseFetch({ version: '0.1.2' });
  const fetchImpl = async (url) => {
    urls.push(String(url));
    return base(url);
  };
  try {
    const result = await installUpdate({ root, env, fetchImpl, now: 2_000_000 });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'already-current');
    assert.equal(urls.includes(API_ASSET(MANIFEST_ASSET_ID)), false);
    assert.equal(read(join(root, '.minimax-plugin', 'plugin.json')), JSON.stringify({ version: '0.1.2' }));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a newer version without a published manifest reports no-release', async () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  try {
    const result = await installUpdate({
      root,
      env,
      now: 2_000_000,
      // 发布里有版本信息，却没有 update.json 资产：当作没有可安装的包。
      fetchImpl: releaseFetch({ version: '0.2.0', assets: ['version.json'] }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'no-release');
    assert.equal(result.restored, undefined);
    assert.equal(read(join(root, '.minimax-plugin', 'plugin.json')), JSON.stringify({ version: '0.1.2' }));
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

test('keeps the install marker when the release manifest omits it', async () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  try {
    const bundle = releaseBundle();
    bundle.files = bundle.files.filter((file) => file.path !== '.minimax-plugin/install.json');
    const installed = await installUpdate({ root, env, fetchImpl: releaseFetch({ bundle }), now: 2_000_000 });
    assert.equal(installed.ok, true);
    assert.equal(read(join(root, '.minimax-plugin', 'install.json')), JSON.stringify({ schemaVersion: 1 }));

    const rollback = rollbackUpdate({ root, env, now: 2_000_001 });
    assert.equal(rollback.ok, true);
    assert.equal(read(join(root, '.minimax-plugin', 'install.json')), JSON.stringify({ schemaVersion: 1 }));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('preserves plugin-local types through install and rollback', async () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  mkdirSync(join(root, '.minimax-plugin', 'types'), { recursive: true });
  writeFileSync(join(root, '.minimax-plugin', 'types', 'keep.d.ts'), 'export {};');
  try {
    const installed = await installUpdate({ root, env, fetchImpl: releaseFetch(), now: 2_000_000 });
    assert.equal(installed.ok, true);
    assert.equal(existsSync(join(root, '.minimax-plugin', 'types', 'keep.d.ts')), true);

    const rollback = rollbackUpdate({ root, env, now: 2_000_001 });
    assert.equal(rollback.ok, true);
    assert.equal(existsSync(join(root, '.minimax-plugin', 'types', 'keep.d.ts')), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a fresh unreadable lock blocks while an old one is reclaimed', async () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  try {
    mkdirSync(dirname(lockPath(env)), { recursive: true });
    writeFileSync(lockPath(env), '');
    const busy = await installUpdate({ root, env, fetchImpl: releaseFetch(), now: Date.now() });
    assert.equal(busy.ok, false);
    assert.equal(busy.reason, 'busy');
    assert.equal(existsSync(lockPath(env)), true);

    const old = new Date(Date.now() - 120_000);
    utimesSync(lockPath(env), old, old);
    const ok = await installUpdate({ root, env, fetchImpl: releaseFetch(), now: Date.now() });
    assert.equal(ok.ok, true);
    assert.equal(existsSync(lockPath(env)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses to prune when the marker is not part of the keep set', () => {
  const root = makePackage('0.1.2');
  const { dir } = makeEnv();
  try {
    writeFileSync(join(root, 'stale.mjs'), '// stale');
    writePackageFiles({ root, files: [] });
    assert.equal(existsSync(join(root, '.minimax-plugin', 'plugin.json')), true);
    assert.equal(existsSync(join(root, 'stale.mjs')), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a hostile backup entry refuses to restore outside the package', () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  try {
    mkdirSync(backupDir(env), { recursive: true });
    writeFileSync(join(backupDir(env), 'meta.json'), JSON.stringify({
      schemaVersion: 1,
      version: '0.1.0',
      at: 0,
      files: ['../escape', '.minimax-plugin/plugin.json'],
    }));
    assert.equal(restoreFromBackup({ root, env }), false);
    assert.equal(existsSync(join(dirname(root), 'escape')), false);
    assert.equal(read(join(root, '.minimax-plugin', 'plugin.json')), JSON.stringify({ version: '0.1.2' }));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a backup manifest without a file list counts as no backup', () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  try {
    mkdirSync(backupDir(env), { recursive: true });
    writeFileSync(join(backupDir(env), 'meta.json'), JSON.stringify({ schemaVersion: 1, version: '0.1.0', at: 0 }));
    assert.equal(rollbackUpdate({ root, env, now: 2_000_000 }).reason, 'no-backup');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a backup of the same release is a no-op even when the version string differs', () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  try {
    mkdirSync(backupDir(env), { recursive: true });
    writeFileSync(join(backupDir(env), 'meta.json'), JSON.stringify({
      schemaVersion: 1,
      version: '0.1.2+build.7',
      at: 0,
      files: ['.minimax-plugin/plugin.json'],
    }));
    assert.equal(rollbackUpdate({ root, env, now: 2_000_000 }).reason, 'no-op');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed restore leaves no temp file behind', () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  try {
    rmSync(join(root, 'hud.mcp.json'));
    mkdirSync(join(root, 'hud.mcp.json'));
    mkdirSync(join(backupDir(env), 'files', '.minimax-plugin'), { recursive: true });
    writeFileSync(join(backupDir(env), 'files', '.minimax-plugin', 'plugin.json'), '{}');
    writeFileSync(join(backupDir(env), 'files', 'hud.mcp.json'), 'restored');
    writeFileSync(join(backupDir(env), 'meta.json'), JSON.stringify({
      schemaVersion: 1,
      version: '0.1.0',
      at: 0,
      files: ['hud.mcp.json', '.minimax-plugin/plugin.json'],
    }));
    assert.equal(restoreFromBackup({ root, env }), false);
    assert.deepEqual(readdirSync(root).filter((name) => name.includes('.tmp-')), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a silently wrong install is rolled back instead of reported as success', async () => {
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
      writeFiles: ({ root: packageRoot, files }) => {
        for (const file of files) {
          if (file.path === '.minimax-plugin/plugin.json') continue;
          const target = join(packageRoot, file.path);
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, file.buffer);
        }
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'verify');
    assert.equal(result.restored, true);
    assert.equal(read(join(root, '.minimax-plugin', 'plugin.json')), JSON.stringify({ version: '0.1.2' }));
    assert.equal(read(join(root, 'server', 'hud-server.mjs')), '// old version');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an unwritable data dir returns io instead of throwing', async () => {
  const root = makePackage('0.1.2');
  const dir = mkdtempSync(join(tmpdir(), 'hud-update-env-'));
  const blocker = join(dir, 'not-a-dir');
  writeFileSync(blocker, '');
  try {
    const result = await installUpdate({
      root,
      env: { MINIMAX_DATA_DIR: blocker },
      fetchImpl: releaseFetch(),
      now: 2_000_000,
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'io');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('caps cached notes read from the state file', async () => {
  const root = makePackage();
  const { dir, env } = makeEnv();
  const now = 1_000_000;
  try {
    mkdirSync(dirname(updateStatePath(env)), { recursive: true });
    writeFileSync(updateStatePath(env), JSON.stringify({
      lastSuccessAt: now,
      lastAttemptAt: now,
      latest: { schemaVersion: 1, version: '0.2.0', notes: 'x'.repeat(5000), publishedAt: '' },
    }));
    const result = await checkForUpdate({
      root,
      env,
      fetchImpl: async () => { throw new Error('no network'); },
      now: now + 1000,
    });
    assert.equal(result.cached, true);
    assert.equal(result.notes.length, 4000);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a casing-variant manifest path still resolves to the same file', { skip: process.platform !== 'win32' }, async () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  mkdirSync(join(root, 'server'), { recursive: true });
  writeFileSync(join(root, 'server', 'hud-server.mjs'), '// old version');
  try {
    const bundle = releaseBundle();
    bundle.files[3] = { ...bundle.files[3], path: 'Server/Hud-Server.mjs' };
    const result = await installUpdate({ root, env, fetchImpl: releaseFetch({ bundle }), now: 2_000_000 });
    assert.equal(result.ok, true);
    assert.equal(read(join(root, 'server', 'hud-server.mjs')), '// new version');
    assert.equal(read(join(root, '.minimax-plugin', 'plugin.json')), JSON.stringify({ version: '0.2.0' }));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reads the release through the API instead of the github.com download paths', async () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  const urls = [];
  const base = releaseFetch({ version: '0.2.0' });
  try {
    const result = await checkForUpdate({
      root,
      env,
      now: 1_000_000,
      fetchImpl: async (url) => {
        urls.push(String(url));
        return base(url);
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.latestVersion, '0.2.0');
    // 先取 release 对象，再按资产 id 取 version.json：两步都停在 api.github.com。
    assert.deepEqual(urls, [API_LATEST, API_ASSET(VERSION_ASSET_ID)]);
    assert.equal(urls.some((url) => url.includes('github.com/zenhonor')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a rate-limited API reports its own reason instead of a network failure', async () => {
  const root = makePackage('0.1.2');
  const { dir, env } = makeEnv();
  try {
    const result = await checkForUpdate({
      root,
      env,
      now: 1_000_000,
      fetchImpl: async () => new Response('', { status: 403 }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'rate-limited');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
