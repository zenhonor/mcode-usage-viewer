import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { looksLikeMinimaxKey } from './app-config.mjs';
import { keyHint, readConfig, writeConfig } from './config.mjs';
import { fetchProviderQuota } from './providers.mjs';
import { readSessionStats } from './stats.mjs';
import {
  checkForUpdate,
  installUpdate,
  readCurrentVersion,
  readUpdateStatus,
  rollbackUpdate,
} from './updater.mjs';

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
// 进程启动时读到的清单版本就是「正在运行」的版本。磁盘上的 plugin.json 之后被替换时，
// 两者才会不同——那是唯一需要提示重启的时刻。宿主的 ctx.plugin.version 在部分宿主版本里
// 与清单版本并不一致，拿它做比较会一直误报「待重启」，所以这里由服务自己说了算。
const STARTED_VERSION = readCurrentVersion(PACKAGE_ROOT) || '';

const TOOLS = [
  {
    name: 'session_stats',
    description: 'Token totals, cache hit rate and throughput for one MiniMax Code session.',
    inputSchema: {
      type: 'object',
      properties: { sessionId: { type: 'string' } },
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'provider_quota',
    description:
      'Remaining plan quota (kind=plan, windows of percentages) or account balance (kind=balance, amount plus currency) for the provider that serves the given source-qualified model.',
    inputSchema: {
      type: 'object',
      properties: { model: { type: 'string' } },
      required: ['model'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_config',
    description: 'Whether a subscription key is configured, plus a masked hint.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_config',
    description:
      'Store the MiniMax subscription key (sk-…) used for quota lookups. Omit subscriptionKey or region to keep the stored value; an empty subscriptionKey clears the key; any other provider\'s key is rejected with reason not-minimax.',
    inputSchema: {
      type: 'object',
      properties: {
        subscriptionKey: { type: 'string' },
        region: { type: 'string', enum: ['cn', 'global'] },
        autoCheck: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'update_status',
    description: 'Installed version, auto-check preference, cached latest release, backup and dev-mode flag. Does not use the network.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'check_update',
    description: 'Check GitHub Releases for the latest version. Cached for 24 hours; failures back off for 15 minutes.',
    inputSchema: {
      type: 'object',
      properties: { force: { type: 'boolean' } },
      additionalProperties: false,
    },
  },
  {
    name: 'install_update',
    description: 'Download, verify, back up and install the cached latest release. Requires an installed package, not a development preview.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'rollback_update',
    description: 'Restore the previous installed version from the single backup.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

const text = (payload) => ({ content: [{ type: 'text', text: JSON.stringify(payload) }] });

async function callTool(name, args) {
  if (name === 'session_stats') {
    const sessionId = typeof args?.sessionId === 'string' ? args.sessionId : '';
    try {
      const stats = await readSessionStats({ sessionId });
      return text({ ok: true, sessionId, ...stats });
    } catch (error) {
      return text({ ok: false, reason: error?.code ?? 'parse' });
    }
  }
  if (name === 'provider_quota') {
    // A config read failure is an `io` answer, not a JSON-RPC error: the hook can only
    // branch on `{ok:false, reason}` and would otherwise label it `network`.
    try {
      const config = readConfig();
      const result = await fetchProviderQuota({
        model: String(args?.model ?? ''),
        storedKey: config.keys.minimax,
        region: config.region,
      });
      return text(result);
    } catch {
      return text({ ok: false, reason: 'io' });
    }
  }
  if (name === 'get_config') {
    try {
      const config = readConfig();
      const key = config.keys.minimax;
      return text({
        ok: true,
        hasKey: Boolean(key),
        keyHint: keyHint(key),
        region: config.region,
        autoCheck: config.update.autoCheck,
      });
    } catch {
      return text({ ok: false, reason: 'io' });
    }
  }
  if (name === 'set_config') {
    try {
      const current = readConfig();
      const requested = typeof args?.subscriptionKey === 'string' ? args.subscriptionKey.trim() : null;
      // 只接受 MiniMax 形状的 Key：别的 provider 的 Key 存在这里，迟早会被发往 MiniMax 的端点。
      if (requested && !looksLikeMinimaxKey(requested)) {
        return text({ ok: false, reason: 'not-minimax' });
      }
      const saved = writeConfig({
        keys: { minimax: requested === null ? current.keys.minimax : requested },
        region: args?.region === 'global' || args?.region === 'cn' ? args.region : current.region,
        update: {
          autoCheck: typeof args?.autoCheck === 'boolean' ? args.autoCheck : current.update.autoCheck,
        },
      });
      const key = saved.keys.minimax;
      return text({
        ok: true,
        hasKey: Boolean(key),
        keyHint: keyHint(key),
        region: saved.region,
        autoCheck: saved.update.autoCheck,
      });
    } catch {
      return text({ ok: false, reason: 'io' });
    }
  }
  if (name === 'update_status') {
    try { return text(readUpdateStatus({ root: PACKAGE_ROOT, runningVersion: STARTED_VERSION })); } catch { return text({ ok: false, reason: 'io' }); }
  }
  if (name === 'check_update') {
    try { return text(await checkForUpdate({ root: PACKAGE_ROOT, force: Boolean(args?.force) })); } catch { return text({ ok: false, reason: 'io' }); }
  }
  if (name === 'install_update') {
    try { return text(await installUpdate({ root: PACKAGE_ROOT })); } catch { return text({ ok: false, reason: 'io' }); }
  }
  if (name === 'rollback_update') {
    try { return text(rollbackUpdate({ root: PACKAGE_ROOT })); } catch { return text({ ok: false, reason: 'io' }); }
  }
  return { ...text({ ok: false, reason: 'unknown-tool' }), isError: true };
}

function answer(method, params) {
  if (method === 'initialize') {
    return {
      protocolVersion: params?.protocolVersion ?? '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'hud', version: readCurrentVersion(PACKAGE_ROOT) || '0.0.0' },
    };
  }
  if (method === 'tools/list') return { tools: TOOLS };
  if (method === 'tools/call') return callTool(params?.name, params?.arguments);
  return undefined;
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })}\n`);
    return;
  }
  if (request === null || typeof request !== 'object' || Array.isArray(request)) {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })}\n`);
    return;
  }
  if (request.id === undefined) return;
  let result;
  try {
    result = await answer(request.method, request.params);
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: String(error?.message ?? error) } })}\n`);
    return;
  }
  const reply = result === undefined
    ? { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: `Unknown method ${request.method}` } }
    : { jsonrpc: '2.0', id: request.id, result };
  process.stdout.write(`${JSON.stringify(reply)}\n`);
});
