'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mock } = require('node:test');
const fs = require('node:fs');

test('JoyCode 本地鉴权代理不经过 Headroom 二次转发', () => {
  const dispatcher = fs.readFileSync('lib/dispatcher.js', 'utf8');
  assert.match(dispatcher, /config\.headroom\?\.enabled[\s\S]*?normalizedEngine !== ENGINE\.DEEPSEEK[\s\S]*?normalizedEngine !== ENGINE\.CODEBUDDY[\s\S]*?provider\?\.source !== MODEL_SOURCE\.JOYCODE_GATEWAY/);
});

function loadDispatcher({ callClaude, callCodex, acquire }) {
  const configModule = require('../app/config');
  const claudeModule = require('../lib/claude');
  const codexModule = require('../lib/codex');
  const headroomModule = require('../lib/headroom');

  mock.method(configModule, 'loadConfig', () => ({ headroom: { enabled: true } }));
  mock.method(claudeModule, 'callClaude', callClaude);
  if (callCodex) {
    mock.method(codexModule, 'callCodex', callCodex);
    mock.method(codexModule, 'callCodexSteerable', callCodex);
  }
  mock.method(headroomModule, 'acquire', acquire);
  delete require.cache[require.resolve('../lib/dispatcher')];
  return require('../lib/dispatcher');
}

test.afterEach(() => {
  mock.restoreAll();
  delete require.cache[require.resolve('../lib/dispatcher')];
});

test('Headroom 请求失败且尚未执行任务时自动直连重试', async () => {
  const providers = [];
  let discarded = 0;
  const { callEngine } = loadDispatcher({
    acquire: async () => ({
      baseUrl: 'http://127.0.0.1:8787',
      close: async () => {},
      discard: async () => { discarded += 1; },
    }),
    callClaude: async (prompt, options) => {
      providers.push(options.provider);
      if (options.provider) throw new Error('API Error: 502 Bad Gateway');
      return { result: 'direct ok', isError: false, usage: null };
    },
  });

  const result = await callEngine('claude', 'hello');

  assert.equal(result.result, 'direct ok');
  assert.equal(providers.length, 2);
  assert.equal(providers[0].baseUrl, 'http://127.0.0.1:8787');
  assert.equal(providers[1], null);
  assert.equal(discarded, 1);
});

test('Codex Headroom 降级直连时临时本地代理凭证使用进程环境认证', async () => {
  const configModule = require('../app/config');
  const codexModule = require('../lib/codex');
  const headroomModule = require('../lib/headroom');
  const config = {
    defaultEngine: 'codex',
    defaultModel: 'chat-model',
    modelProviders: [
      { id: 'chat-provider', label: 'Chat', baseUrl: 'https://example.com/v1', protocol: 'openai-chat' },
    ],
    modelCatalog: {
      codex: { replaceDefaults: true, models: [
        { value: 'chat-model', target: 'chat-model', provider: 'chat-provider', protocol: 'openai-chat' },
      ] },
    },
    headroom: { enabled: true },
  };
  const providers = [];
  let calls = 0;
  const run = async (_prompt, options) => {
    providers.push(options.provider);
    calls += 1;
    if (calls === 1) throw new Error('headroom unavailable');
    return { result: 'direct ok', isError: false, usage: null };
  };

  mock.method(configModule, 'loadConfig', () => config);
  mock.method(codexModule, 'callCodex', run);
  mock.method(codexModule, 'callCodexSteerable', run);
  mock.method(headroomModule, 'acquire', async () => ({
    baseUrl: 'http://127.0.0.1:8787/v1',
    close: async () => {},
    discard: async () => {},
  }));
  delete require.cache[require.resolve('../lib/dispatcher')];
  const { callEngine } = require('../lib/dispatcher');

  const result = await callEngine('codex', 'hello');

  assert.equal(result.result, 'direct ok');
  assert.equal(providers.length, 2);
  assert.equal(providers[0].baseUrl, 'http://127.0.0.1:8787/v1');
  assert.match(providers[1].baseUrl, /^http:\/\/127\.0\.0\.1:/);
  assert.equal(providers[1].ephemeralAuth, true);
});

test('Headroom 已产生工具调用时不直连重试，避免重复执行', async () => {
  let calls = 0;
  let discarded = 0;
  const { callEngine } = loadDispatcher({
    acquire: async () => ({
      baseUrl: 'http://127.0.0.1:8787',
      close: async () => {},
      discard: async () => { discarded += 1; },
    }),
    callClaude: async (prompt, options) => {
      calls += 1;
      options.onEvent?.({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'echo done' } }] },
      });
      throw new Error('API Error: 502 Bad Gateway');
    },
  });

  await assert.rejects(
    callEngine('claude', 'hello', { streamJson: true }),
    /502 Bad Gateway/,
  );
  assert.equal(calls, 1);
  assert.equal(discarded, 0);
});

test('Headroom 请求结束时原样透传 steer 清理状态', async () => {
  const steerStates = [];
  const send = () => {};
  const { callEngine } = loadDispatcher({
    acquire: async () => ({
      baseUrl: 'http://127.0.0.1:8787',
      close: async () => {},
      discard: async () => {},
    }),
    callClaude: async (prompt, options) => {
      options.onSteerReady(send);
      options.onSteerReady(null);
      return { result: 'ok', isError: false, usage: null };
    },
  });

  await callEngine('claude', 'hello', {
    onSteerReady: (steer) => steerStates.push(steer),
  });

  assert.equal(typeof steerStates[0], 'function');
  assert.notEqual(steerStates[0], send);
  assert.equal(steerStates[1], null);
});

test('Headroom 中 Codex 执行工具后遇到 429 会续接原会话重试', async () => {
  let calls = 0;
  let discarded = 0;
  const resumeSessionIds = [];
  const callCodex = async (prompt, options) => {
    calls += 1;
    resumeSessionIds.push(options.resumeSessionId || null);
    if (calls === 1) {
      options.onEvent?.({ type: 'system', kind: 'tool', label: '执行命令' });
      return {
        result: 'exceeded retry limit, last status: 429 Too Many Requests',
        isError: true,
        sessionId: 'thread-429',
      };
    }
    return { result: 'retry ok', isError: false, sessionId: 'thread-429', usage: null };
  };
  const { callEngine } = loadDispatcher({
    acquire: async () => ({
      baseUrl: 'http://127.0.0.1:8787',
      close: async () => {},
      discard: async () => { discarded += 1; },
    }),
    callClaude: async () => ({ result: '', isError: false, usage: null }),
    callCodex,
  });

  const result = await callEngine('codex', 'hello');

  assert.equal(result.result, 'retry ok');
  assert.equal(calls, 2);
  assert.deepEqual(resumeSessionIds, [null, 'thread-429']);
  assert.equal(discarded, 0);
});

test('Codex 遇到高负载流式断开时自动重试', async () => {
  let calls = 0;
  const statuses = [];
  const { callEngine } = loadDispatcher({
    acquire: async () => null,
    callClaude: async () => ({ result: 'unused', isError: false }),
    callCodex: async () => {
      calls += 1;
      if (calls === 1) {
        const error = new Error('stream disconnected before completion: The system is currently experiencing high demand and cannot process your request. Your request exceeds the maximum usage size allowed during peak load.');
        error.retryAfterMs = 1;
        throw error;
      }
      return { result: 'retry ok', isError: false, usage: null };
    },
  });

  const result = await callEngine('codex', 'hello', {
    onEvent: (event) => statuses.push(event.label || ''),
  });

  assert.equal(result.result, 'retry ok');
  assert.equal(calls, 2);
  assert.ok(statuses.some((label) => label.includes('临时请求错误')));
});
