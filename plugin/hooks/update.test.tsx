import { expect, test } from '@minimax/mcode-plugin-extension/testing';

import {
  EMPTY_UPDATE,
  normalizeVersion,
  updateAfterCheck,
  updateAfterInstall,
  updateAfterRollback,
  updateAfterStatus,
  updateChecking,
  updateInstalling,
  updateRollingBack,
  versionsDiffer,
} from './update';

test('updateAfterStatus separates running and installed versions', () => {
  const same = updateAfterStatus(EMPTY_UPDATE, {
    ok: true,
    currentVersion: '0.2.0',
    autoCheck: true,
    devMode: false,
    latest: { version: '0.2.0', notes: '', publishedAt: '' },
    available: false,
    checkedAt: 1,
    backup: null,
  }, '0.2.0');
  expect(same.status).toBe('current');
  expect(same.current).toBe('0.2.0');
  expect(same.running).toBe('0.2.0');
  expect(same.available).toBe(false);

  const pending = updateAfterStatus(EMPTY_UPDATE, {
    ok: true,
    currentVersion: '0.2.0',
    autoCheck: true,
    devMode: false,
    latest: { version: '0.2.0', notes: '', publishedAt: '' },
    available: false,
    checkedAt: 1,
    backup: { version: '0.1.2' },
  }, '0.1.2');
  expect(pending.status).toBe('installed');
  expect(pending.backupVersion).toBe('0.1.2');
});

test('updateAfterCheck makes a newer release actionable', () => {
  const next = updateAfterCheck(EMPTY_UPDATE, {
    ok: true,
    currentVersion: '0.1.2',
    latestVersion: '0.2.0',
    available: true,
    notes: '- new',
    checkedAt: 5,
  });
  expect(next.status).toBe('available');
  expect(next.latest).toBe('0.2.0');
  expect(next.notes).toBe('- new');
  expect(next.available).toBe(true);
});

test('a failed check keeps the last actionable data', () => {
  const next = updateAfterCheck(
    { ...EMPTY_UPDATE, latest: '0.2.0', status: 'available', available: true },
    { ok: false, reason: 'network' },
  );
  expect(next.status).toBe('failed');
  expect(next.latest).toBe('0.2.0');
  expect(next.reason).toBe('network');
  expect(next.failedAction).toBe('check');
  // 失败的检查只说明「这次没问到」，缓存里的更新包仍然可装。
  expect(next.available).toBe(true);
});

test('install and rollback move the installed version, not the running one', () => {
  const installed = updateAfterInstall({ ...EMPTY_UPDATE, running: '0.1.2', current: '0.1.2' }, {
    ok: true,
    installedVersion: '0.2.0',
    backupVersion: '0.1.2',
  });
  expect(installed.status).toBe('installed');
  expect(installed.current).toBe('0.2.0');
  expect(installed.running).toBe('0.1.2');
  // 装的就是当前新版：不再提供第二次安装。
  expect(installed.available).toBe(false);

  const rolled = updateAfterRollback({ ...installed, latest: '0.2.0' }, {
    ok: true,
    restoredVersion: '0.1.2',
    backupVersion: '0.1.2',
  });
  expect(rolled.status).toBe('available');
  expect(rolled.current).toBe('0.1.2');
  // 回滚到旧版之后，缓存里的 0.2.0 又变成「可安装」。
  expect(rolled.available).toBe(true);
  const rolledToLatest = updateAfterRollback(
    { ...installed, latest: '0.2.0', available: true },
    { ok: true, restoredVersion: '0.2.0', backupVersion: '0.2.0' },
  );
  expect(rolledToLatest.available).toBe(false);
});

test('a missing payload fails with the default reason instead of throwing', () => {
  for (const data of [undefined, null]) {
    const checked = updateAfterCheck(EMPTY_UPDATE, data);
    expect(checked.status).toBe('failed');
    expect(checked.reason).toBe('network');
    expect(checked.failedAction).toBe('check');

    const installed = updateAfterInstall(EMPTY_UPDATE, data);
    expect(installed.status).toBe('failed');
    expect(installed.reason).toBe('io');
    expect(installed.failedAction).toBe('install');

    const rolledBack = updateAfterRollback(EMPTY_UPDATE, data);
    expect(rolledBack.status).toBe('failed');
    expect(rolledBack.reason).toBe('io');
    expect(rolledBack.failedAction).toBe('rollback');
  }
});

// 安装失败和检查失败共用 `failed` 状态，卡片靠 `failedAction` 才知道该说哪句话。
test('a failure keeps the label of the step that failed', () => {
  const ready = { ...EMPTY_UPDATE, status: 'available' as const, latest: '0.2.0' };

  const failedStatus = updateAfterStatus(ready, { ok: false, reason: 'io' }, '0.1.2');
  expect(failedStatus.status).toBe('failed');
  expect(failedStatus.failedAction).toBe('status');

  const failedCheck = updateAfterCheck(ready, { ok: false, reason: 'network' });
  expect(failedCheck.failedAction).toBe('check');

  const failedInstall = updateAfterInstall(ready, { ok: false, reason: 'verify' });
  expect(failedInstall.failedAction).toBe('install');
  expect(failedInstall.reason).toBe('verify');
  // 安装失败不能把版本号一起丢掉：修好之后用户还要能再点一次。
  expect(failedInstall.latest).toBe('0.2.0');

  const failedRollback = updateAfterRollback(
    { ...ready, current: '0.2.0', backupVersion: '0.1.2' },
    { ok: false, reason: 'no-backup' },
  );
  expect(failedRollback.failedAction).toBe('rollback');
  expect(failedRollback.reason).toBe('no-backup');
  expect(failedRollback.backupVersion).toBe('0.1.2');
});

test('a new attempt or a success clears the failed label', () => {
  const failed = { ...EMPTY_UPDATE, status: 'failed' as const, failedAction: 'install' as const, reason: 'verify' };
  expect(updateChecking(failed).failedAction).toBe('');
  expect(updateInstalling(failed).failedAction).toBe('');
  expect(updateRollingBack(failed).failedAction).toBe('');
  expect(updateAfterCheck(failed, { ok: true, latestVersion: '0.2.0' }).failedAction).toBe('');
  expect(updateAfterStatus(failed, { ok: true, currentVersion: '0.1.2' }, '0.1.2').failedAction).toBe('');
});

// 状态条曾经一直显示「待重启」：宿主注入的 ctx.plugin.version 与清单版本不一致，
// 而这段比较是唯一依据。服务进程启动时读到的版本才是真正在跑的代码，它说了算。
test('the server running version wins over a mismatched host string', () => {
  const next = updateAfterStatus(EMPTY_UPDATE, {
    ok: true,
    currentVersion: '0.2.0',
    runningVersion: '0.2.0',
    autoCheck: true,
    devMode: false,
    latest: null,
    available: false,
    checkedAt: 1,
    backup: null,
  }, '3.1.19');
  expect(next.running).toBe('0.2.0');
  expect(next.status).toBe('current');
  expect(versionsDiffer(next.current, next.running)).toBe(false);
});

test('an older server without a running version falls back to the host string', () => {
  const next = updateAfterStatus(EMPTY_UPDATE, {
    ok: true,
    currentVersion: '0.2.0',
    autoCheck: true,
    devMode: false,
    latest: null,
    available: false,
    checkedAt: 1,
    backup: null,
  }, '0.1.2');
  expect(next.running).toBe('0.1.2');
  expect(next.status).toBe('installed');
});

test('version noise never fakes a pending restart', () => {
  expect(normalizeVersion(' v0.2.0 ')).toBe('0.2.0');
  expect(normalizeVersion('V0.2.0')).toBe('0.2.0');
  expect(versionsDiffer('0.2.0', ' v0.2.0 ')).toBe(false);
  // 宿主给的不是版本号时，宁可沉默，也不提示重启。
  expect(versionsDiffer('0.2.0', 'unknown')).toBe(false);
  expect(versionsDiffer('0.2.0', '3.1')).toBe(false);
  expect(versionsDiffer('0.2.0', '')).toBe(false);
  expect(versionsDiffer('0.2.0', '0.2.1')).toBe(true);
});
