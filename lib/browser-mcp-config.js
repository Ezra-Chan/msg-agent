'use strict';

const path = require('path');

let connection = null;
let authorized = false;

function setBuiltInBrowserMcpConnection(value) {
  connection = value?.url && value?.token ? { url: value.url, token: value.token } : null;
  if (!connection) authorized = false;
}

function setBuiltInBrowserMcpAuthorized(value) {
  authorized = value === true;
}

function getBuiltInBrowserMcpServer({ allowInactive = false } = {}) {
  const bridgeUrl = connection?.url;
  const bridgeToken = connection?.token;
  if (!bridgeUrl || !bridgeToken || (!authorized && !allowInactive)) return null;
  return {
    type: 'stdio',
    command: process.execPath,
    args: [path.join(__dirname, '../app/browser/browser-mcp-server.js')],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      MSG_AGENT_BROWSER_BRIDGE_URL: bridgeUrl,
      MSG_AGENT_BROWSER_BRIDGE_TOKEN: bridgeToken,
    },
  };
}

async function waitForBuiltInBrowserMcpServer({ allowInactive = false, timeout = 2000 } = {}) {
  const deadline = Date.now() + Math.max(0, timeout);
  do {
    const server = getBuiltInBrowserMcpServer({ allowInactive });
    if (server) return server;
    await new Promise((resolve) => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  return null;
}

module.exports = {
  getBuiltInBrowserMcpServer,
  setBuiltInBrowserMcpAuthorized,
  setBuiltInBrowserMcpConnection,
  waitForBuiltInBrowserMcpServer,
};
