import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { looksLikeMinimaxKey } from './app-config.mjs';
import { resolveDataDir } from './stats.mjs';

// Key 按 provider 分开存：`{ "keys": { "minimax": "…" }, "region": "cn", "update": { "autoCheck": true } }`。
// 目前只有 MiniMax 需要用户自己填 Key（其它 provider 从 app 配置读），所以 keys 里只有 minimax 一项。
const EMPTY = { keys: { minimax: '' }, region: 'cn', update: { autoCheck: true } };

export function configPath(env = process.env) {
  return join(resolveDataDir(env), 'v2', 'plugin-data', 'mcode-usage-viewer', 'config.json');
}

// v1 只写过一个扁平的 `subscriptionKey`，那时表单只服务 MiniMax。那条值现在只在这一条读路径上
// 兼容，而且必须是 MiniMax 的形状才认——用户把别的 provider 的 Key 粘进 v1 表单里过，
// 继续认它就会把别人的 Key 发往 api.minimaxi.com。
function minimaxKeyOf(raw) {
  const keys = raw?.keys;
  const stored = keys && typeof keys === 'object' && typeof keys.minimax === 'string' ? keys.minimax.trim() : '';
  if (stored) return stored;
  const legacy = typeof raw?.subscriptionKey === 'string' ? raw.subscriptionKey.trim() : '';
  return looksLikeMinimaxKey(legacy) ? legacy : '';
}

export function readConfig(env = process.env) {
  const path = configPath(env);
  const fallback = () => ({ ...EMPTY, keys: { ...EMPTY.keys }, update: { ...EMPTY.update } });
  if (!existsSync(path)) return fallback();
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    if (raw === null || typeof raw !== 'object') return fallback();
    return {
      keys: { minimax: minimaxKeyOf(raw) },
      region: raw.region === 'global' ? 'global' : 'cn',
      update: { autoCheck: raw?.update?.autoCheck !== false },
    };
  } catch (error) {
    if (error instanceof SyntaxError) return fallback();
    throw error;
  }
}

export function writeConfig(next, env = process.env) {
  const path = configPath(env);
  mkdirSync(dirname(path), { recursive: true });
  const keys = next?.keys && typeof next.keys === 'object' ? next.keys : {};
  const value = {
    keys: { minimax: typeof keys.minimax === 'string' ? keys.minimax.trim() : '' },
    region: next?.region === 'global' ? 'global' : 'cn',
    update: { autoCheck: next?.update?.autoCheck !== false },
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
