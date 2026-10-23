'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildConversationContext } = require('../lib/conversation-context');

test('对话兜底优先读取 agent 最终结果', () => {
  const context = buildConversationContext([
    { role: 'user', text: '原始需求' },
    { role: 'agent', text: '旧占位', liveText: '流式中间结果', result: '最终完成结果' },
  ]);
  assert.match(context, /原始需求/);
  assert.match(context, /最终完成结果/);
  assert.doesNotMatch(context, /流式中间结果/);
});

test('超出最近消息数量时仍保留首条用户需求', () => {
  const messages = [{ role: 'user', text: '不能丢失的最初目标' }];
  for (let index = 0; index < 8; index += 1) {
    messages.push({ role: index % 2 ? 'user' : 'agent', text: `后续消息 ${index}` });
  }
  const context = buildConversationContext(messages, { maxMessages: 3 });
  assert.match(context, /不能丢失的最初目标/);
  assert.match(context, /后续消息 7/);
});

test('纯斜杠命令记录不进入对话兜底上下文', () => {
  const context = buildConversationContext([
    { role: 'user', text: '原始需求' },
    { role: 'user', text: '已压缩当前会话上下文', slashCommand: 'compact', commandOnly: true },
    { role: 'agent', text: '完成结果' },
  ]);
  assert.match(context, /原始需求/);
  assert.match(context, /完成结果/);
  assert.doesNotMatch(context, /已压缩当前会话上下文/);
});
