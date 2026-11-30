import { expect, test } from '@minimax/mcode-plugin-extension/testing';

import {
  EMPTY_UPDATE,
  updateAfterCheck,
  updateAfterInstall,
  updateAfterRollback,
  updateAfterStatus,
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
});

test('a failed check keeps the last actionable data', () => {
  const next = updateAfterCheck({ ...EMPTY_UPDATE, latest: '0.2.0', status: 'available' }, { ok: false, reason: 'network' });
  expect(next.status).toBe('failed');
  expect(next.latest).toBe('0.2.0');
  expect(next.reason).toBe('network');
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

  const rolled = updateAfterRollback({ ...installed, latest: '0.2.0' }, {
    ok: true,
    restoredVersion: '0.1.2',
    backupVersion: '0.1.2',
  });
  expect(rolled.status).toBe('available');
  expect(rolled.current).toBe('0.1.2');
});

test('a missing payload fails with the default reason instead of throwing', () => {
  for (const data of [undefined, null]) {
    const checked = updateAfterCheck(EMPTY_UPDATE, data);
    expect(checked.status).toBe('failed');
    expect(checked.reason).toBe('network');

    const installed = updateAfterInstall(EMPTY_UPDATE, data);
    expect(installed.status).toBe('failed');
    expect(installed.reason).toBe('io');

    const rolledBack = updateAfterRollback(EMPTY_UPDATE, data);
    expect(rolledBack.status).toBe('failed');
    expect(rolledBack.reason).toBe('io');
  }
});
