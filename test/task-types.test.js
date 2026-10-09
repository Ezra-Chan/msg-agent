'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { TASK_TYPE, resolveFollowUpTaskType, isProjectTurnWrite } = require('../lib/task-types');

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

test('项目续接仅依据本轮请求决定是否写入', () => {
  for (const message of [
    '为什么会重新核对分支', '请解释页签实现', '请看下是否要修复', '如何修改这段代码？',
    '检查一下当前分支', '请检查之前的改动', '给我看看实现方案',
    '现在是什么版本', '继续查询任务进度', '不要修改代码，只解释原因', '只读看一下提交历史',
    '修改建议有哪些？', '先别修复，只分析问题',
    '在一个会话里追加任务，为什么又会重新核对分支，然后问我是直接修改还是暂存改动',
    '告诉我这次修复改了什么', '为什么要提交并推送',
  ]) assert.equal(isProjectTurnWrite(message), false, message);

  for (const message of [
    '修复页签拖拽问题', '请修改项目代码', '提交并推送', '继续处理',
    '先看一下，有问题再修复', '请检查并修复这个问题', '不要改 A，但是修改 B',
    '查完后顺便更新测试', '为什么会报错，请修复',
  ]) assert.equal(isProjectTurnWrite(message), true, message);
});
