'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildCodexCliRuntimeArgs } = require('../lib/codex');
const { buildDynamicMcpTools } = require('../lib/codex-mcp-bridge');
const { shouldUseCodexAppServer } = require('../lib/dispatcher');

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

test('Codex 挂载 MCP 时使用 App Server 动态暴露工具', () => {
  assert.equal(shouldUseCodexAppServer({ mcpConfig: '{"mcpServers":{}}' }), true);
  assert.equal(shouldUseCodexAppServer({ onSteerReady() {} }), true);
  assert.equal(shouldUseCodexAppServer({}), false);
});

test('Codex App Server 将内置浏览器 MCP 映射为动态工具', () => {
  const bridge = buildDynamicMcpTools({
    data: [{
      name: 'msg-agent-browser',
      tools: {
        browser_list_tabs: {
          name: 'browser_list_tabs',
          description: '读取当前浏览器标签页',
          inputSchema: { type: 'object', properties: {} },
        },
      },
    }, {
      name: 'user-global-mcp',
      tools: {
        unrelated_tool: {
          name: 'unrelated_tool',
          inputSchema: { type: 'object', properties: {} },
        },
      },
    }],
  }, ['msg-agent-browser']);

  assert.equal(bridge.tools.length, 1);
  assert.match(bridge.tools[0].description, /msg-agent-browser\/browser_list_tabs/);
  assert.deepEqual(bridge.toolMap.get(bridge.tools[0].name), {
    server: 'msg-agent-browser',
    tool: 'browser_list_tabs',
  });
});
