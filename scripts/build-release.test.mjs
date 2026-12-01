import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildAssets, collectFiles, extractChangelogSection } from './build-release.mjs';
import { validateUpdateManifest } from '../plugin/server/version.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

test('extracts exactly one changelog section', () => {
  const md = '# Changelog\n\n## [0.2.0] - 2026-11-30\n- new\n\n## [0.1.2] - 2026-11-29\n- old\n';
  assert.equal(extractChangelogSection(md, '0.2.0'), '- new');
  assert.equal(extractChangelogSection(md, '0.1.2'), '- old');
  assert.equal(extractChangelogSection(md, '9.9.9'), '');
});

test('collects plugin files but skips dev caches and the install marker', () => {
  const root = mkdtempSync(join(tmpdir(), 'hud-build-'));
  try {
    mkdirSync(join(root, '.minimax-plugin', 'types'), { recursive: true });
    mkdirSync(join(root, 'server'), { recursive: true });
    writeFileSync(join(root, '.minimax-plugin', 'plugin.json'), '{"version":"0.2.0"}');
    writeFileSync(join(root, '.minimax-plugin', 'install.json'), '{}');
    writeFileSync(join(root, '.minimax-plugin', 'types', 'index.d.ts'), 'x');
    writeFileSync(join(root, 'server', 'hud-server.mjs'), '// x');
    writeFileSync(join(root, 'tmp-123.tmp-1'), 'x');
    assert.deepEqual(collectFiles(root), ['.minimax-plugin/plugin.json', 'server/hud-server.mjs']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('builds a manifest whose hashes verify', () => {
  const root = mkdtempSync(join(tmpdir(), 'hud-build-'));
  try {
    mkdirSync(join(root, '.minimax-plugin'), { recursive: true });
    writeFileSync(join(root, '.minimax-plugin', 'plugin.json'), JSON.stringify({ version: '0.2.0' }));
    writeFileSync(join(root, 'hud.mcp.json'), '{}');
    const { versionInfo, updateManifest } = buildAssets({
      pluginRoot: root,
      version: '0.2.0',
      notes: '- new',
      publishedAt: '2026-11-30T00:00:00.000Z',
    });
    assert.equal(versionInfo.version, '0.2.0');
    assert.equal(versionInfo.notes, '- new');
    assert.equal(updateManifest.schemaVersion, 1);
    assert.equal(updateManifest.files.length, 2);
    for (const file of updateManifest.files) {
      assert.equal(file.sha256.length, 64);
      assert.ok(file.content.length > 0);
      const buffer = Buffer.from(file.content, 'base64');
      assert.equal(buffer.length, file.size);
      assert.equal(createHash('sha256').update(buffer).digest('hex'), file.sha256);
    }
    assert.equal(validateUpdateManifest(updateManifest, '0.2.0').ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('trims notes once so the card and the release body cannot diverge', () => {
  const root = mkdtempSync(join(tmpdir(), 'hud-build-'));
  try {
    mkdirSync(join(root, '.minimax-plugin'), { recursive: true });
    writeFileSync(join(root, '.minimax-plugin', 'plugin.json'), JSON.stringify({ version: '0.2.0' }));
    const notes = 'x'.repeat(5000);
    const { versionInfo } = buildAssets({
      pluginRoot: root,
      version: '0.2.0',
      notes,
      publishedAt: '2026-11-30T00:00:00.000Z',
    });
    assert.equal(versionInfo.notes, notes.slice(0, 4000));
    assert.equal(versionInfo.notes.length, 4000);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects an over-limit asset before writing dist', () => {
  const root = mkdtempSync(join(tmpdir(), 'hud-build-'));
  try {
    mkdirSync(join(root, 'scripts'), { recursive: true });
    mkdirSync(join(root, 'plugin', 'server'), { recursive: true });
    mkdirSync(join(root, 'plugin', '.minimax-plugin'), { recursive: true });
    copyFileSync(join(SCRIPT_DIR, 'build-release.mjs'), join(root, 'scripts', 'build-release.mjs'));
    copyFileSync(join(SCRIPT_DIR, '..', 'plugin', 'server', 'version.mjs'), join(root, 'plugin', 'server', 'version.mjs'));
    writeFileSync(join(root, 'plugin', '.minimax-plugin', 'plugin.json'), JSON.stringify({ version: '0.2.0' }));
    writeFileSync(join(root, 'plugin', 'big.bin'), Buffer.alloc(2 * 1024 * 1024 + 1));
    writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\n## [0.2.0] - 2026-11-30\n- new\n');
    const run = spawnSync(process.execPath, [join(root, 'scripts', 'build-release.mjs')], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_REF_NAME: 'v0.2.0' },
    });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /release assets failed validation:\s+verify/);
    assert.equal(existsSync(join(root, 'dist')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
