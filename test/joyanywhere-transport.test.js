'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const { JoyAnywhereTransport } = require('../lib/joyanywhere/transport');

test('Transport 将 WebSocket 下行帧转发给 Bridge', () => {
  const transport = new JoyAnywhereTransport();
  let delivered = null;
  transport.on('deliver', (message) => { delivered = message; });

  transport.handleMessage({
    event: 'deliver',
    payload: { type: 'deliver', agentId: 'agent-1', sessionId: 'session-1', clientMsgId: 'mobile-1', text: '继续' },
  });

  assert.equal(delivered.clientMsgId, 'mobile-1');
  assert.equal(delivered.agentId, 'agent-1');
});

test('Worker 使用 daemon WebSocket，不再调用已下线的 pending 接口', () => {
  const worker = fs.readFileSync('lib/joyanywhere/worker.js', 'utf8');
  const bridge = fs.readFileSync('lib/joyanywhere/bridge.js', 'utf8');

  assert.match(worker, /\/ws\/daemon/);
  assert.match(worker, /type: 'ping'/);
  assert.match(worker, /type: 'ack'/);
  assert.doesNotMatch(bridge, /transport\.pullMessages/);
  assert.doesNotMatch(worker, /relay\/pending/);
});
