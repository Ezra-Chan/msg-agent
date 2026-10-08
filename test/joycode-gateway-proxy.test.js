'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mock } = require('node:test');

test.afterEach(() => {
  mock.restoreAll();
  delete require.cache[require.resolve('../lib/joycode-gateway-proxy')];
});

test('JoyCode 网关在 HTTP 200 流中返回错误时代理返回 502', async () => {
  const gateway = require('../lib/joycode-gateway');
  mock.method(gateway, 'createJoyCodeDesktopRequest', (body) => ({
    url: 'https://fake-gateway.invalid/api',
    headers: {},
    body,
  }));
  const originalFetch = globalThis.fetch;
  mock.method(globalThis, 'fetch', (url, options) => String(url).includes('fake-gateway.invalid')
    ? Promise.resolve(new Response('data: {"error":{"code":"1032","message":"HTTP调用异常"}}\n\ndata: [DONE]\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }))
    : originalFetch(url, options));

  delete require.cache[require.resolve('../lib/joycode-gateway-proxy')];
  const { startJoyCodeGatewayProxy } = require('../lib/joycode-gateway-proxy');
  const proxy = await startJoyCodeGatewayProxy();
  try {
    const response = await originalFetch(`${proxy.baseUrl}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${proxy.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'Claude-Opus-5-hq', input: 'hello', stream: true }),
    });
    assert.equal(response.status, 502);
    assert.match((await response.json()).error.message, /JoyCode 网关 1032：HTTP调用异常/);
  } finally {
    await proxy.close();
  }
});
