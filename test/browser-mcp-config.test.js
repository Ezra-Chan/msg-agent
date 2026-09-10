'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getBuiltInBrowserMcpServer,
  setBuiltInBrowserMcpAuthorized,
  setBuiltInBrowserMcpConnection,
  waitForBuiltInBrowserMcpServer,
} = require('../lib/browser-mcp-config');

test('内置浏览器 MCP 在桥接服务就绪后提供配置，无需提前打开窗口', () => {
  setBuiltInBrowserMcpConnection(null);
  assert.equal(getBuiltInBrowserMcpServer(), null);

  setBuiltInBrowserMcpConnection({ url: 'http://127.0.0.1:1234', token: 'secret' });
  assert.equal(getBuiltInBrowserMcpServer(), null);
  const config = getBuiltInBrowserMcpServer({ allowInactive: true });
  assert.equal(config.command, process.execPath);
  assert.equal(config.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(config.env.MSG_AGENT_BROWSER_BRIDGE_URL, 'http://127.0.0.1:1234');
  assert.equal(config.env.MSG_AGENT_BROWSER_BRIDGE_TOKEN, 'secret');

  setBuiltInBrowserMcpAuthorized(true);
  assert.ok(getBuiltInBrowserMcpServer());

  setBuiltInBrowserMcpConnection(null);
});

test('内置浏览器 MCP 连接稍后就绪时可以等待获得配置', async () => {
  setBuiltInBrowserMcpConnection(null);
  const pending = waitForBuiltInBrowserMcpServer({ allowInactive: true, timeout: 500 });
  setTimeout(() => setBuiltInBrowserMcpConnection({ url: 'http://127.0.0.1:2345', token: 'later' }), 20);
  const config = await pending;
  assert.equal(config.env.MSG_AGENT_BROWSER_BRIDGE_URL, 'http://127.0.0.1:2345');
  assert.equal(config.env.MSG_AGENT_BROWSER_BRIDGE_TOKEN, 'later');
});
