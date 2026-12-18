'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mock } = require('node:test');

test('Codex 手动压缩通过统一链路启动 JoyCode 网关代理', async () => {
  const configModule = require('../app/config');
  const gatewayProxyModule = require('../lib/joycode-gateway-proxy');
  const codexModule = require('../lib/codex');
  const calls = [];
  let gatewayStarted = 0;

  mock.method(configModule, 'loadConfig', () => ({
    defaultEngine: 'codex',
    headroom: { enabled: false },
    jdGateway: { autoFailover: false },
    modelProviders: [{
      id: 'joycode_gateway',
      label: 'JoyCode 网关',
      baseUrl: 'http://127.0.0.1:0/v1',
      protocol: 'openai-responses',
      source: 'joycode-gateway',
    }],
    modelCatalog: {
      codex: {
        models: [{
          value: 'JD-DeepSeek-V4.1-Flash-1214-joycode',
          label: 'DeepSeek JoyCode',
          target: 'JD-DeepSeek-V4.1-Flash-1214',
          provider: 'joycode_gateway',
          providerIds: ['joycode_gateway'],
          source: 'joycode-gateway',
          protocol: 'openai-chat',
        }],
      },
    },
  }));
  mock.method(gatewayProxyModule, 'startJoyCodeGatewayProxy', async () => {
    gatewayStarted += 1;
    return {
      baseUrl: 'http://127.0.0.1:5555/v1',
      apiKey: 'local-proxy-token',
      close: async () => {},
    };
  });
  mock.method(codexModule, 'compactCodex', async (sessionId, options) => {
    calls.push({ sessionId, options });
    return { result: 'compacted', sessionId, isError: false, contextWindow: 950000 };
  });

  delete require.cache[require.resolve('../lib/dispatcher')];
  const { callEngine } = require('../lib/dispatcher');
  const result = await callEngine('codex', '', {
    cwd: '/tmp',
    model: 'JD-DeepSeek-V4.1-Flash-1214-joycode',
    compact: true,
    resumeSessionId: 'sess-compact',
    timeoutMs: 180000,
  });

  assert.equal(result.result, 'compacted');
  assert.equal(gatewayStarted, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sessionId, 'sess-compact');
  assert.match(calls[0].options.provider.baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  assert.notEqual(calls[0].options.provider.baseUrl, 'http://127.0.0.1:0/v1');
  assert.ok(calls[0].options.provider.apiKey);
  assert.equal(calls[0].options.model, 'JD-DeepSeek-V4.1-Flash-1214');
});
