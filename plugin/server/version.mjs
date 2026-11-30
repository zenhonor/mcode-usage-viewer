import { createHash } from 'node:crypto';

export const MANIFEST_LIMITS = Object.freeze({
  maxFiles: 200,
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 8 * 1024 * 1024,
  maxPathLength: 240,
});

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = VERSION_RE.exec(value.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
    build: match[5] ? match[5].split('.') : [],
  };
}

export function compareVersions(left, right) {
  const a = typeof left === 'string' ? parseVersion(left) : left;
  const b = typeof right === 'string' ? parseVersion(right) : right;
  if (!a || !b) return null;
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index++) {
    const one = a.prerelease[index];
    const two = b.prerelease[index];
    if (one === undefined) return -1;
    if (two === undefined) return 1;
    const oneNumeric = /^\d+$/.test(one);
    const twoNumeric = /^\d+$/.test(two);
    if (oneNumeric && twoNumeric) {
      if (Number(one) !== Number(two)) return Number(one) < Number(two) ? -1 : 1;
      continue;
    }
    if (oneNumeric !== twoNumeric) return oneNumeric ? -1 : 1;
    if (one !== two) return one < two ? -1 : 1;
  }
  return 0;
}

export function isNewer(latest, current) {
  const parsedLatest = parseVersion(latest);
  const parsedCurrent = parseVersion(current);
  if (!parsedLatest || !parsedCurrent) return false;
  if (parsedLatest.prerelease.length > 0) return false;
  return compareVersions(parsedLatest, parsedCurrent) > 0;
}

export function safeRelativePath(value) {
  if (typeof value !== 'string') return null;
  const path = value.trim();
  if (!path || path.length > MANIFEST_LIMITS.maxPathLength) return null;
  if (path.includes('\0') || path.includes('\\')) return null;
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return null;
  const parts = path.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return null;
  return parts.join('/');
}

export function validateVersionInfo(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'parse' };
  if (value.schemaVersion !== 1) return { ok: false, reason: 'parse' };
  const parsed = parseVersion(value.version);
  if (!parsed || parsed.prerelease.length > 0) return { ok: false, reason: 'parse' };
  if (value.notes !== undefined && typeof value.notes !== 'string') return { ok: false, reason: 'parse' };
  if (value.publishedAt !== undefined && typeof value.publishedAt !== 'string') return { ok: false, reason: 'parse' };
  return {
    ok: true,
    version: value.version.trim(),
    notes: (value.notes ?? '').slice(0, 4000),
    publishedAt: value.publishedAt ?? '',
  };
}

export function validateUpdateManifest(value, expectedVersion) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'verify' };
  if (value.schemaVersion !== 1) return { ok: false, reason: 'verify' };
  if (value.version !== expectedVersion || !parseVersion(value.version)) return { ok: false, reason: 'verify' };
  if (!Array.isArray(value.files) || value.files.length === 0 || value.files.length > MANIFEST_LIMITS.maxFiles) {
    return { ok: false, reason: 'verify' };
  }

  const seen = new Set();
  const files = [];
  let total = 0;

  for (const entry of value.files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { ok: false, reason: 'verify' };
    const relative = safeRelativePath(entry.path);
    if (!relative || seen.has(relative)) return { ok: false, reason: 'verify' };
    if (relative === '.minimax-plugin/types' || relative.startsWith('.minimax-plugin/types/')) {
      return { ok: false, reason: 'verify' };
    }
    if (!Number.isInteger(entry.size) || entry.size < 0 || entry.size > MANIFEST_LIMITS.maxFileBytes) {
      return { ok: false, reason: 'verify' };
    }
    if (typeof entry.content !== 'string' || entry.content.length % 4 !== 0 || !BASE64_RE.test(entry.content)) {
      return { ok: false, reason: 'verify' };
    }
    if (typeof entry.sha256 !== 'string' || !SHA256_RE.test(entry.sha256)) return { ok: false, reason: 'verify' };
    const buffer = Buffer.from(entry.content, 'base64');
    if (buffer.length !== entry.size) return { ok: false, reason: 'verify' };
    if (createHash('sha256').update(buffer).digest('hex') !== entry.sha256) return { ok: false, reason: 'verify' };
    total += entry.size;
    if (total > MANIFEST_LIMITS.maxTotalBytes) return { ok: false, reason: 'verify' };
    seen.add(relative);
    files.push({ path: relative, size: entry.size, sha256: entry.sha256, buffer });
  }

  const pluginEntry = files.find((file) => file.path === '.minimax-plugin/plugin.json');
  if (!pluginEntry) return { ok: false, reason: 'verify' };
  let plugin;
  try {
    plugin = JSON.parse(pluginEntry.buffer.toString('utf8'));
  } catch {
    return { ok: false, reason: 'verify' };
  }
  if (!plugin || typeof plugin !== 'object' || plugin.version !== value.version) {
    return { ok: false, reason: 'verify' };
  }
  return { ok: true, version: value.version, files };
}
