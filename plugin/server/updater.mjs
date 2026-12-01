import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';

import { readConfig } from './config.mjs';
import { resolveDataDir } from './stats.mjs';
import {
  compareVersions,
  isNewer,
  parseVersion,
  safeRelativePath,
  validateUpdateManifest,
  validateVersionInfo,
} from './version.mjs';

export const UPDATE_REPO = 'zenhonor/mcode-usage-viewer';
// 走 api.github.com 而不是 github.com 的下载地址：前者在部分网络里可达，后者常常连不上。
// 发布页的 version.json / update.json 通过资产 API 取回，校验逻辑完全不变。
export const RELEASE_URL = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
export const releaseUrl = (version) => `https://api.github.com/repos/${UPDATE_REPO}/releases/tags/v${version}`;
export const assetUrl = (id) => `https://api.github.com/repos/${UPDATE_REPO}/releases/assets/${id}`;

const CHECK_TTL_MS = 24 * 60 * 60 * 1000;
const FAIL_TTL_MS = 15 * 60 * 1000;
const VERSION_MAX_BYTES = 32 * 1024;
const RELEASE_MAX_BYTES = 256 * 1024;
const MANIFEST_MAX_BYTES = 12 * 1024 * 1024;
const CHECK_TIMEOUT_MS = 5000;
const INSTALL_TIMEOUT_MS = 20000;
const USER_AGENT = 'mcode-usage-viewer';
const API_JSON_HEADERS = { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json' };
const API_ASSET_HEADERS = { 'User-Agent': USER_AGENT, Accept: 'application/octet-stream' };
const LOCK_STALE_MS = 10 * 60 * 1000;
const PLUGIN_MANIFEST = '.minimax-plugin/plugin.json';

export function pluginDataDir(env = process.env) {
  return join(resolveDataDir(env), 'v2', 'plugin-data', 'mcode-usage-viewer');
}

export function updateStatePath(env = process.env) {
  return join(pluginDataDir(env), 'update-state.json');
}

export function backupDir(env = process.env) {
  return join(pluginDataDir(env), 'backup');
}

export function lockPath(env = process.env) {
  return join(pluginDataDir(env), 'update.lock');
}

function foldPath(value) {
  const path = typeof value === 'string' ? value : '';
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

export function readJson(path, fallback = null) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeSyncFile(tmp, Buffer.from(JSON.stringify(value, null, 2), 'utf8'));
  replaceFile(tmp, path);
}

export function readCurrentVersion(root) {
  const raw = readJson(join(root, '.minimax-plugin', 'plugin.json'), null);
  return raw && parseVersion(raw.version) ? String(raw.version).trim() : '';
}

export function isInstalledPackage(root, env = process.env) {
  if (existsSync(join(root, '.minimax-plugin', 'install.json'))) return true;
  const target = resolve(root);
  const pluginsRoot = resolve(resolveDataDir(env), 'plugins');
  const a = foldPath(target);
  const b = foldPath(pluginsRoot);
  return a === b || a.startsWith(b + sep);
}

export function readBackup(env = process.env) {
  const meta = readJson(join(backupDir(env), 'meta.json'), null);
  if (!meta || typeof meta !== 'object' || !parseVersion(meta.version)) return null;
  // A manifest without a file list cannot restore anything; treating it as a backup would
  // report `io` instead of the honest `no-backup`.
  if (!Array.isArray(meta.files)) return null;
  return meta;
}

export function readUpdateStatus({ root, env = process.env, now = Date.now(), runningVersion = '' } = {}) {
  const currentVersion = readCurrentVersion(root);
  if (!currentVersion) return { ok: false, reason: 'io' };
  let config;
  try {
    config = readConfig(env);
  } catch {
    return { ok: false, reason: 'io' };
  }
  const state = readJson(updateStatePath(env), {}) || {};
  const latest = state.latest && parseVersion(state.latest.version)
    ? {
        version: String(state.latest.version),
        notes: String(state.latest.notes ?? '').slice(0, 4000),
        publishedAt: String(state.latest.publishedAt ?? ''),
      }
    : null;
  const checkedAt = Number.isFinite(state.lastSuccessAt)
    ? state.lastSuccessAt
    : Number.isFinite(state.lastAttemptAt)
      ? state.lastAttemptAt
      : 0;
  const backup = readBackup(env);
  return {
    ok: true,
    currentVersion,
    // 本进程启动时读到的版本：磁盘被替换后它不会跟着变，是「装了新版但要重启」的唯一可靠依据。
    runningVersion: typeof runningVersion === 'string' ? runningVersion.trim() : '',
    autoCheck: config?.update?.autoCheck !== false,
    devMode: !isInstalledPackage(root, env),
    latest,
    available: Boolean(latest && isNewer(latest.version, currentVersion)),
    checkedAt,
    backup: backup ? { version: backup.version } : null,
  };
}

function timeoutOrNetwork(error) {
  return error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'network';
}

/** One release object from the GitHub API; 404 means no release, 403/429 means rate limited. */
async function fetchRelease(fetchImpl, url, timeoutMs) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: API_JSON_HEADERS,
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return { ok: false, reason: timeoutOrNetwork(error) };
  }
  if (response.status === 404) return { ok: false, reason: 'no-release' };
  if (response.status === 403 || response.status === 429) return { ok: false, reason: 'rate-limited' };
  if (!response.ok) return { ok: false, reason: 'network' };
  try {
    return { ok: true, release: JSON.parse(await readCappedText(response, RELEASE_MAX_BYTES)) };
  } catch {
    return { ok: false, reason: 'parse' };
  }
}

/** A published asset by name, read through the API so github.com itself need not be reachable. */
async function fetchAssetText(fetchImpl, release, name, timeoutMs, maxBytes) {
  const asset = Array.isArray(release?.assets)
    ? release.assets.find((entry) => entry?.name === name && Number.isFinite(entry?.id))
    : null;
  // 资产缺失说明这次发布不完整，等同于没有可用的包。
  if (!asset) return { ok: false, reason: 'no-release' };
  let response;
  try {
    response = await fetchImpl(assetUrl(asset.id), {
      headers: API_ASSET_HEADERS,
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return { ok: false, reason: timeoutOrNetwork(error) };
  }
  if (response.status === 404) return { ok: false, reason: 'no-release' };
  if (!response.ok) return { ok: false, reason: 'network' };
  try {
    return { ok: true, text: await readCappedText(response, maxBytes) };
  } catch {
    return { ok: false, reason: 'parse' };
  }
}

export async function checkForUpdate({
  root,
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = Date.now(),
  force = false,
} = {}) {
  const currentVersion = readCurrentVersion(root);
  if (!currentVersion) return { ok: false, reason: 'io' };

  const state = readJson(updateStatePath(env), {}) || {};
  const cached = state.latest && validateVersionInfo(state.latest).ok ? state.latest : null;
  if (!force && cached && Number.isFinite(state.lastSuccessAt) && now - state.lastSuccessAt < CHECK_TTL_MS) {
    return resultFromCache(currentVersion, cached, state, true);
  }
  // `force` means the user asked: an explicit check must not sit behind the failure backoff,
  // otherwise a single failed check blocks the retry button for 15 minutes.
  if (!force && Number.isFinite(state.lastAttemptAt) && now - state.lastAttemptAt < FAIL_TTL_MS && state.lastError) {
    return { ...resultFromCache(currentVersion, cached, state, true), ok: false, reason: state.lastError };
  }

  const release = await fetchRelease(fetchImpl, RELEASE_URL, CHECK_TIMEOUT_MS);
  if (!release.ok) return fail(release.reason);
  // version.json 是发布契约：资产必须存在，内容还必须通过校验。
  const versionAsset = await fetchAssetText(fetchImpl, release.release, 'version.json', CHECK_TIMEOUT_MS, VERSION_MAX_BYTES);
  if (!versionAsset.ok) return fail(versionAsset.reason);

  let info;
  try {
    info = validateVersionInfo(JSON.parse(versionAsset.text));
  } catch {
    return fail('parse');
  }
  if (!info.ok) return fail('parse');

  const latest = {
    schemaVersion: 1,
    version: info.version,
    notes: info.notes,
    publishedAt: info.publishedAt,
  };
  const next = { ...state, lastAttemptAt: now, lastSuccessAt: now, latest, lastError: '' };
  try {
    writeJsonAtomic(updateStatePath(env), next);
  } catch {
    // A cache write failure must not turn a successful check into a failure.
  }
  return {
    ok: true,
    currentVersion,
    latestVersion: info.version,
    available: isNewer(info.version, currentVersion),
    notes: info.notes,
    publishedAt: info.publishedAt,
    checkedAt: now,
    cached: false,
  };

  function fail(reason) {
    const next = { ...state, lastAttemptAt: now, lastError: reason };
    try {
      writeJsonAtomic(updateStatePath(env), next);
    } catch {
      // Keep the in-memory answer; the next attempt will retry the write.
    }
    return {
      ...resultFromCache(currentVersion, cached, state, Boolean(cached)),
      ok: false,
      reason,
      checkedAt: Number.isFinite(state.lastSuccessAt)
        ? state.lastSuccessAt
        : Number.isFinite(state.lastAttemptAt)
          ? state.lastAttemptAt
          : now,
    };
  }
}

function resultFromCache(currentVersion, cached, state, cachedFlag) {
  return {
    ok: true,
    currentVersion,
    latestVersion: cached?.version ?? '',
    available: Boolean(cached && isNewer(cached.version, currentVersion)),
    notes: (cached?.notes ?? '').slice(0, 4000),
    publishedAt: cached?.publishedAt ?? '',
    checkedAt: Number.isFinite(state.lastSuccessAt)
      ? state.lastSuccessAt
      : Number.isFinite(state.lastAttemptAt)
        ? state.lastAttemptAt
        : 0,
    cached: cachedFlag,
  };
}

export async function readCappedText(response, maxBytes) {
  const reader = response.body?.getReader?.();
  if (!reader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error('response too large');
    return buffer.toString('utf8');
  }
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('response too large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function installUpdate({
  root,
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = Date.now(),
  writeFiles = writePackageFiles,
} = {}) {
  if (!isInstalledPackage(root, env)) return { ok: false, reason: 'dev-mode' };
  const lock = acquireLock(env, now);
  if (!lock.ok) return { ok: false, reason: lock.reason };

  try {
    const status = readUpdateStatus({ root, env, now });
    if (!status.ok) return { ok: false, reason: status.reason || 'io' };
    const currentVersion = status.currentVersion;

    // The cached latest is the release the card is showing: install it directly. Re-checking
    // first would let a transient failure (or the 15-minute failure backoff) block an install
    // the user already confirmed. Only an empty cache costs a forced check.
    let latestVersion = status.available && status.latest ? status.latest.version : '';
    if (!latestVersion) {
      const checked = await checkForUpdate({ root, env, fetchImpl, now, force: true });
      if (!checked.ok) return { ok: false, reason: checked.reason };
      if (!checked.available) return { ok: false, reason: 'already-current' };
      latestVersion = checked.latestVersion;
    }

    const release = await fetchRelease(fetchImpl, releaseUrl(latestVersion), INSTALL_TIMEOUT_MS);
    if (!release.ok) return { ok: false, reason: release.reason };
    const manifestAsset = await fetchAssetText(fetchImpl, release.release, 'update.json', INSTALL_TIMEOUT_MS, MANIFEST_MAX_BYTES);
    if (!manifestAsset.ok) return { ok: false, reason: manifestAsset.reason };

    let raw;
    try {
      raw = JSON.parse(manifestAsset.text);
    } catch {
      return { ok: false, reason: 'verify' };
    }
    const manifest = validateUpdateManifest(raw, latestVersion);
    if (!manifest.ok) return { ok: false, reason: manifest.reason };
    if (compareVersions(manifest.version, currentVersion) <= 0) return { ok: false, reason: 'already-current' };

    const backup = createBackup({ root, env, version: currentVersion, now });
    if (!backup.ok) return { ok: false, reason: 'io' };

    try {
      writeFiles({ root, files: manifest.files });
    } catch {
      const restored = restoreFromBackup({ root, env });
      return { ok: false, reason: 'io', restored };
    }

    if (readCurrentVersion(root) !== manifest.version) {
      const restored = restoreFromBackup({ root, env });
      return { ok: false, reason: 'verify', restored };
    }

    return {
      ok: true,
      currentVersion,
      installedVersion: manifest.version,
      backupVersion: currentVersion,
      restartRequired: true,
    };
  } finally {
    lock.release();
  }
}

export function rollbackUpdate({ root, env = process.env, now = Date.now() } = {}) {
  if (!isInstalledPackage(root, env)) return { ok: false, reason: 'dev-mode' };
  const lock = acquireLock(env, now);
  if (!lock.ok) return { ok: false, reason: lock.reason };
  try {
    const currentVersion = readCurrentVersion(root);
    const meta = readBackup(env);
    if (!meta) return { ok: false, reason: 'no-backup' };
    // Compare by SemVer precedence, not by string: build metadata or spelling differences must
    // not offer a rollback that changes nothing.
    if (compareVersions(meta.version, currentVersion) === 0) return { ok: false, reason: 'no-op' };
    if (!restoreFromBackup({ root, env })) return { ok: false, reason: 'io' };
    return { ok: true, restoredVersion: meta.version, backupVersion: meta.version };
  } finally {
    lock.release();
  }
}

export function orderFilesForWrite(files) {
  return orderPluginLast(files, (file) => file.path);
}

export function writePackageFiles({ root, files }) {
  for (const file of orderFilesForWrite(files)) {
    const target = resolve(root, file.path);
    if (!isInside(root, target)) throw new Error('path escaped package');
    writeFileAtomic(target, file.buffer);
  }
  prunePackage(root, files.map((file) => file.path));
}

export function restoreFromBackup({ root, env = process.env }) {
  const meta = readBackup(env);
  if (!meta || !Array.isArray(meta.files)) return false;
  const base = backupDir(env);
  const ordered = orderPluginLast(meta.files, (relative) => relative);
  try {
    for (const relative of ordered) {
      const safe = safeRelativePath(relative);
      if (!safe) return false;
      const from = join(base, 'files', safe);
      const to = resolve(root, safe);
      if (!isInside(root, to)) return false;
      mkdirSync(dirname(to), { recursive: true });
      const tmp = join(dirname(to), `.${basename(to)}.tmp-${process.pid}`);
      try {
        copyFileSync(from, tmp);
        replaceFile(tmp, to);
      } catch (error) {
        try { unlinkSync(tmp); } catch { /* best effort */ }
        throw error;
      }
    }
    prunePackage(root, meta.files);
    return true;
  } catch {
    return false;
  }
}

function writeSyncFile(path, buffer) {
  const fd = openSync(path, 'w', 0o644);
  try {
    let offset = 0;
    while (offset < buffer.length) {
      offset += writeSync(fd, buffer, offset, buffer.length - offset);
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function replaceFile(tmp, target) {
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      renameSync(tmp, target);
      return;
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code) || attempt === 3) throw error;
      Atomics.wait(sleeper, 0, 0, 50);
    }
  }
}

function createBackup({ root, env, version, now }) {
  const target = backupDir(env);
  const staging = `${target}.new`;
  try {
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    const files = [];
    for (const relative of walkFiles(root)) {
      if (relative === '.minimax-plugin/types' || relative.startsWith('.minimax-plugin/types/')) continue;
      if (relative.includes('.tmp-')) continue;
      const to = join(staging, 'files', relative);
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(join(root, relative), to);
      files.push(relative);
    }
    writeJsonAtomic(join(staging, 'meta.json'), { schemaVersion: 1, version, at: now, files });
    rmSync(target, { recursive: true, force: true });
    renameSync(staging, target);
    return { ok: true };
  } catch {
    rmSync(staging, { recursive: true, force: true });
    return { ok: false };
  }
}

function acquireLock(env, now) {
  const path = lockPath(env);
  try {
    mkdirSync(dirname(path), { recursive: true });
  } catch {
    return { ok: false, reason: 'io', release: () => {} };
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx', 0o600);
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, at: now }));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      return { ok: true, release: () => { try { unlinkSync(path); } catch { /* already gone */ } } };
    } catch (error) {
      if (error?.code !== 'EEXIST') return { ok: false, reason: 'io', release: () => {} };
      const lock = readJson(path, null);
      let age = 0;
      try {
        age = now - statSync(path).mtimeMs;
      } catch {
        age = 0;
      }
      // A readable lock uses its own timestamp; an unreadable one (crashed mid-write)
      // blocks for a minute instead of being unlinked under a live writer's feet.
      const stale = Number.isFinite(lock?.at)
        ? now - lock.at > LOCK_STALE_MS || !isPidAlive(lock.pid)
        : age > 60_000;
      if (stale) {
        try { unlinkSync(path); } catch { /* another process won the race */ }
        continue;
      }
      return { ok: false, reason: 'busy', release: () => {} };
    }
  }
  return { ok: false, reason: 'busy', release: () => {} };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function walkFiles(root, prefix = '') {
  const out = [];
  for (const item of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.isDirectory()) out.push(...walkFiles(root, relative));
    else if (item.isFile()) out.push(relative);
  }
  return out.sort();
}

function isInside(root, target) {
  const base = foldPath(resolve(root));
  const normalizedTarget = foldPath(target);
  return normalizedTarget === base || normalizedTarget.startsWith(base + sep);
}

function orderPluginLast(items, key) {
  return [...items].sort((a, b) => {
    const aVersion = foldPath(key(a)) === PLUGIN_MANIFEST;
    const bVersion = foldPath(key(b)) === PLUGIN_MANIFEST;
    if (aVersion === bVersion) return 0;
    return aVersion ? 1 : -1;
  });
}

function prunePackage(root, keep) {
  const normalizedKeep = new Set([...keep].map(foldPath));
  // Without the version marker nothing identifies the package; refuse to prune rather than
  // risk deleting the marker or the payload it was just written alongside.
  if (!normalizedKeep.has(PLUGIN_MANIFEST)) return;
  for (const relative of walkFiles(root)) {
    if (normalizedKeep.has(foldPath(relative))) continue;
    const folded = foldPath(relative);
    if (folded === '.minimax-plugin/types' || folded.startsWith('.minimax-plugin/types/')) continue;
    if (folded === '.minimax-plugin/install.json') continue;
    if (relative.includes('.tmp-')) {
      try { unlinkSync(join(root, relative)); } catch { /* best effort */ }
      continue;
    }
    unlinkSync(join(root, relative));
  }
}

function writeFileAtomic(target, buffer) {
  mkdirSync(dirname(target), { recursive: true });
  const tmp = join(dirname(target), `.${basename(target)}.tmp-${process.pid}`);
  try {
    writeSyncFile(tmp, buffer);
    replaceFile(tmp, target);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* best effort */ }
    throw error;
  }
}
