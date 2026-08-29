'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createCodexUsageTracker, buildTurnOverrides } = require('../lib/codex-app-server');

test('Codex App Server 通过 ultra 推理强度启用协同模式', () => {
  assert.deepEqual(buildTurnOverrides({ model: 'GPT-5.6-Sol-joybuilder', effort: 'max', multiAgentMode: 'ultra' }), {
    model: 'GPT-5.6-Sol-joybuilder',
    effort: 'ultra',
  });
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
