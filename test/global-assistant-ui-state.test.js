'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('普通收件箱包含需求会话，排除全局助理和 selfDev 会话', async () => {
  const { isInboxConversation } = await import('../app/renderer/src/utils/conversationListState.mjs');
  assert.equal(isInboxConversation({ id: 'project-1' }), true);
  assert.equal(isInboxConversation({ id: 'requirement-conv', requirementId: 'req-1' }), true);
  assert.equal(isInboxConversation({ id: 'global-1', globalEntry: true }), false);
  assert.equal(isInboxConversation({ id: 'self-1', selfDev: true }), false);
});

test('全局助理按钮与会话卡片使用同一 liveProgress 运行态', async () => {
  const { isGlobalAssistantProcessing } = await import('../app/renderer/src/utils/conversationListState.mjs');
  const base = {
    conversations: [{ id: 'global-1', globalEntry: true }],
    currentConversation: null,
    runningByConv: {},
    pendingByConv: {},
  };

  assert.equal(isGlobalAssistantProcessing({
    ...base,
    liveProgress: { task1: { convId: 'global-1' } },
  }), true);
  assert.equal(isGlobalAssistantProcessing({
    ...base,
    liveProgress: { task1: { convId: 'project-1' } },
  }), false);
  assert.equal(isGlobalAssistantProcessing({
    ...base,
    pendingByConv: { 'global-1': 'queue-1' },
    liveProgress: {},
  }), true);
});
