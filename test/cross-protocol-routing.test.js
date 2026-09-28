'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mock } = require('node:test');

function configFor(engine, protocol) {
  const provider = {
    id: `${protocol}-provider`,
    label: protocol,
    baseUrl: `https://example.com/${protocol}`,
    protocol,
  };
  const profile = {
    value: engine === 'claude' ? '' : `${protocol}-model`,
    target: `${protocol}-model`,
    provider: provider.id,
    protocol,
  };
  return {
    defaultEngine: engine,
    defaultModel: profile.value,
    modelProviders: [provider],
    modelCatalog: {
      claude: { replaceDefaults: true, models: engine === 'claude' ? [profile] : [] },
      codex: { replaceDefaults: true, models: engine === 'codex' ? [profile] : [] },
      deepseek: { replaceDefaults: true, models: engine === 'deepseek' ? [profile] : [] },
    },
    headroom: { enabled: false },
    jdGateway: { autoFailover: true },
  };
}

function loadDispatcher(config, calls) {
  const configModule = require('../app/config');
  const claudeModule = require('../lib/claude');
  const codexModule = require('../lib/codex');
  const deepseekModule = require('../lib/deepseek');
  mock.method(configModule, 'loadConfig', () => config);
  mock.method(claudeModule, 'callClaude', async (_prompt, options) => {
    calls.push(options.provider);
    return { result: 'ok', isError: false };
  });
  mock.method(codexModule, 'callCodex', async (_prompt, options) => {
    calls.push(options.provider);
    return { result: 'ok', isError: false };
  });
  mock.method(codexModule, 'callCodexSteerable', async (_prompt, options) => {
    calls.push(options.provider);
    return { result: 'ok', isError: false };
  });
  mock.method(deepseekModule, 'callDeepSeek', async (_prompt, options) => {
    calls.push(options.provider);
    return { result: 'ok', isError: false };
  });
  delete require.cache[require.resolve('../lib/dispatcher')];
  return require('../lib/dispatcher');
}

test.afterEach(() => {
  mock.restoreAll();
  delete require.cache[require.resolve('../lib/dispatcher')];
});

test('Claude 自动把 OpenAI Responses Provider 转为 Anthropic Messages', async () => {
  const calls = [];
  const { callEngine } = loadDispatcher(configFor('claude', 'openai-responses'), calls);
  await callEngine('claude', 'hello');
  assert.equal(calls[0].protocol, 'anthropic');
  assert.match(calls[0].baseUrl, /^http:\/\/127\.0\.0\.1:/);
});

test('Codex 自动把 Anthropic Messages Provider 转为 OpenAI Responses', async () => {
  const calls = [];
  const { callEngine } = loadDispatcher(configFor('codex', 'anthropic'), calls);
  await callEngine('codex', 'hello');
  assert.equal(calls[0].protocol, 'openai-responses');
  assert.match(calls[0].baseUrl, /^http:\/\/127\.0\.0\.1:/);
});

test('JoyCode 网关通过真实代理链按所选模型路由且候选携带有效端口和密钥', async () => {
  const { buildJoyCodeGatewayCatalog } = require('../lib/joycode-gateway-config');
  const gateway = require('../lib/joycode-gateway');
  const catalog = await buildJoyCodeGatewayCatalog({ models: [
    { model: 'Kimi-K3-jcloud' }, { model: 'GPT-6 Sol' },
  ] });
  const upstream = [];
  mock.method(gateway, 'createJoyCodeDesktopRequest', (body, _id, protocol) => {
    upstream.push({ body, protocol });
    return { url: 'https://fake-gateway.invalid/api', headers: {}, body };
  });
  delete require.cache[require.resolve('../lib/joycode-gateway-proxy')];
  const globalFetch = globalThis.fetch;
  mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).includes('fake-gateway.invalid')) {
      const isChat = upstream.at(-1).protocol === 'chat';
      return new Response(isChat
        ? 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
        : 'data: {"type":"response.completed","response":{"status":"completed"}}\n\n',
      { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return globalFetch(url, init);
  });
  const config = {
    defaultEngine: 'codex',
    modelProviders: catalog.providers,
    modelCatalog: { codex: { replaceDefaults: true, models: catalog.models } },
    headroom: { enabled: false }, jdGateway: { autoFailover: true },
  };
  const configModule = require('../app/config');
  const codexModule = require('../lib/codex');
  mock.method(configModule, 'loadConfig', () => config);
  const captured = [];
  const run = async (_prompt, { provider, model }) => {
    const entry = provider.failoverCandidates[0];
    assert.equal(provider.codexConfig.ephemeralAuth, true);
    captured.push({ provider, entry });
    assert.match(entry.baseUrl, /^http:\/\/127\.0\.0\.1:(?!0\/)/);
    assert.ok(entry.apiKey, '候选必须携带本地代理密钥');
    const response = await globalFetch(`${provider.baseUrl}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${provider.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, input: 'hello', stream: true }),
    });
    assert.equal(response.status, 200, await response.text());
    return { result: 'ok', isError: false };
  };
  mock.method(codexModule, 'callCodex', run);
  mock.method(codexModule, 'callCodexSteerable', run);
  delete require.cache[require.resolve('../lib/dispatcher')];
  const { callEngine } = require('../lib/dispatcher');
  await callEngine('codex', 'hello', { model: catalog.models[0].value });
  await callEngine('codex', 'hello', { model: catalog.models[1].value });
  assert.deepEqual(upstream.map((request) => request.protocol), ['chat', 'responses']);
  for (const { provider, entry } of captured) {
    assert.match(entry.baseUrl, /^http:\/\/127\.0\.0\.1:(?!0\/)/);
    assert.equal(entry.apiKey.length > 0, true);
    assert.match(provider.baseUrl, /^http:\/\/127\.0\.0\.1:/);
  }
});

test('JoyCode 结构化输出请求使用 App Server，避免 exec 成功但无正文', async () => {
  const configModule = require('../app/config');
  const joycodeModule = require('../lib/joycode');
  const calls = [];
  mock.method(configModule, 'loadConfig', () => ({ headroom: { enabled: false } }));
  mock.method(joycodeModule, 'callJoycode', async () => {
    calls.push('exec');
    return { result: '', isError: false };
  });
  mock.method(joycodeModule, 'callJoycodeSteerable', async () => {
    calls.push('app-server');
    return { result: '{"ok":true}', isError: false };
  });
  delete require.cache[require.resolve('../lib/dispatcher')];
  const { callEngine } = require('../lib/dispatcher');

  const result = await callEngine('joycode', 'hello', { jsonOutput: true });

  assert.equal(result.result, '{"ok":true}');
  assert.deepEqual(calls, ['app-server']);
});

test('DSH 自动把 Anthropic Messages Provider 转为 OpenAI Chat', async () => {
  const calls = [];
  const { callEngine } = loadDispatcher(configFor('deepseek', 'anthropic'), calls);
  await callEngine('deepseek', 'hello');
  assert.equal(calls[0].protocol, 'openai-chat');
  assert.match(calls[0].baseUrl, /^http:\/\/127\.0\.0\.1:/);
});
