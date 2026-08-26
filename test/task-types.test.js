'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { TASK_TYPE, resolveFollowUpTaskType } = require('../lib/task-types');

test('同项目后续消息继承上一条代码任务类型', () => {
  const lastAgentMessage = {
    role: 'agent',
    status: 'executed',
    decision: { taskType: TASK_TYPE.CODE },
  };

  assert.equal(resolveFollowUpTaskType(lastAgentMessage), TASK_TYPE.CODE);
});

test('拍板续跑继续继承待确认消息的任务类型', () => {
  const lastAgentMessage = {
    role: 'agent',
    status: 'needs_input',
    decision: { taskType: TASK_TYPE.CODE },
  };

  assert.equal(resolveFollowUpTaskType(lastAgentMessage), TASK_TYPE.CODE);
});

test('缺少历史任务类型时按聊天处理', () => {
  assert.equal(resolveFollowUpTaskType(null), TASK_TYPE.CHAT);
  assert.equal(resolveFollowUpTaskType({ role: 'agent', decision: {} }), TASK_TYPE.CHAT);
});
