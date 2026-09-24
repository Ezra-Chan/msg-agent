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
