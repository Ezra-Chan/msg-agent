'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { deepseekToClaudeEvent, mapUsage } = require('../lib/deepseek');
const { pipProgress } = require('../lib/deepseek-runtime');
const { ENGINE, normalizeEngine } = require('../lib/engines');

test('DeepSeek 是可归一化的第三引擎', () => {
  assert.equal(ENGINE.DEEPSEEK, 'deepseek');
  assert.equal(normalizeEngine('DeepSeek'), 'deepseek');
});

test('DeepSeek assistant 消息转换为统一事件', () => {
  const event = deepseekToClaudeEvent({
    type: 'notification',
    method: 'session.event',
    params: {
      sessionId: 'session-1',
      event: {
        seq: 7,
        type: 'assistant/message',
        data: {
          message: { id: 'message-1', content: [{ type: 'text', text: '完成' }, { type: 'reasoning', text: 'hidden' }] },
          usage: { inputTokens: 12, outputTokens: 3, cacheReadTokens: 2 },
        },
      },
    },
  }, 'session-1');

  assert.equal(event.type, 'assistant');
  assert.deepEqual(event.message.content, [{ type: 'text', text: '完成' }]);
  assert.deepEqual(event.message.usage, {
    input_tokens: 12,
    output_tokens: 3,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 2,
  });
});

test('DeepSeek 工具调用转换为统一 tool_use', () => {
  const event = deepseekToClaudeEvent({
    type: 'notification',
    method: 'session.event',
    params: {
      sessionId: 'session-1',
      event: {
        type: 'tool/call',
        data: { callId: 'call-1', name: 'bash', arguments: '{"command":"npm test"}' },
      },
    },
  }, 'session-1');

  assert.deepEqual(event.message.content[0], {
    type: 'tool_use',
    id: 'call-1',
    name: 'Bash',
    input: { command: 'npm test' },
  });
});

test('DeepSeek usage 使用现有 token 字段', () => {
  assert.deepEqual(mapUsage({ inputTokens: 10, outputTokens: 5, cacheWriteTokens: 4, cacheReadTokens: 3 }), {
    input_tokens: 10,
    output_tokens: 5,
    cache_creation_input_tokens: 4,
    cache_read_input_tokens: 3,
  });
});

test('DeepSeek pip 安装输出转换为递增进度', () => {
  assert.equal(pipProgress('Collecting deepseek-harness-sdk', 35), 40);
  assert.equal(pipProgress('Downloading runtime wheel', 40), 55);
  assert.equal(pipProgress('Installing collected packages', 55), 85);
  assert.equal(pipProgress('Successfully installed', 85), 95);
});
