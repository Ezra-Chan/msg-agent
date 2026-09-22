'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createCodexUsageTracker,
  callCodexAppServer,
  buildTurnOverrides,
  isActiveWriterError,
  resumeCodexThread,
  codexPlanToTodos,
} = require('../lib/codex-app-server');

test('App Server 使用引擎注入的 provider 配置同步器', async () => {
  const calls = [];
  const provider = { id: 'joycode-provider', baseUrl: 'http://localhost:8080/v1', apiKey: 'test-key' };
  await assert.rejects(callCodexAppServer('unused', '', {
    engine: 'joycode',
    provider,
    signal: AbortSignal.abort(),
    prepareProvider: (value, key) => {
      calls.push({ value, key });
      return { runtime: { args: [], env: {} } };
    },
  }), /aborted/);
  assert.deepEqual(calls, [{ value: provider, key: 'test-key' }]);
});

test('Codex 计划更新转换为会话待办清单', () => {
  assert.deepEqual(codexPlanToTodos([
    { step: '定位问题', status: 'completed' },
    { step: '修复代码', status: 'inProgress' },
    { step: '运行测试', status: 'pending' },
  ]), [
    { content: '定位问题', status: 'completed' },
    { content: '修复代码', status: 'in_progress' },
    { content: '运行测试', status: 'pending' },
  ]);
});

test('Codex App Server 通过 ultra 推理强度启用协同模式', () => {
  assert.deepEqual(buildTurnOverrides({ model: 'GPT-5.6-Sol-joybuilder', effort: 'max', multiAgentMode: 'ultra' }), {
    model: 'GPT-5.6-Sol-joybuilder',
    effort: 'ultra',
  });
});

test('Codex 会话存在活跃写入者时 fork 后继续执行', async () => {
  const calls = [];
  const request = async (method, params) => {
    calls.push({ method, params });
    if (method === 'thread/resume') throw new Error('thread old-thread already has an active writer');
    return { thread: { id: 'forked-thread' } };
  };
  const result = await resumeCodexThread(request, {
    sessionId: 'old-thread', cwd: '/tmp/project', modelProvider: 'gateway', model: 'gpt-test',
  });
  assert.deepEqual(result, { sessionId: 'forked-thread', forked: true });
  assert.deepEqual(calls.map((call) => call.method), ['thread/resume', 'thread/fork']);
  assert.equal(calls[1].params.cwd, '/tmp/project');
  assert.equal(isActiveWriterError(new Error('thread abc already has an active writer')), true);
});

test('Codex usage 累加当前 turn 的每次模型请求', () => {
  const tracker = createCodexUsageTracker();

  tracker.updateThread({
    last: {
      inputTokens: 110,
      cachedInputTokens: 80,
      cacheWriteInputTokens: 10,
      outputTokens: 20,
    },
    total: {
      inputTokens: 9999,
      cachedInputTokens: 8888,
      cacheWriteInputTokens: 777,
      outputTokens: 666,
    },
    modelContextWindow: 272000,
  });

  assert.deepEqual(tracker.usage(), {
    input_tokens: 20,
    output_tokens: 20,
    cache_creation_input_tokens: 10,
    cache_read_input_tokens: 80,
  });

  const firstResponse = {
    method: 'rawResponse/completed',
    params: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      responseId: 'response-1',
      tokenUsage: {
        inputTokens: 110,
        cachedInputTokens: 80,
        cacheWriteInputTokens: 10,
        outputTokens: 20,
      },
    },
  };
  const secondResponse = {
    method: 'rawResponse/completed',
    params: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      responseId: 'response-2',
      tokenUsage: {
        inputTokens: 200,
        cachedInputTokens: 150,
        cacheWriteInputTokens: 20,
        outputTokens: 30,
      },
    },
  };

  assert.equal(tracker.addResponse(firstResponse.params), true);
  assert.equal(tracker.addResponse(secondResponse.params), true);
  assert.equal(tracker.addResponse(secondResponse.params), false);
  tracker.updateThread({
    last: {
      inputTokens: 200,
      cachedInputTokens: 150,
      cacheWriteInputTokens: 20,
      outputTokens: 30,
    },
  });

  assert.deepEqual(tracker.usage(), {
    input_tokens: 50,
    output_tokens: 50,
    cache_creation_input_tokens: 30,
    cache_read_input_tokens: 230,
  });
  assert.deepEqual(tracker.contextUsage(), {
    input_tokens: 30,
    output_tokens: 30,
    cache_creation_input_tokens: 20,
    cache_read_input_tokens: 150,
  });
});

test('Codex usage 在无逐请求事件时回退最后一次请求', () => {
  const tracker = createCodexUsageTracker();

  const normalized = tracker.updateThread({
    last: {
      input_tokens: 90,
      cached_input_tokens: 60,
      cache_write_input_tokens: 20,
      output_tokens: 15,
    },
    model_context_window: 128000,
  });

  assert.equal(normalized.contextWindow, 128000);
  assert.deepEqual(tracker.usage(), {
    input_tokens: 10,
    output_tokens: 15,
    cache_creation_input_tokens: 20,
    cache_read_input_tokens: 60,
  });
});
