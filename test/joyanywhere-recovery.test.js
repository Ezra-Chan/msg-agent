'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DELIVERY_RECOVERY_ACTION } = require('../lib/joyanywhere/constants');
const { inspectDeliveryRecovery } = require('../lib/joyanywhere/recovery');

const userMessage = { id: 'user-1', role: 'user', remoteDeliveryId: 'mobile-1', text: '继续' };

test('未写入产品会话的移动端消息可以安全重放', () => {
  assert.deepEqual(inspectDeliveryRecovery({ id: 'c1', messages: [] }, 'mobile-1'), {
    action: DELIVERY_RECOVERY_ACTION.REPLAY,
    reason: '消息尚未进入产品会话',
  });
});

test('只有用户消息时使用原 requestMessageId 继续派发', () => {
  const recovery = inspectDeliveryRecovery({ id: 'c1', messages: [userMessage] }, 'mobile-1');
  assert.equal(recovery.action, DELIVERY_RECOVERY_ACTION.RESUME);
  assert.equal(recovery.requestMessageId, 'user-1');
});

test('对应 Agent 消息已有终态时仅补写完成', () => {
  const recovery = inspectDeliveryRecovery({
    id: 'c1',
    messages: [
      userMessage,
      { id: 'agent-1', role: 'agent', requestMessageId: 'user-1', status: 'executed', result: '完成' },
    ],
  }, 'mobile-1');
  assert.equal(recovery.action, DELIVERY_RECOVERY_ACTION.COMPLETE);
  assert.equal(recovery.resultMessageId, 'agent-1');
});

test('运行中任务仅在已有 Agent session 时自动续接', () => {
  const resumable = inspectDeliveryRecovery({
    id: 'c1',
    activeTask: { requestMessageId: 'user-1', projectId: 'project-a', sessionId: 'session-1' },
    messages: [userMessage, { id: 'agent-1', role: 'agent', requestMessageId: 'user-1', status: 'running' }],
  }, 'mobile-1');
  assert.equal(resumable.action, DELIVERY_RECOVERY_ACTION.RESUME);

  const uncertain = inspectDeliveryRecovery({
    id: 'c1',
    activeTask: { requestMessageId: 'user-1', projectId: 'project-a' },
    messages: [userMessage, { id: 'agent-1', role: 'agent', requestMessageId: 'user-1', status: 'running' }],
  }, 'mobile-1');
  assert.equal(uncertain.action, DELIVERY_RECOVERY_ACTION.MANUAL);
  assert.match(uncertain.reason, /外部副作用/);
});
