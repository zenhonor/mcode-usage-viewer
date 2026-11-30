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
export const VERSION_URL = `https://github.com/${UPDATE_REPO}/releases/latest/download/version.json`;
export const updateUrl = (version) => `https://github.com/${UPDATE_REPO}/releases/download/v${version}/update.json`;

const CHECK_TTL_MS = 24 * 60 * 60 * 1000;
const FAIL_TTL_MS = 15 * 60 * 1000;
const VERSION_MAX_BYTES = 32 * 1024;
const MANIFEST_MAX_BYTES = 12 * 1024 * 1024;
const LOCK_STALE_MS = 10 * 60 * 1000;
const USER_AGENT = 'mcode-usage-viewer';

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
  const normalize = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
  const a = normalize(target);
  const b = normalize(pluginsRoot);
  return a === b || a.startsWith(b + sep);
}

export function readBackup(env = process.env) {
  const meta = readJson(join(backupDir(env), 'meta.json'), null);
  if (!meta || typeof meta !== 'object' || !parseVersion(meta.version)) return null;
  return meta;
}

export function readUpdateStatus({ root, env = process.env, now = Date.now() } = {}) {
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
    autoCheck: config?.update?.autoCheck !== false,
    devMode: !isInstalledPackage(root, env),
    latest,
    available: Boolean(latest && isNewer(latest.version, currentVersion)),
    checkedAt,
    backup: backup ? { version: backup.version } : null,
  };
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
  if (Number.isFinite(state.lastAttemptAt) && now - state.lastAttemptAt < FAIL_TTL_MS && state.lastError) {
    return { ...resultFromCache(currentVersion, cached, state, true), ok: false, reason: state.lastError };
  }

  let response;
  try {
    response = await fetchImpl(VERSION_URL, {
      headers: { 'User-Agent': USER_AGENT },
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    });
  } catch (error) {
    return fail(error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'network');
  }
  if (response.status === 404) return fail('no-release');
  if (!response.ok) return fail('network');

  let info;
  try {
    info = validateVersionInfo(JSON.parse(await readCappedText(response, VERSION_MAX_BYTES)));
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
    notes: cached?.notes ?? '',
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
