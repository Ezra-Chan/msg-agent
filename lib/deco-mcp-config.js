'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { ENGINE, normalizeEngine } = require('./engines');

const DECO_SERVER_NAME = 'deco-mcp-server-prod';
// 只在明确需要 Deco 的任务里挂载，避免每个会话都多一份工具定义。
const DECO_TASK_PATTERN = /(?:\bdeco\b|高保真|设计稿(?:还原|代码)|还原设计稿|取(?:一下)?(?:线上|远程|高保真)(?:的)?代码|获取(?:线上|远程|高保真)(?:的)?代码|线上代码|getOnlineCode|getCode_\d+)/i;

function wantsDeco(text) {
  return DECO_TASK_PATTERN.test(String(text || ''));
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (_) { return ''; }
}

function readJson(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch (_) { return null; }
}

function normalizeServer(raw) {
  if (!raw || typeof raw !== 'object' || raw.disabled === true || raw.enabled === false) return null;
  if (typeof raw.command === 'string' && raw.command.trim()) {
    return {
      type: 'stdio',
      command: raw.command.trim(),
      args: Array.isArray(raw.args) ? raw.args.map(String) : [],
      ...(raw.cwd ? { cwd: String(raw.cwd) } : {}),
      ...(raw.env && typeof raw.env === 'object' ? { env: Object.fromEntries(Object.entries(raw.env).map(([key, value]) => [key, String(value)])) } : {}),
    };
  }
  if (typeof raw.url === 'string' && raw.url.trim()) {
    return {
      type: String(raw.type || 'sse').toLowerCase(),
      url: raw.url.trim(),
      ...(raw.headers && typeof raw.headers === 'object' ? { headers: Object.fromEntries(Object.entries(raw.headers).map(([key, value]) => [key, String(value)])) } : {}),
      ...(raw.bearerTokenEnvVar ? { bearerTokenEnvVar: String(raw.bearerTokenEnvVar) } : {}),
    };
  }
  return null;
}

function findServer(servers, name) {
  if (!servers || typeof servers !== 'object') return null;
  if (servers[name]) return servers[name];
  const key = Object.keys(servers).find((item) => /deco/i.test(item) || /deco/i.test(String(servers[item]?.name || '')));
  return key ? servers[key] : null;
}

function isBalanced(text) {
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (const char of String(text)) {
    if (escaped) { escaped = false; continue; }
    if (quote) {
      if (char === '\\') escaped = true;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (char === '[') depth += 1;
    else if (char === ']') depth -= 1;
  }
  return depth <= 0;
}

function parseTomlValue(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text.startsWith('[')) {
    try { return JSON.parse(text.replace(/,\s*\]$/, ']')); } catch (_) { return []; }
  }
  if (text.startsWith('"') && text.endsWith('"')) {
    try { return JSON.parse(text); } catch (_) { return text.slice(1, -1); }
  }
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1);
  if (text === 'true') return true;
  if (text === 'false') return false;
  return text;
}

function parseTomlSections(text) {
  const sections = {};
  let current = null;
  let pendingKey = '';
  let pendingValue = '';
  const assign = (key, value) => {
    if (!current) return;
    sections[current][key] = parseTomlValue(value);
  };
  for (const line of String(text || '').split(/\r?\n/)) {
    if (pendingKey) {
      pendingValue += `\n${line}`;
      if (isBalanced(pendingValue)) {
        assign(pendingKey, pendingValue);
        pendingKey = '';
        pendingValue = '';
      }
      continue;
    }
    const header = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (header) {
      current = header[1].trim();
      sections[current] = sections[current] || {};
      continue;
    }
    if (!current) continue;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const equals = line.indexOf('=');
    if (equals < 0) continue;
    const key = line.slice(0, equals).trim();
    const value = line.slice(equals + 1).trim();
    if (value.startsWith('[') && !isBalanced(value)) {
      pendingKey = key;
      pendingValue = value;
      continue;
    }
    assign(key, value);
  }
  return sections;
}

function sectionLeaf(name) {
  return String(name || '').split('.').pop().replace(/^["']|["']$/g, '');
}

function readTomlServer(file, name) {
  const sections = parseTomlSections(readText(file));
  const key = Object.keys(sections).find((item) => sectionLeaf(item) === name)
    || Object.keys(sections).find((item) => /deco/i.test(sectionLeaf(item)));
  return key ? normalizeServer(sections[key]) : null;
}

function claudeProjectEntry(config, cwd) {
  if (!cwd || !config?.projects) return null;
  const root = path.resolve(cwd);
  const project = Object.keys(config.projects)
    .filter((item) => root === item || root.startsWith(`${item}${path.sep}`))
    .sort((a, b) => b.length - a.length)[0];
  return project ? config.projects[project] : null;
}

function readClaudeDeco(home, cwd) {
  const config = readJson(path.join(home, '.claude.json'));
  const projectServer = findServer(claudeProjectEntry(config, cwd)?.mcpServers, DECO_SERVER_NAME);
  return normalizeServer(projectServer || findServer(config?.mcpServers, DECO_SERVER_NAME));
}

function readCodexDeco(env = process.env, home = os.homedir()) {
  const root = env.CODEX_HOME || path.join(home, '.codex');
  return readTomlServer(path.join(root, 'config.toml'), DECO_SERVER_NAME);
}

function readJoycodeDeco(env = process.env, home = os.homedir()) {
  const root = env.JOYCODE_HOME || path.join(home, '.joycode');
  const fromCli = readTomlServer(path.join(root, 'config.toml'), DECO_SERVER_NAME);
  if (fromCli) return fromCli;
  const config = readJson(path.join(root, 'joycode-mcp.json'));
  return normalizeServer(findServer(config?.mcpServers, DECO_SERVER_NAME));
}

function getDecoMcpServer(engine, options = {}) {
  const normalized = normalizeEngine(engine);
  if (normalized === ENGINE.DEEPSEEK) return null;
  const home = options.home || os.homedir();
  const env = options.env || process.env;
  try {
    if (normalized === ENGINE.CLAUDE) return readClaudeDeco(home, options.cwd);
    if (normalized === ENGINE.CODEX) return readCodexDeco(env, home);
    if (normalized === ENGINE.JOYCODE) return readJoycodeDeco(env, home);
  } catch (_) {
    return null;
  }
  return null;
}

module.exports = {
  DECO_SERVER_NAME,
  DECO_TASK_PATTERN,
  wantsDeco,
  parseTomlSections,
  getDecoMcpServer,
};
