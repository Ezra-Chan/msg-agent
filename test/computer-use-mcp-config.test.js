'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getBuiltInComputerUseMcpServer,
  setComputerUseMcpAuthorized,
  setComputerUseMcpConnection,
} = require('../lib/computer-use-mcp-config');

test('电脑操作 MCP 只有开启能力且桥接就绪时才挂载', () => {
  setComputerUseMcpConnection(null);
  setComputerUseMcpAuthorized(true);
  assert.equal(getBuiltInComputerUseMcpServer(), null);

  setComputerUseMcpConnection({ url: 'http://127.0.0.1:3333', token: 'secret' });
  setComputerUseMcpAuthorized(false);
  assert.equal(getBuiltInComputerUseMcpServer(), null);

  setComputerUseMcpAuthorized(true);
  const config = getBuiltInComputerUseMcpServer();
  assert.equal(config.command, process.execPath);
  assert.equal(config.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(config.env.MSG_AGENT_COMPUTER_BRIDGE_URL, 'http://127.0.0.1:3333');
  assert.equal(config.env.MSG_AGENT_COMPUTER_BRIDGE_TOKEN, 'secret');
  assert.match(config.args[0], /computer-use-mcp-server\.js$/);

  setComputerUseMcpConnection(null);
  assert.equal(getBuiltInComputerUseMcpServer(), null);
});
