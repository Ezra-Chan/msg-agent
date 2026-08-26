'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { dispatchBridgeRequest } = require('../app/browser/browser-bridge-server');

test('浏览器桥接仅接受带随机令牌的调用', async () => {
  const calls = [];
  const service = {
    async invokeAgent(method, args) {
      calls.push({ method, args });
      return { method, args };
    },
  };
  const token = 'test-token';

  const unauthorized = await dispatchBridgeRequest(service, token, {
    method: 'POST',
    url: '/call',
    authorization: '',
    body: { method: 'getState', args: [] },
  });
  assert.equal(unauthorized.status, 401);

  const response = await dispatchBridgeRequest(service, token, {
    method: 'POST',
    url: '/call',
    authorization: `Bearer ${token}`,
    body: { method: 'navigate', args: ['https://example.com'] },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ method: 'navigate', args: ['https://example.com'] }]);
});
