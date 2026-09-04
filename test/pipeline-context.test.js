'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { mock } = require('node:test');
const { CONTEXT_MODE } = require('../lib/session-context');

const temporaryDirectories = [];

function temporaryDirectory() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-pipeline-context-'));
  temporaryDirectories.push(directory);
  return directory;
}

function loadPipeline(dispatchImpl) {
  const dispatcherModule = require('../lib/dispatcher');
  const resultsModule = require('../lib/results');
  const loggerModule = require('../lib/logger');
  mock.method(dispatcherModule, 'dispatch', dispatchImpl);
  mock.method(resultsModule, 'saveResult', () => null);
  mock.method(loggerModule, 'audit', () => {});
  delete require.cache[require.resolve('../lib/pipeline')];
  return require('../lib/pipeline');
}

function successfulDispatch(directory, overrides = {}) {
  return {
    projectId: 'project-a',
    cwd: directory,
    isBackup: false,
    output: '恢复后执行完成',
    sessionId: 'session-new',
    isError: false,
    permissionMode: 'default',
    prepSteps: [],
    hasCodegraph: false,
    contextTokens: 20,
    contextWindow: 200000,
    durationMs: 10,
    tokensUsed: 30,
    tokenBreakdown: null,
    contextState: { policyVersion: 'policy-new' },
    contextMode: CONTEXT_MODE.REHYDRATE,
    ...overrides,
  };
}

test.afterEach(() => {
  mock.restoreAll();
  delete require.cache[require.resolve('../lib/pipeline')];
  while (temporaryDirectories.length) fs.rmSync(temporaryDirectories.pop(), { recursive: true, force: true });
});

test('resume 返回失效错误时自动新建 session 并注入 Recovery 上下文', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  const { processMessage } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    if (calls.length === 1) {
      return successfulDispatch(directory, {
        output: '找不到可续接的会话(可能已过期)',
        sessionId: 'session-old',
        isError: true,
        contextMode: CONTEXT_MODE.RESUME,
      });
    }
    return successfulDispatch(directory);
  });
  const contextEvents = [];

  const result = await processMessage('继续完成任务', {
    execute: true,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'query',
      isWrite: false,
    },
    resumeSessionId: 'session-old',
    lockedWorkdir: directory,
    sessionContext: { policyVersion: 'policy-old' },
    contextMode: CONTEXT_MODE.RESUME,
    conversationContext: '最近对话',
    recoveryContext: '完整 Recovery 包',
    taskContext: '任务状态锚点',
    onStage: (stage, detail) => {
      if (stage === 'context') contextEvents.push(detail);
    },
  });

  assert.equal(result.status, 'executed');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.resumeSessionId, 'session-old');
  assert.equal(calls[1].options.resumeSessionId, null);
  assert.equal(calls[1].options.contextMode, CONTEXT_MODE.REHYDRATE);
  assert.equal(calls[1].options.sessionContext, null);
  assert.equal(calls[1].options.conversationContext, '完整 Recovery 包');
  assert.ok(contextEvents.some((event) => event.reason === 'resume_unavailable'));
});

test('编排 worker 拍板后续接原 session 并只把答案作为本轮消息', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  const workerPatches = [];
  const ensureBuiltInBrowser = () => {};
  const { runOrchestration } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    return successfulDispatch(directory, {
      output: '已按方案 A 完成',
      sessionId: 'worker-session',
      contextMode: CONTEXT_MODE.RESUME,
    });
  });
  const orchestration = {
    projectId: 'project-a',
    project: { id: 'project-a', path: directory },
    background: '实现上下文恢复',
    review: false,
    subtasks: [{
      id: 'worker-1',
      title: '修复恢复链路',
      goal: '续接后继续执行',
      isWrite: false,
      requirements: ['不要重复执行已完成步骤'],
      acceptance: [],
    }],
    workers: [{
      subtaskId: 'worker-1',
      status: 'needs_input',
      questions: [{ id: 'question-1', text: '选择哪个方案？' }],
      sessionId: 'worker-session',
      workdir: directory,
      engine: 'claude',
      contextState: { policyVersion: 'policy-current' },
      checkpoint: '已完成前置分析',
    }],
  };

  const result = await runOrchestration(orchestration, {
    resumeFrom: 0,
    resumeAnswer: '方案 A',
    engine: 'claude',
    allowWrite: true,
    taskContext: '任务状态锚点',
    ensureBuiltInBrowser,
    onWorker: (subtaskId, patch) => workerPatches.push({ subtaskId, patch }),
  });

  assert.equal(result.status, 'done');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.resumeSessionId, 'worker-session');
  assert.equal(calls[0].options.workdir, directory);
  assert.equal(calls[0].options.ensureBuiltInBrowser, ensureBuiltInBrowser);
  assert.match(calls[0].decision.taskDescription, /【回答】\n方案 A/);
  assert.doesNotMatch(calls[0].decision.taskDescription, /【整体背景】/);
  assert.ok(workerPatches.some(({ patch }) => patch.status === 'done'));
});

test('独立轻量验收向 reviewer 透传内置浏览器打开能力', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  const ensureBuiltInBrowser = () => {};
  const { runLightReview } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    return successfulDispatch(directory, { output: 'VERDICT: PASS' });
  });

  const review = await runLightReview({
    message: '验证页面交互',
    taskDescription: '使用浏览器验证页面',
    result: '功能已完成',
    project: { id: 'project-a', path: directory },
    projectId: 'project-a',
    engine: 'claude',
    ensureBuiltInBrowser,
  });

  assert.equal(review.passed, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.ensureBuiltInBrowser, ensureBuiltInBrowser);
});

test('编排执行与编排 reviewer 都透传内置浏览器打开能力', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  const ensureBuiltInBrowser = () => {};
  const { runOrchestration } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    const output = decision.taskType === 'review' ? 'VERDICT: PASS' : '页面功能已完成';
    return successfulDispatch(directory, { output });
  });

  const result = await runOrchestration({
    projectId: 'project-a',
    project: { id: 'project-a', path: directory },
    background: '完成页面并用浏览器验证',
    review: true,
    subtasks: [{
      id: 'worker-1',
      title: '完成页面验证',
      goal: '实现并验证主要交互',
      isWrite: true,
      requirements: [],
      acceptance: ['页面交互正常'],
    }],
    workers: [],
  }, {
    engine: 'claude',
    allowWrite: true,
    ensureBuiltInBrowser,
  });

  assert.equal(result.status, 'done');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.ensureBuiltInBrowser, ensureBuiltInBrowser);
  assert.equal(calls[1].options.ensureBuiltInBrowser, ensureBuiltInBrowser);
});

test('自动轻量验收向 reviewer 透传内置浏览器打开能力', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  const ensureBuiltInBrowser = () => {};
  const { processMessage } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    const output = decision.taskType === 'review' ? 'VERDICT: PASS' : '功能已完成';
    return successfulDispatch(directory, { output });
  });

  const result = await processMessage('修复并验证页面', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'code',
      taskDescription: '修复并验证页面',
      isWrite: true,
    },
    ensureBuiltInBrowser,
  });

  assert.equal(result.status, 'executed');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.ensureBuiltInBrowser, ensureBuiltInBrowser);
});
