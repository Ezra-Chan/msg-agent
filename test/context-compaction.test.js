'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildCompactionPrompt,
  estimateCompactedTokens,
  normalizeCompactionSummary,
  selectCompactionSource,
} = require('../lib/context-compaction');
const { buildConversationContext } = require('../lib/conversation-context');

function conversation(count = 10) {
  return Array.from({ length: count }, (_, index) => ({
    id: `m${index + 1}`,
    role: index % 2 === 0 ? 'user' : 'agent',
    text: `消息 ${index + 1}`,
  }));
}

test('DSH 压缩按字符预算保留最近历史，只压更早且未摘要过的消息', () => {
  const source = selectCompactionSource(conversation(10), { retainChars: 0 });
  assert.equal(source.count, 9);
  assert.equal(source.throughMessageId, 'm9');
  assert.match(source.transcript, /消息 1/);
  assert.match(source.transcript, /消息 9/);
  assert.doesNotMatch(source.transcript, /消息 10/);
});

test('DSH 再次压缩跳过已覆盖消息，并合并 coveredMessageIds', () => {
  const source = selectCompactionSource(conversation(10), {
    retainChars: 0,
    coveredMessageIds: ['m1', 'm2', 'm3', 'm4', 'm5'],
  });
  assert.equal(source.count, 4);
  assert.equal(source.throughMessageId, 'm9');
  assert.deepEqual(source.coveredMessageIds, ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9']);
  assert.match(source.transcript, /消息 6/);
  assert.doesNotMatch(source.transcript, /消息 5/);
});

test('DSH 压缩跳过纯命令记录，且没有可压缩历史时返回空', () => {
  const messages = [
    ...conversation(6),
    { id: 'm7', role: 'user', text: '已压缩当前会话上下文', commandOnly: true, slashCommand: 'compact' },
  ];
  const source = selectCompactionSource(messages, { retainChars: 0 });
  assert.equal(source.count, 5);
  assert.doesNotMatch(source.transcript, /已压缩当前会话上下文/);
  assert.equal(selectCompactionSource(conversation(3)), null);
});

test('DSH 压缩预算不够时不截断消息，只推进到完整纳入的消息', () => {
  const source = selectCompactionSource([
    { id: 'm1', role: 'user', text: '第一条' },
    { id: 'm2', role: 'agent', text: 'b'.repeat(1000) },
    { id: 'm3', role: 'agent', text: '最近回复' },
  ], { retainChars: 0, maxChars: 200 });
  assert.equal(source.count, 1);
  assert.equal(source.throughMessageId, 'm1');
  assert.deepEqual(source.coveredMessageIds, ['m1']);
  assert.match(source.transcript, /第一条/);
  assert.doesNotMatch(source.transcript, /b{10}/);
});

test('DSH 压缩遇到单条超预算消息时宁可不动，也不丢消息尾部', () => {
  const source = selectCompactionSource([
    { id: 'm1', role: 'user', text: 'a'.repeat(1000) },
    { id: 'm2', role: 'agent', text: '最近回复' },
  ], { retainChars: 0, maxChars: 100 });
  assert.equal(source, null);
});

test('DSH 压缩提示词带上已有摘要和最新历史，并明确禁止调用工具', () => {
  const prompt = buildCompactionPrompt({
    previousSummary: '之前已经完成登录改造',
    transcript: '用户：继续做退出登录',
  });
  assert.match(prompt, /之前已经完成登录改造/);
  assert.match(prompt, /继续做退出登录/);
  assert.match(prompt, /严禁调用任何工具/);
  assert.match(prompt, /应用层摘要/);
});

test('DSH 摘要去掉代码块和“摘要：”前缀', () => {
  assert.equal(normalizeCompactionSummary('```\n摘要：完成登录改造\n```'), '完成登录改造');
  assert.equal(normalizeCompactionSummary('   '), '');
});

test('压缩后按最终上下文估算 token，不再发探针', () => {
  assert.ok(estimateCompactedTokens('a'.repeat(4000)) > 1000);
  assert.ok(estimateCompactedTokens('') >= 1);
});

test('使用摘要后只带摘要和未被 coveredMessageIds 覆盖的消息', () => {
  const context = buildConversationContext(conversation(6), {
    compaction: {
      summary: '前三条的摘要',
      throughMessageId: 'm3',
      coveredMessageIds: ['m1', 'm2', 'm3'],
    },
  });
  assert.match(context, /【此前对话摘要】\n前三条的摘要/);
  assert.match(context, /消息 4/);
  assert.match(context, /消息 6/);
  assert.doesNotMatch(context, /消息 1/);
  assert.doesNotMatch(context, /消息 3/);
});

test('coveredMessageIds 精确排除，不按位置误伤被移动的消息', () => {
  const context = buildConversationContext(conversation(6), {
    compaction: {
      summary: '旧摘要',
      throughMessageId: 'm5',
      coveredMessageIds: ['m1', 'm3', 'm5'],
    },
  });
  assert.match(context, /旧摘要/);
  assert.match(context, /消息 2/);
  assert.match(context, /消息 4/);
  assert.match(context, /消息 6/);
  assert.doesNotMatch(context, /消息 1/);
  assert.doesNotMatch(context, /消息 3/);
  assert.doesNotMatch(context, /消息 5/);
});

test('旧压缩记录的截断点不在切片里时不拼摘要，避免摘要和全量历史重复', () => {
  const context = buildConversationContext(conversation(4), {
    compaction: { summary: '旧摘要', throughMessageId: 'm-not-in-slice' },
  });
  assert.doesNotMatch(context, /此前对话摘要/);
  assert.match(context, /消息 1/);
  assert.match(context, /消息 4/);
});

test('review 压缩点之前的老消息时保留切片原文，不拿摘要顶替', () => {
  const context = buildConversationContext(conversation(2), {
    compaction: {
      summary: '覆盖前五条的摘要',
      throughMessageId: 'm5',
      coveredMessageIds: ['m1', 'm2', 'm3', 'm4', 'm5'],
    },
  });
  assert.doesNotMatch(context, /此前对话摘要/);
  assert.match(context, /消息 1/);
  assert.match(context, /消息 2/);
});
