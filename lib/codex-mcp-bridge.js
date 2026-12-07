'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_TOOL_NAME_LENGTH = 64;

function parseMcpConfig(mcpConfig) {
  if (!mcpConfig) return {};
  try {
    const parsed = typeof mcpConfig === 'string' ? JSON.parse(mcpConfig) : mcpConfig;
    return parsed && parsed.mcpServers && typeof parsed.mcpServers === 'object'
      ? parsed.mcpServers
      : {};
  } catch (_) {
    return {};
  }
}

function tomlString(value) {
  return JSON.stringify(String(value));
}

function safeServerName(name) {
  const normalized = String(name || '').replace(/[^A-Za-z0-9_-]/g, '_');
  return normalized || `server_${crypto.createHash('sha1').update(String(name)).digest('hex').slice(0, 8)}`;
}

function configArg(args, key, value) {
  args.push('-c', `${key}=${value}`);
}

function stdioArgs(name, server) {
  const args = [];
  const key = `mcp_servers.${safeServerName(name)}`;
  configArg(args, `${key}.command`, tomlString(server.command));
  configArg(args, `${key}.args`, JSON.stringify(Array.isArray(server.args) ? server.args.map(String) : []));
  if (server.cwd) configArg(args, `${key}.cwd`, tomlString(server.cwd));
  for (const [envKey, envValue] of Object.entries(server.env || {})) {
    configArg(args, `${key}.env.${safeServerName(envKey)}`, tomlString(envValue));
  }
  configArg(args, `${key}.enabled`, 'true');
  return args;
}

function sseArgs(name, server) {
  const volta = path.join(os.homedir(), '.volta', 'bin', 'volta');
  const command = fs.existsSync(volta) ? volta : 'npx';
  const prefix = fs.existsSync(volta)
    ? ['run', '--node', '20.20.2', 'npx', '-y']
    : ['-y'];
  const args = [...prefix, 'mcp-remote', server.url, '--allow-http', '--transport', 'sse-only'];
  for (const [header, value] of Object.entries(server.headers || {})) {
    args.push('--header', `${header}: ${value}`);
  }
  return stdioArgs(name, { command, args, env: server.env || {} });
}

function httpArgs(name, server) {
  const args = [];
  const key = `mcp_servers.${safeServerName(name)}`;
  configArg(args, `${key}.url`, tomlString(server.url));
  if (server.bearerTokenEnvVar) {
    configArg(args, `${key}.bearer_token_env_var`, tomlString(server.bearerTokenEnvVar));
  }
  for (const [header, value] of Object.entries(server.headers || {})) {
    configArg(args, `${key}.http_headers.${safeServerName(header)}`, tomlString(value));
  }
  configArg(args, `${key}.enabled`, 'true');
  return args;
}

function buildCodexMcpArgs(mcpConfig) {
  const args = [];
  for (const [name, server] of Object.entries(parseMcpConfig(mcpConfig))) {
    if (!server || typeof server !== 'object') continue;
    if (server.command) args.push(...stdioArgs(name, server));
    else if (server.url && String(server.type || '').toLowerCase() === 'sse') args.push(...sseArgs(name, server));
    else if (server.url) args.push(...httpArgs(name, server));
  }
  return args;
}

function dynamicToolName(server, tool, usedNames) {
  const original = `mcp_${safeServerName(server)}_${safeServerName(tool)}`;
  let name = original;
  if (name.length > MAX_TOOL_NAME_LENGTH || usedNames.has(name)) {
    const hash = crypto.createHash('sha1').update(`${server}:${tool}`).digest('hex').slice(0, 8);
    name = `${original.slice(0, MAX_TOOL_NAME_LENGTH - hash.length - 1)}_${hash}`;
  }
  usedNames.add(name);
  return name;
}

function buildDynamicMcpTools(statusResponse, serverNames = null) {
  const tools = [];
  const toolMap = new Map();
  const usedNames = new Set();
  const allowedServers = Array.isArray(serverNames) ? new Set(serverNames) : null;
  for (const server of (statusResponse && statusResponse.data) || []) {
    if (allowedServers && !allowedServers.has(server.name)) continue;
    for (const tool of Object.values(server.tools || {})) {
      if (!tool || !tool.name) continue;
      const name = dynamicToolName(server.name, tool.name, usedNames);
      tools.push({
        type: 'function',
        name,
        description: `MCP ${server.name}/${tool.name}：${String(tool.description || '').slice(0, 1200)}`,
        inputSchema: tool.inputSchema && typeof tool.inputSchema === 'object'
          ? tool.inputSchema
          : { type: 'object', properties: {} },
      });
      toolMap.set(name, { server: server.name, tool: tool.name });
    }
  }
  return { tools, toolMap };
}

function textContent(text) {
  return { type: 'inputText', text: String(text) };
}

function toDynamicToolResponse(result) {
  const contentItems = [];
  for (const item of (result && result.content) || []) {
    if (item.type === 'text') contentItems.push(textContent(item.text || ''));
    else if (item.type === 'image' && item.data) {
      contentItems.push({ type: 'inputImage', imageUrl: `data:${item.mimeType || 'image/png'};base64,${item.data}` });
    } else if (item.type === 'audio' && item.data) {
      contentItems.push({ type: 'inputAudio', audioUrl: `data:${item.mimeType || 'audio/mpeg'};base64,${item.data}` });
    } else if (item.resource && item.resource.text != null) contentItems.push(textContent(item.resource.text));
    else contentItems.push(textContent(JSON.stringify(item)));
  }
  if (!contentItems.length) contentItems.push(textContent(JSON.stringify(result || {})));
  return { contentItems, success: !(result && result.isError) };
}

function splitTomlKeyPath(text) {
  const parts = [];
  let current = '';
  let quote = null;
  for (const ch of String(text || '')) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '.') {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

function tomlKey(name) {
  return /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(String(name));
}

// 读取用户全局 ~/.codex/config.toml 里的 MCP server 名称。msg-agent 只挂自己
// 显式声明的白名单，但 app-server 默认会把全局 MCP 全部拉起来，仅状态查询就要
// 等十几秒。这里只做只读解析，不改用户配置。
function readGlobalMcpServerNames(options = {}) {
  const env = options.env || process.env;
  const homeDir = options.homeDir || os.homedir();
  const configPath = options.configPath || path.join(env.CODEX_HOME || path.join(homeDir, '.codex'), 'config.toml');
  let text;
  try {
    text = fs.readFileSync(configPath, 'utf8');
  } catch (_) {
    return [];
  }
  const names = [];
  const seen = new Set();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const match = /^\[mcp_servers\.(.+)\]$/.exec(line);
    if (!match) continue;
    const name = splitTomlKeyPath(match[1])[0];
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

// 只为「不在本次白名单里」的全局 MCP 追加 enabled=false，避免 app-server 启动时
// 拉起全部全局服务；白名单内的同名服务仍由 buildCodexMcpArgs 注入并覆盖。
function buildDisabledGlobalMcpArgs(mcpConfig, options = {}) {
  const own = new Set(Object.keys(parseMcpConfig(mcpConfig)));
  const args = [];
  for (const name of readGlobalMcpServerNames(options)) {
    if (own.has(name)) continue;
    args.push('-c', `mcp_servers.${tomlKey(name)}.enabled=false`);
  }
  return args;
}

module.exports = {
  buildCodexMcpArgs,
  buildDynamicMcpTools,
  buildDisabledGlobalMcpArgs,
  parseMcpConfig,
  readGlobalMcpServerNames,
  toDynamicToolResponse,
};
