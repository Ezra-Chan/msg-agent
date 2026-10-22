'use strict';

const path = require('path');

let connection = null;
let authorized = false;

function setComputerUseMcpConnection(value) {
  connection = value?.url && value?.token ? { url: value.url, token: value.token } : null;
  if (!connection) authorized = false;
}

function setComputerUseMcpAuthorized(value) {
  authorized = value === true;
}

function getBuiltInComputerUseMcpServer() {
  if (!connection || !authorized) return null;
  return {
    type: 'stdio',
    command: process.execPath,
    args: [path.join(__dirname, '../app/computer/computer-use-mcp-server.js')],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      MSG_AGENT_COMPUTER_BRIDGE_URL: connection.url,
      MSG_AGENT_COMPUTER_BRIDGE_TOKEN: connection.token,
    },
  };
}

module.exports = {
  getBuiltInComputerUseMcpServer,
  setComputerUseMcpAuthorized,
  setComputerUseMcpConnection,
};
