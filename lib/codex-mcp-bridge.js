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

module.exports = {
  buildCodexMcpArgs,
  buildDynamicMcpTools,
  parseMcpConfig,
  toDynamicToolResponse,
};
