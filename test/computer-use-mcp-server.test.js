'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

function runServer(messages, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, '../app/computer/computer-use-mcp-server.js')], {
      env: { ...process.env, MSG_AGENT_COMPUTER_BRIDGE_URL: '', MSG_AGENT_COMPUTER_BRIDGE_TOKEN: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`MCP server timeout: ${stderr}`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const lines = output.split('\n').filter(Boolean);
      if (lines.length >= messages.length) {
        clearTimeout(timer);
        child.kill();
        try { resolve(lines.map((line) => JSON.parse(line))); }
        catch (error) { reject(error); }
      }
    });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
  });
}

test('电脑操作 MCP 暴露完整可操作工具集', async () => {
  const [initialize, list] = await runServer([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ]);
  assert.equal(initialize.result.serverInfo.name, 'msg-agent-computer');
  const tools = new Map(list.result.tools.map((tool) => [tool.name, tool]));
  const stateProps = Object.keys(tools.get('get_app_state').inputSchema.properties);
  assert.ok(stateProps.includes('skeleton'));
  assert.ok(stateProps.includes('interactive'));
  assert.ok(stateProps.includes('root'));
  for (const name of ['click', 'drag', 'type_text', 'press_key', 'scroll']) {
    assert.ok(Object.keys(tools.get(name).inputSchema.properties).includes('foreground'), `${name} 应支持 foreground`);
  }
  assert.match(tools.get('click').description, /NEEDS_FOREGROUND/);
  const waitProps = tools.get('wait_for').inputSchema.properties;
  assert.deepEqual(waitProps.condition.enum, ['exists', 'gone', 'value', 'title', 'focused', 'enabled']);
  const names = list.result.tools.map((tool) => tool.name);
  assert.deepEqual(names, [
    'list_apps',
    'get_app_state',
    'find_elements',
    'wait_for',
    'click',
    'drag',
    'type_text',
    'press_key',
    'scroll',
    'set_value',
    'perform_secondary_action',
    'screenshot',
  ]);
});
