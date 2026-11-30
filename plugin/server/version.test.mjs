import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import {
  compareVersions,
  isNewer,
  parseVersion,
  safeRelativePath,
  validateUpdateManifest,
  validateVersionInfo,
} from './version.mjs';

function entry(path, content) {
  const buffer = Buffer.from(content, 'utf8');
  return {
    path,
    size: buffer.length,
    sha256: createHash('sha256').update(buffer).digest('hex'),
    content: buffer.toString('base64'),
  };
}

function manifest(files, version = '0.2.0') {
  return { schemaVersion: 1, version, files };
}

const pluginJson = JSON.stringify({ version: '0.2.0' });

test('orders SemVer releases and prereleases', () => {
  assert.equal(compareVersions('0.1.2', '0.2.0'), -1);
  assert.equal(compareVersions('0.2.0', '0.2.0'), 0);
  assert.equal(compareVersions('0.2.0', '0.2.0-beta.1'), 1);
  assert.equal(compareVersions('0.2.0-beta.2', '0.2.0-beta.10'), -1);
  assert.equal(compareVersions('0.2.0+build.2', '0.2.0+build.1'), 0);
  assert.equal(compareVersions('nope', '0.2.0'), null);
  assert.equal(parseVersion('1.2.3-rc.1+sha.5').prerelease.join('.'), 'rc.1');
});

test('only a newer non-prerelease counts as an update', () => {
  assert.equal(isNewer('0.2.0', '0.1.2'), true);
  assert.equal(isNewer('0.1.2', '0.1.2'), false);
  assert.equal(isNewer('0.1.1', '0.1.2'), false);
  assert.equal(isNewer('0.2.0-beta.1', '0.1.2'), false);
  assert.equal(isNewer('not-a-version', '0.1.2'), false);
});

test('rejects paths that can escape the package', () => {
  for (const bad of ['../x', '/abs', 'C:/x', 'C:\\x', 'a\\b', 'a//b', './a', 'a/./b', 'a/../b', 'a\0b', '']) {
    assert.equal(safeRelativePath(bad), null, bad);
  }
  assert.equal(safeRelativePath('.minimax-plugin/plugin.json'), '.minimax-plugin/plugin.json');
  assert.equal(safeRelativePath('server/version.mjs'), 'server/version.mjs');
});

test('validates version.json and clamps notes', () => {
  assert.deepEqual(validateVersionInfo({ schemaVersion: 1, version: '0.2.0', notes: 'hi', publishedAt: 'x' }), {
    ok: true,
    version: '0.2.0',
    notes: 'hi',
    publishedAt: 'x',
  });
  assert.equal(validateVersionInfo({ schemaVersion: 1, version: '0.2.0-beta.1' }).ok, false);
  assert.equal(validateVersionInfo({ schemaVersion: 2, version: '0.2.0' }).ok, false);
  assert.equal(validateVersionInfo({ schemaVersion: 1, version: 'nope' }).ok, false);
  assert.equal(validateVersionInfo({ schemaVersion: 1, version: '0.2.0', notes: 'x'.repeat(5000) }).notes.length, 4000);
});

test('accepts a complete, hash-correct manifest', () => {
  const result = validateUpdateManifest(
    manifest([
      entry('.minimax-plugin/plugin.json', pluginJson),
      entry('server/hud-server.mjs', '// new'),
    ]),
    '0.2.0',
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.files.map((file) => file.path), ['.minimax-plugin/plugin.json', 'server/hud-server.mjs']);
  assert.equal(result.files[0].buffer.toString('utf8'), pluginJson);
});

test('rejects manifests with a bad hash, path, version, or plugin.json', () => {
  const good = entry('server/hud-server.mjs', '// new');
  const cases = [
    manifest([entry('.minimax-plugin/plugin.json', pluginJson), { ...good, sha256: '0'.repeat(64) }]),
    manifest([entry('.minimax-plugin/plugin.json', pluginJson), entry('../escape', 'x')]),
    manifest([entry('.minimax-plugin/plugin.json', JSON.stringify({ version: '0.1.9' }))]),
    manifest([entry('server/hud-server.mjs', 'x')]),
    manifest([entry('.minimax-plugin/plugin.json', pluginJson), entry('.minimax-plugin/plugin.json', pluginJson)]),
    { schemaVersion: 1, version: '0.2.0', files: 'nope' },
  ];
  for (const value of cases) {
    assert.equal(validateUpdateManifest(value, '0.2.0').ok, false);
  }
  assert.equal(validateUpdateManifest(manifest([entry('.minimax-plugin/plugin.json', pluginJson)]), '0.2.1').ok, false);
});
