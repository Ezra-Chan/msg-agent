'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildCodexCliRuntimeArgs } = require('../lib/codex');

test('Codex CLI 新会话和续接都可挂载内置浏览器 MCP', () => {
  const args = buildCodexCliRuntimeArgs(JSON.stringify({
    mcpServers: {
      'msg-agent-browser': {
        type: 'stdio',
        command: '/Applications/msg-agent.app/Contents/MacOS/msg-agent',
        args: ['/app/browser/browser-mcp-server.js'],
        env: {
          MSG_AGENT_BROWSER_BRIDGE_URL: 'http://127.0.0.1:12345',
          MSG_AGENT_BROWSER_BRIDGE_TOKEN: 'secret',
        },
      },
    },
  }));

  assert.deepEqual(args.slice(0, 2), ['-c', 'notify=[]']);
  assert.ok(args.includes('mcp_servers.msg-agent-browser.command="/Applications/msg-agent.app/Contents/MacOS/msg-agent"'));
  assert.ok(args.includes('mcp_servers.msg-agent-browser.env.MSG_AGENT_BROWSER_BRIDGE_URL="http://127.0.0.1:12345"'));
  assert.ok(args.includes('mcp_servers.msg-agent-browser.env.MSG_AGENT_BROWSER_BRIDGE_TOKEN="secret"'));
  assert.ok(args.includes('mcp_servers.msg-agent-browser.enabled=true'));
});
