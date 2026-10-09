'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildPinnedProjectDispatch,
  createConversationForGlobalTask,
  isGlobalConversation,
  isRoutableProjectDecision,
} = require('../lib/global-conversation');
const { TASK_TYPE } = require('../lib/task-types');

test('固定项目分发保留全局入口的预路由结果', () => {
  const project = { id: 'project-a', path: '/tmp/project-a' };
  const routedDecision = {
    project: { id: 'project-b', path: '/tmp/project-b' },
    projectId: 'project-b',
    taskType: TASK_TYPE.QUERY,
    isWrite: false,
    confidence: 0.9,
  };

  const dispatch = buildPinnedProjectDispatch(
    project,
    '查询项目状态',
    TASK_TYPE.CHAT,
    routedDecision,
  );

  assert.equal(dispatch.taskType, TASK_TYPE.QUERY);
  assert.equal(dispatch.isWrite, false);
  assert.equal(dispatch.reviewOnChanges, false);
  assert.equal(dispatch.confidence, 0.9);
  assert.equal(dispatch.project, project);
  assert.equal(dispatch.projectId, project.id);
});

test('固定项目分发在没有预路由结果时使用续接默认值', () => {
  const project = { id: 'project-a', path: '/tmp/project-a' };
  const dispatch = buildPinnedProjectDispatch(project, '继续处理', TASK_TYPE.QUERY);

  assert.equal(dispatch.taskType, TASK_TYPE.QUERY);
  assert.equal(dispatch.isWrite, true);
  assert.equal(dispatch.reviewOnChanges, true);
  assert.equal(dispatch.confidence, 1);
  assert.equal(dispatch.project, project);
  assert.equal(dispatch.projectId, project.id);
});

test('固定项目只读追问不继承上一轮写入意图', () => {
  const project = { id: 'project-a', path: '/tmp/project-a' };
  const dispatch = buildPinnedProjectDispatch(project, '解释页签实现', TASK_TYPE.CODE);

  assert.equal(dispatch.taskType, TASK_TYPE.CODE);
  assert.equal(dispatch.isWrite, false);
  assert.equal(dispatch.reviewOnChanges, true);
});

test('全局入口识别与项目路由判定', () => {
  assert.equal(isGlobalConversation({ globalEntry: true }), true);
  assert.equal(isGlobalConversation({}), false);
  assert.equal(isRoutableProjectDecision({
    intent: 'task',
    projectId: 'project-a',
    project: { id: 'project-a' },
    confidence: 0.9,
  }), true);
  assert.equal(isRoutableProjectDecision({
    intent: 'task',
    projectId: 'project-a',
    project: { id: 'project-a' },
    confidence: 0.6,
  }), true);
});

test('全局任务创建锁定所属项目的新会话', () => {
  let created = null;
  const store = {
    autoTitle: (message) => message,
    createConversation: (title, extra) => {
      created = { id: 'child-1', title, ...extra };
      return created;
    },
  };
  const entry = {
    id: 'global-1',
    globalEntry: true,
    engine: 'codex',
    model: 'gpt-test',
    effort: 'high',
    multiAgentMode: 'default',
    permissionMode: 'acceptEdits',
  };
  const decision = {
    intent: 'task',
    projectId: 'project-a',
    project: { id: 'project-a', path: '/tmp/project-a' },
    confidence: 0.9,
  };

  const conversation = createConversationForGlobalTask(
    store,
    entry,
    '修复项目问题',
    decision,
    () => ({ cwd: '/tmp/project-a' }),
    { engine: 'claude', model: 'sonnet', effort: 'medium' },
  );

  assert.equal(conversation.id, 'child-1');
  assert.equal(created.originConversationId, 'global-1');
  assert.equal(created.initialProjectId, 'project-a');
  assert.equal(created.initialWorkspace, 'main');
  assert.equal(created.initialWorkdir, '/tmp/project-a');
  assert.equal(created.engine, 'claude');
  assert.equal(created.model, 'sonnet');
  assert.equal(created.effort, 'medium');
  assert.equal(created.multiAgentMode, undefined);
  assert.equal(created.permissionMode, 'bypassPermissions');
});

test('AI 明确选择项目后即使低置信度也锁定项目会话', () => {
  let created = null;
  const store = {
    autoTitle: (message) => message,
    createConversation: (title, extra) => {
      created = { title, ...extra };
      return created;
    },
  };

  createConversationForGlobalTask(store, { id: 'global-1' }, '不明确任务', {
    intent: 'task',
    projectId: 'project-a',
    project: { id: 'project-a', path: '/tmp/project-a' },
    confidence: 0.4,
  }, () => ({ cwd: '/tmp/project-a' }));

  assert.equal(created.originConversationId, 'global-1');
  assert.equal(created.initialProjectId, 'project-a');
  assert.equal(created.initialWorkdir, '/tmp/project-a');
});
