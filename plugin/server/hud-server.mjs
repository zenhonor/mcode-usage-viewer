import { createInterface } from 'node:readline';

import { readSessionStats } from './stats.mjs';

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
  return { ...text({ ok: false, reason: 'unknown-tool' }), isError: true };
}

function answer(method, params) {
  if (method === 'initialize') {
    return {
      protocolVersion: params?.protocolVersion ?? '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'hud', version: '0.1.0' },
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
