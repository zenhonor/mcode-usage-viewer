import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { validateUpdateManifest, validateVersionInfo } from '../plugin/server/version.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(SCRIPT_DIR, '..');

export function extractChangelogSection(markdown, version) {
  const lines = String(markdown).split(/\r?\n/);
  let start = -1;
  for (let index = 0; index < lines.length; index++) {
    const match = /^##\s+\[?([0-9]+\.[0-9]+\.[0-9]+)\]?/.exec(lines[index]);
    if (match && match[1] === version) {
      start = index;
      break;
    }
  }
  if (start < 0) return '';
  const body = [];
  for (let index = start + 1; index < lines.length; index++) {
    if (/^##\s+/.test(lines[index])) break;
    body.push(lines[index]);
  }
  return body.join('\n').trim();
}

export function collectFiles(pluginRoot) {
  const out = [];
  const walk = (dir, prefix) => {
    for (const item of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const path = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        if (path === '.minimax-plugin/types') continue;
        walk(join(dir, item.name), path);
      } else if (item.isFile()) {
        if (path === '.minimax-plugin/install.json') continue;
        if (path.includes('.tmp-')) continue;
        if (item.name === '.DS_Store') continue;
        out.push(path);
      }
    }
  };
  walk(pluginRoot, '');
  return out;
}

export function buildAssets({ pluginRoot, version, notes, publishedAt }) {
  const trimmedNotes = String(notes).slice(0, 4000);
  const files = collectFiles(pluginRoot).map((path) => {
    const buffer = readFileSync(join(pluginRoot, path));
    return {
      path,
      size: buffer.length,
      sha256: createHash('sha256').update(buffer).digest('hex'),
      content: buffer.toString('base64'),
    };
  });
  return {
    versionInfo: { schemaVersion: 1, version, publishedAt, notes: trimmedNotes },
    updateManifest: { schemaVersion: 1, version, files },
  };
}

export function main() {
  const pluginRoot = join(REPO_ROOT, 'plugin');
  const pkg = JSON.parse(readFileSync(join(pluginRoot, '.minimax-plugin', 'plugin.json'), 'utf8'));
  const version = String(pkg.version ?? '');
  const tag = process.env.GITHUB_REF_NAME ?? '';
  if (tag && tag !== `v${version}`) {
    console.error(`tag ${tag} does not match plugin.json version ${version}`);
    process.exit(1);
  }
  const notes = extractChangelogSection(readFileSync(join(REPO_ROOT, 'CHANGELOG.md'), 'utf8'), version);
  if (!notes) {
    console.error(`CHANGELOG.md has no section for ${version}`);
    process.exit(1);
  }
  const { versionInfo, updateManifest } = buildAssets({
    pluginRoot,
    version,
    notes,
    publishedAt: new Date().toISOString(),
  });
  if (!updateManifest.files.some((file) => file.path === '.minimax-plugin/plugin.json')) {
    console.error('manifest is missing .minimax-plugin/plugin.json');
    process.exit(1);
  }
  const infoCheck = validateVersionInfo(versionInfo);
  const manifestCheck = validateUpdateManifest(updateManifest, version);
  if (!infoCheck.ok || !manifestCheck.ok) {
    console.error(`release assets failed validation: ${infoCheck.ok ? '' : infoCheck.reason} ${manifestCheck.ok ? '' : manifestCheck.reason}`.trim());
    process.exit(1);
  }
  const dist = join(REPO_ROOT, 'dist');
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, 'version.json'), JSON.stringify(versionInfo, null, 2));
  writeFileSync(join(dist, 'update.json'), JSON.stringify(updateManifest));
  writeFileSync(join(dist, 'release-notes.md'), `${versionInfo.notes}\n`);
  console.log(`built v${version}: ${updateManifest.files.length} files, ${updateManifest.files.reduce((sum, file) => sum + file.size, 0)} bytes`);
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) main();
