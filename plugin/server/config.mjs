import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { resolveDataDir } from './stats.mjs';

const EMPTY = { subscriptionKey: '', region: 'cn' };

export function configPath(env = process.env) {
  return join(resolveDataDir(env), 'v2', 'plugin-data', 'session-hud', 'config.json');
}

export function readConfig(env = process.env) {
  const path = configPath(env);
  if (!existsSync(path)) return { ...EMPTY };
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    if (raw === null || typeof raw !== 'object') return { ...EMPTY };
    return {
      subscriptionKey: typeof raw.subscriptionKey === 'string' ? raw.subscriptionKey.trim() : '',
      region: raw.region === 'global' ? 'global' : 'cn',
    };
  } catch (error) {
    if (error instanceof SyntaxError) return { ...EMPTY };
    throw error;
  }
}

export function writeConfig(next, env = process.env) {
  const path = configPath(env);
  mkdirSync(dirname(path), { recursive: true });
  const value = {
    subscriptionKey: typeof next.subscriptionKey === 'string' ? next.subscriptionKey.trim() : '',
    region: next.region === 'global' ? 'global' : 'cn',
  };
  writeFileSync(path, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows 上 chmod 近似无效，忽略。
  }
  return value;
}

export function keyHint(key) {
  if (!key) return '';
  if (key.length <= 12) return '…';
  return `${key.slice(0, 6)}…${key.slice(-4)}`;
}
