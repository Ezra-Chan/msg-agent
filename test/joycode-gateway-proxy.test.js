'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mock } = require('node:test');

test.beforeEach(() => {
  mock.method(require('../lib/joycode-gateway'), 'readJoyCodeState', () => ({
    jdhLoginInfo: { ptKey: 'test-token', loginType: 'ERP', base_url: 'https://fake-gateway.invalid' },
  }));
});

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
  const failures = [];
  const proxy = await startJoyCodeGatewayProxy({ onError: (error) => failures.push(error.message) });
  try {
    const response = await originalFetch(`${proxy.baseUrl}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${proxy.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'Claude-Opus-5-hq', input: 'hello', stream: true }),
    });
    assert.equal(response.status, 502);
    assert.match((await response.json()).error.message, /JoyCode 网关 1032：HTTP调用异常/);
    assert.match(failures[0], /JoyCode 网关 1032：HTTP调用异常/);
  } finally {
    await proxy.close();
  }
});

test('JoyCode 网关在 HTTP 200 非流式响应中返回错误时代理返回 502', async () => {
  const gateway = require('../lib/joycode-gateway');
  mock.method(gateway, 'createJoyCodeDesktopRequest', (body) => ({
    url: 'https://fake-gateway.invalid/api', headers: {}, body,
  }));
  const originalFetch = globalThis.fetch;
  mock.method(globalThis, 'fetch', (url, options) => String(url).includes('fake-gateway.invalid')
    ? Promise.resolve(new Response('{"error":{"code":"1032","message":"HTTP调用异常"}}', { status: 200 }))
    : originalFetch(url, options));

  delete require.cache[require.resolve('../lib/joycode-gateway-proxy')];
  const { startJoyCodeGatewayProxy } = require('../lib/joycode-gateway-proxy');
  const failures = [];
  const proxy = await startJoyCodeGatewayProxy({ onError: (error) => failures.push(error.message) });
  try {
    const response = await originalFetch(`${proxy.baseUrl}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${proxy.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'Claude-Opus-5-hq', input: 'hello', stream: false }),
    });
    assert.equal(response.status, 502);
    assert.match((await response.json()).error.message, /JoyCode 网关 1032：HTTP调用异常/);
    assert.match(failures[0], /JoyCode 网关 1032：HTTP调用异常/);
  } finally {
    await proxy.close();
  }
});

test('JoyCode 网关 HTTP 非 2xx 响应保留状态并上报错误', async () => {
  const gateway = require('../lib/joycode-gateway');
  mock.method(gateway, 'createJoyCodeDesktopRequest', (body) => ({
    url: 'https://fake-gateway.invalid/api', headers: {}, body,
  }));
  const originalFetch = globalThis.fetch;
  mock.method(globalThis, 'fetch', (url, options) => String(url).includes('fake-gateway.invalid')
    ? Promise.resolve(new Response('{"error":{"message":"服务暂不可用"}}', { status: 503 }))
    : originalFetch(url, options));

  delete require.cache[require.resolve('../lib/joycode-gateway-proxy')];
  const { startJoyCodeGatewayProxy } = require('../lib/joycode-gateway-proxy');
  const failures = [];
  const proxy = await startJoyCodeGatewayProxy({ onError: (error) => failures.push(error.message) });
  try {
    const response = await originalFetch(`${proxy.baseUrl}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${proxy.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'Claude-Opus-5-hq', input: 'hello', stream: true }),
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.message, '服务暂不可用');
    assert.match(failures[0], /JoyCode 网关 HTTP 503：服务暂不可用/);
  } finally {
    await proxy.close();
  }
});

test('JoyCode 网关 Chat 流式错误跨 chunk 时也上报', async () => {
  const gateway = require('../lib/joycode-gateway');
  mock.method(gateway, 'createJoyCodeDesktopRequest', (body) => ({
    url: 'https://fake-gateway.invalid/api', headers: {}, body,
  }));
  const originalFetch = globalThis.fetch;
  mock.method(globalThis, 'fetch', (url, options) => String(url).includes('fake-gateway.invalid')
    ? Promise.resolve(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"error":{"code":"103'));
        controller.enqueue(new TextEncoder().encode('2","message":"HTTP调用异常"}}\n\ndata: [DONE]\n\n'));
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    : originalFetch(url, options));

  delete require.cache[require.resolve('../lib/joycode-gateway-proxy')];
  const { startJoyCodeGatewayProxy } = require('../lib/joycode-gateway-proxy');
  const failures = [];
  const proxy = await startJoyCodeGatewayProxy({ onError: (error) => failures.push(error.message) });
  try {
    const response = await originalFetch(`${proxy.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${proxy.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'Claude-Opus-5-hq', messages: [{ role: 'user', content: 'hello' }], stream: true }),
    });
    assert.equal(response.status, 502);
    assert.match((await response.json()).error.message, /JoyCode 网关 1032：HTTP调用异常/);
    assert.match(failures[0], /JoyCode 网关 1032：HTTP调用异常/);
  } finally {
    await proxy.close();
  }
});

test('JoyCode 网关 Anthropic Messages 流式响应拆掉外层 data 包装', async () => {
  const gateway = require('../lib/joycode-gateway');
  mock.method(gateway, 'createJoyCodeDesktopRequest', (body, _requestId, protocol, options) => {
    assert.equal(protocol, gateway.JOYCODE_PROTOCOL.ANTHROPIC);
    assert.equal(options.anthropicVersion, '2023-06-01');
    return { url: 'https://fake-gateway.invalid/api', headers: {}, body };
  });
  const originalFetch = globalThis.fetch;
  mock.method(globalThis, 'fetch', (url, options) => String(url).includes('fake-gateway.invalid')
    ? Promise.resolve(new Response('data: event: message_start\n\ndata: data: {"type":"message_start","message":{"content":[]}}\n\ndata: event: message_stop\n\ndata: data: {"type":"message_stop"}\n\n', {
      status: 200, headers: { 'content-type': 'text/event-stream' },
    }))
    : originalFetch(url, options));

  delete require.cache[require.resolve('../lib/joycode-gateway-proxy')];
  const { startJoyCodeGatewayProxy } = require('../lib/joycode-gateway-proxy');
  const proxy = await startJoyCodeGatewayProxy();
  try {
    const response = await originalFetch(`${proxy.baseUrl}/messages`, {
      method: 'POST',
      headers: { 'x-api-key': proxy.apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'Claude-Opus-5-hq', messages: [{ role: 'user', content: 'hello' }], stream: true }),
    });
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.match(body, /event: message_start\ndata: \{"type":"message_start"/);
    assert.doesNotMatch(body, /data: data:|data: event:/);
  } finally {
    await proxy.close();
  }
});

for (const scenario of [
  { name: '流式嵌套 JSON cause', stream: true, status: 200, cause: JSON.stringify({ error: { message: 'ValidationException: context_management: Extra inputs are not permitted' } }) },
  { name: '非流式对象 cause', stream: false, status: 200, cause: { message: 'ValidationException: context_management: Extra inputs are not permitted' } },
  { name: 'HTTP 错误文本 cause', stream: true, status: 400, cause: 'ValidationException: context_management: Extra inputs are not permitted' },
]) {
  test(`JoyCode 网关保留原始错误和请求 ID：${scenario.name}`, async () => {
    const gateway = require('../lib/joycode-gateway');
    mock.method(gateway, 'createJoyCodeDesktopRequest', (body) => ({
      url: 'https://fake-gateway.invalid/api', headers: {}, body,
    }));
    const event = {
      error: { code: 400, message: '模型服务调用失败', cause: scenario.cause, status: 'FAILED_RESPONSE' },
      requestId: 'gateway-request-id', result: null,
    };
    const rawBody = scenario.stream && scenario.status === 200
      ? `data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n` : JSON.stringify(event);
    const originalFetch = globalThis.fetch;
    mock.method(globalThis, 'fetch', (url, options) => String(url).includes('fake-gateway.invalid')
      ? Promise.resolve(new Response(rawBody, { status: scenario.status })) : originalFetch(url, options));
    delete require.cache[require.resolve('../lib/joycode-gateway-proxy')];
    const { startJoyCodeGatewayProxy } = require('../lib/joycode-gateway-proxy');
    const failures = [];
    const proxy = await startJoyCodeGatewayProxy({ onError: (error) => failures.push(error) });
    try {
      const response = await originalFetch(`${proxy.baseUrl}/messages`, {
        method: 'POST', headers: { 'x-api-key': proxy.apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'Claude-Opus-5-hq', messages: [{ role: 'user', content: 'hello' }], stream: scenario.stream }),
      });
      assert.equal(response.status, scenario.status === 200 ? 502 : scenario.status);
      const body = await response.json();
      assert.equal(failures.length, 1);
      assert.deepEqual(failures[0].gatewayResponse, event);
      assert.match(failures[0].message, /ValidationException: context_management/);
      assert.match(failures[0].message, /gateway-request-id/);
      if (scenario.status === 200) assert.match(body.error.message, /ValidationException: context_management/);
      else assert.deepEqual(body, event);
    } finally {
      await proxy.close();
    }
  });
}
