'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeQuestions,
  createTaskState,
  continueTask,
  recordDecision,
  applyTaskResult,
  findPendingQuestion,
  buildTaskAnchor,
} = require('../lib/task-context');

test('任务状态保留原始需求、约束、补充和决策', () => {
  let state = createTaskState({
    id: 'task-1',
    requestMessageId: 'user-1',
    rawRequest: '实现会话恢复。必须保留原始需求，不要重复注入规则。',
    ts: 1,
  });
  state = continueTask(state, {
    id: 'task-1',
    requestMessageId: 'user-2',
    rawRequest: '优先修复拍板关联。',
    kind: 'request',
    ts: 2,
  });
  state = applyTaskResult(state, {
    status: 'needs_input',
    projectId: 'msg-agent',
    questions: [{ text: '是否继续？', options: ['是', '否'] }],
    messageId: 'agent-1',
    result: '等待确认',
    ts: 3,
  });
  state = recordDecision(state, {
    replyToMessageId: 'agent-1',
    questionId: state.openQuestions[0].id,
    question: state.openQuestions[0].text,
    answer: '是',
    ts: 4,
  });

  assert.equal(state.originalRequest, '实现会话恢复。必须保留原始需求，不要重复注入规则。');
  assert.equal(state.requests.length, 2);
  assert.deepEqual(state.constraints, ['必须保留原始需求，不要重复注入规则。', '优先修复拍板关联。']);
  assert.equal(state.decisions[0].answer, '是');
  assert.deepEqual(state.openQuestions, []);
  assert.match(buildTaskAnchor(state), /原始目标/);
  assert.match(buildTaskAnchor(state), /已确认决策/);
});

test('问题 ID 稳定且可按消息显式关联', () => {
  const questions = normalizeQuestions([{ text: '选择方案', options: ['A', 'B'] }], { messageId: 'agent-1' });
  const repeated = normalizeQuestions([{ text: '选择方案', options: ['A', 'B'] }], { messageId: 'agent-1' });
  assert.equal(questions[0].id, repeated[0].id);

  const target = findPendingQuestion([
    { id: 'agent-1', role: 'agent', status: 'needs_input', questions },
    { id: 'agent-2', role: 'agent', status: 'executed' },
  ], { replyToMessageId: 'agent-1' });
  assert.equal(target.message.id, 'agent-1');
  assert.equal(target.questions[0].id, questions[0].id);
});

test('可定位编排中暂停 worker 的问题', () => {
  const target = findPendingQuestion([{
    id: 'agent-orch',
    role: 'agent',
    status: 'awaiting_orchestration',
    orchestration: {
      workers: [{ subtaskId: '2', status: 'needs_input', questions: [{ text: '选哪个环境？' }] }],
    },
  }]);
  assert.equal(target.orchestration, true);
  assert.equal(target.worker.subtaskId, '2');
  assert.match(target.questions[0].id, /^agent-orch:2:/);
});

test('已经回答的问题不会再次被识别为待确认', () => {
  const questions = normalizeQuestions([{ text: '是否继续？' }], { messageId: 'agent-1' });
  const message = {
    id: 'agent-1',
    role: 'agent',
    status: 'needs_input',
    questions,
    resolvedQuestionIds: [questions[0].id],
    questionResolvedAt: 10,
  };
  assert.equal(findPendingQuestion([message], { replyToMessageId: 'agent-1' }), null);
});

test('未显式关联时不会误答更早的历史问题', () => {
  const target = findPendingQuestion([
    { id: 'agent-1', role: 'agent', status: 'needs_input', questions: [{ text: '旧问题' }] },
    { id: 'agent-2', role: 'agent', status: 'executed', result: '后续任务已完成' },
  ]);
  assert.equal(target, null);
});

test('纯命令记录不改变任务锚点', () => {
  const { rebuildTaskState } = require('../lib/task-context');
  const state = createTaskState({ id: 't1', requestMessageId: 'u1', rawRequest: '实现需求', ts: 1 });
  const rebuilt = rebuildTaskState(state, [
    { id: 'u1', role: 'user', text: '实现需求', ts: 1 },
    { id: 'u2', role: 'user', text: '完成目标', slashCommand: 'goal', commandOnly: true, ts: 2 },
  ]);
  assert.equal(rebuilt.originalRequest, '实现需求');
  assert.equal(rebuilt.requests.length, 1);
});
