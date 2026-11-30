import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveDataDir } from './stats.mjs';

// This is deliberately not a YAML parser. It reads the small machine-written
// subset of <dataDir>/config.yaml this feature needs: a top-level section, one
// named entry, apiKey/baseURL directly under it or under options, and the
// entry's own name/api (never the ones under options).
const EMPTY_ENTRY = { apiKey: '', baseURL: '', name: '', api: '' };

export function appConfigPath(env = process.env) {
  return join(resolveDataDir(env), 'config.yaml');
}

export function isUsableKey(value) {
  if (typeof value !== 'string') return false;
  const key = value.trim();
  return key.length >= 20 && !/xxx/i.test(key);
}

// MiniMax 订阅 Key 的形态：`sk-`（或 `sk-cp-`）前缀之后至少还有 20 个字符。
// 这里必须比 `isUsableKey` 更严：插件自己的 config.json 曾经只有一个不分 provider 的槽位，
// 用户把 `oc_sk_…` 这类别的 provider 的 Key 粘进来过，而那条路径会把它发往 api.minimaxi.com。
export function looksLikeMinimaxKey(value) {
  if (typeof value !== 'string') return false;
  const key = value.trim();
  const prefix = key.startsWith('sk-cp-') ? 'sk-cp-' : key.startsWith('sk-') ? 'sk-' : '';
  if (!prefix) return false;
  const body = key.slice(prefix.length);
  return body.length >= 20 && !/\s/.test(body) && !/xxx/i.test(key);
}

function stripComment(line) {
  let quote = '';
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\' && quote === '"') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

function unquote(value) {
  const trimmed = value.trim();
  if (!trimmed) return '';
  const first = trimmed[0];
  if (first !== '"' && first !== "'") return trimmed;
  if (trimmed.length >= 2 && trimmed[trimmed.length - 1] === first) return trimmed.slice(1, -1);
  return '';
}

function parseLine(line) {
  const body = stripComment(line.replace(/\r$/, '')).replace(/\s+$/, '');
  if (!body.trim()) return null;
  const indent = body.length - body.trimStart().length;
  const text = body.trimStart();
  const colon = text.indexOf(':');
  if (colon <= 0) return null;
  return { indent, key: text.slice(0, colon).trim(), value: text.slice(colon + 1).trim() };
}

function blockEnd(lines, start, parentIndent) {
  for (let i = start; i < lines.length; i += 1) {
    const parsed = parseLine(lines[i]);
    if (!parsed) continue;
    if (parsed.indent <= parentIndent) return i;
  }
  return lines.length;
}

function minIndent(lines, start, end, parentIndent) {
  let min = null;
  for (let i = start; i < end; i += 1) {
    const parsed = parseLine(lines[i]);
    if (!parsed || parsed.indent <= parentIndent) continue;
    if (min === null || parsed.indent < min) min = parsed.indent;
  }
  return min;
}

export function readProviderEntry(section, name, env = process.env) {
  if (typeof section !== 'string' || !section || typeof name !== 'string' || !name) {
    return { ...EMPTY_ENTRY };
  }

  try {
    const path = appConfigPath(env);
    if (!existsSync(path)) return { ...EMPTY_ENTRY };
    const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
    const lines = raw.split(/\r?\n/);

    let sectionStart = -1;
    for (let i = 0; i < lines.length; i += 1) {
      const parsed = parseLine(lines[i]);
      if (parsed && parsed.indent === 0 && parsed.key === section) {
        sectionStart = i;
        break;
      }
    }
    if (sectionStart < 0) return { ...EMPTY_ENTRY };

    const sectionEnd = blockEnd(lines, sectionStart + 1, 0);
    const childIndent = minIndent(lines, sectionStart + 1, sectionEnd, 0);
    if (childIndent === null) return { ...EMPTY_ENTRY };

    let entryStart = -1;
    for (let i = sectionStart + 1; i < sectionEnd; i += 1) {
      const parsed = parseLine(lines[i]);
      if (!parsed || parsed.indent !== childIndent) continue;
      if (parsed.key === name) {
        entryStart = i;
        break;
      }
    }
    if (entryStart < 0) return { ...EMPTY_ENTRY };

    const entryEnd = blockEnd(lines, entryStart + 1, childIndent);
    const directIndent = minIndent(lines, entryStart + 1, entryEnd, childIndent);
    if (directIndent === null) return { ...EMPTY_ENTRY };

    let optionsStart = -1;
    for (let i = entryStart + 1; i < entryEnd; i += 1) {
      const parsed = parseLine(lines[i]);
      if (parsed && parsed.indent === directIndent && parsed.key === 'options') {
        optionsStart = i;
        break;
      }
    }
    const optionsEnd = optionsStart < 0 ? -1 : blockEnd(lines, optionsStart + 1, directIndent);
    const optionsIndent =
      optionsStart < 0 ? null : minIndent(lines, optionsStart + 1, optionsEnd, directIndent);

    let directKey = '';
    let directUrl = '';
    let optionsKey = '';
    let optionsUrl = '';
    let entryName = '';
    let entryApi = '';
    for (let i = entryStart + 1; i < entryEnd; i += 1) {
      const parsed = parseLine(lines[i]);
      if (!parsed) continue;
      if (parsed.indent === directIndent) {
        if (parsed.key === 'apiKey') directKey = unquote(parsed.value);
        else if (parsed.key === 'baseURL') directUrl = unquote(parsed.value);
        else if (parsed.key === 'name') entryName = unquote(parsed.value);
        else if (parsed.key === 'api') entryApi = unquote(parsed.value);
      } else if (
        optionsIndent !== null &&
        parsed.indent === optionsIndent &&
        i > optionsStart &&
        i < optionsEnd
      ) {
        if (parsed.key === 'apiKey') optionsKey = unquote(parsed.value);
        else if (parsed.key === 'baseURL') optionsUrl = unquote(parsed.value);
      }
    }

    return {
      apiKey: directKey || optionsKey,
      baseURL: directUrl || optionsUrl,
      name: entryName,
      api: entryApi,
    };
  } catch {
    return { ...EMPTY_ENTRY };
  }
}
