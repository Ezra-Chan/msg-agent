'use strict';

const fs = require('fs');
const readline = require('readline');
const { GLOBAL_ASSISTANT_SERVER, GLOBAL_ASSISTANT_TOOL, GLOBAL_ASSISTANT_TOOLS } = require('../lib/global-assistant-tools');

async function callTool(connection, name, args = {}) {
  const response = await fetch(`${connection.url}/call`, {
    method: 'POST',
    headers: { authorization: `Bearer ${connection.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ method: name, args: [args] }),
    signal: AbortSignal.timeout(30000),
  });
  const payload = await response.json();
  if (!response.ok || !payload.ok) throw new Error(payload.error || `全局助理调用失败（${response.status}）`);
  return payload.result;
}

async function handleMcp(connection, message) {
  if (message.method === 'initialize') return {
    protocolVersion: message.params?.protocolVersion || '2025-03-26',
    capabilities: { tools: {} },
    serverInfo: { name: GLOBAL_ASSISTANT_SERVER, version: '1.0.0' },
  };
  if (message.method === 'tools/list') return { tools: GLOBAL_ASSISTANT_TOOLS };
  if (message.method === 'tools/call') {
    try {
      const result = await callTool(connection, message.params?.name, message.params?.arguments);
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  }
  if (message.method === 'ping') return {};
  throw new Error('不支持的 MCP 方法');
}

async function main() {
  const [flag, file, tool, input] = process.argv.slice(2);
  if (flag !== '--connection' || !file) throw new Error('缺少本轮全局助理连接配置');
  const connection = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (tool) {
    let text = input;
    if (!text && [GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION, GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION].includes(tool)) {
      text = '';
      for await (const chunk of process.stdin) text += chunk;
    }
    const result = await callTool(connection, tool, JSON.parse(text || '{}'));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  const lines = readline.createInterface({ input: process.stdin });
  lines.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch (_) { return; }
    if (message.id == null) return;
    handleMcp(connection, message).then(
      (result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`),
      (error) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: error.message } })}\n`),
    );
  });
}

if (require.main === module) main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});

module.exports = { callTool, handleMcp };
