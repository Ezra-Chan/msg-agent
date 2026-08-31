'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {
  fetchWithProviderFailover,
  isQuotaExhaustedResponse,
} = require('../lib/provider-failover');
const { startResponsesCompatibilityProxy } = require('../lib/responses-chat-proxy');

test('识别模型配额耗尽响应', async () => {
  const response = new Response(JSON.stringify({ message: 'API Key请求当前模型配额已用尽' }), {
    status: 429,
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(await isQuotaExhaustedResponse(response), true);
});

test('配额耗尽时按顺序切换下一个 API Key', async () => {
  const usedKeys = [];
  const provider = {
    baseUrl: 'https://gateway.example.com/v1',
    autoFailover: true,
    failoverCandidates: [
      { baseUrl: 'https://gateway.example.com/v1', apiKey: 'first-key' },
      { baseUrl: 'https://gateway.example.com/v1', apiKey: 'second-key' },
    ],
  };
  const response = await fetchWithProviderFailover(provider, '', async (_candidate, apiKey) => {
    usedKeys.push(apiKey);
    return apiKey === 'first-key'
      ? new Response(JSON.stringify({ message: 'API Key请求当前模型配额已用尽' }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      })
      : new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
  });

  assert.deepEqual(usedKeys, ['first-key', 'second-key']);
  assert.equal(response.status, 200);
});

test('切换成功后后续请求优先复用可用 API Key', async () => {
  const usedKeys = [];
  const provider = {
    baseUrl: 'https://gateway.example.com/v1',
    autoFailover: true,
    failoverCandidates: [
      { baseUrl: 'https://gateway.example.com/v1', apiKey: 'first-key' },
      { baseUrl: 'https://gateway.example.com/v1', apiKey: 'second-key' },
    ],
  };
  const request = async (_candidate, apiKey) => {
    usedKeys.push(apiKey);
    return apiKey === 'first-key'
      ? new Response(JSON.stringify({ message: 'API Key请求当前模型配额已用尽' }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      })
      : new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
  };

  await fetchWithProviderFailover(provider, '', request);
  await fetchWithProviderFailover(provider, '', request);

  assert.deepEqual(usedKeys, ['first-key', 'second-key', 'second-key']);
});

test('关闭自动切换后保留首个 API Key 的失败响应', async () => {
  let attempts = 0;
  const response = await fetchWithProviderFailover({
    baseUrl: 'https://gateway.example.com/v1',
    autoFailover: false,
    failoverCandidates: [
      { baseUrl: 'https://gateway.example.com/v1', apiKey: 'first-key' },
      { baseUrl: 'https://gateway.example.com/v1', apiKey: 'second-key' },
    ],
  }, '', async () => {
    attempts += 1;
    return new Response(JSON.stringify({ message: 'API Key请求当前模型配额已用尽' }), {
      status: 429,
      headers: { 'content-type': 'application/json' },
    });
  });

  assert.equal(attempts, 1);
  assert.equal(response.status, 429);
});

test('Responses 代理在配额耗尽时使用备用 API Key 完成原请求', async () => {
  const authorizations = [];
  const upstream = http.createServer((request, response) => {
    authorizations.push(request.headers.authorization);
    if (request.headers.authorization === 'Bearer first-key') {
      response.writeHead(429, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ message: 'API Key请求当前模型配额已用尽' }));
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ id: 'response_ok', output: [] }));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamBaseUrl = `http://127.0.0.1:${upstream.address().port}`;
  const proxy = await startResponsesCompatibilityProxy({
    baseUrl: upstreamBaseUrl,
    autoFailover: true,
    failoverCandidates: [
      { baseUrl: upstreamBaseUrl, apiKey: 'first-key' },
      { baseUrl: upstreamBaseUrl, apiKey: 'second-key' },
    ],
  }, 'first-key');

  try {
    const response = await fetch(`${proxy.baseUrl}/responses`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${proxy.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'test-model', input: 'hello' }),
    });
    assert.equal(response.status, 200);
    const secondResponse = await fetch(`${proxy.baseUrl}/responses`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${proxy.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'test-model', input: 'hello again' }),
    });
    assert.equal(secondResponse.status, 200);
    assert.deepEqual(authorizations, ['Bearer first-key', 'Bearer second-key', 'Bearer second-key']);
  } finally {
    await proxy.close();
    await new Promise((resolve) => upstream.close(resolve));
  }
});
