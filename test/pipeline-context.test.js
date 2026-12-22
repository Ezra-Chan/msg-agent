'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert/strict');
const { mock } = require('node:test');
const { CONTEXT_MODE } = require('../lib/session-context');
const { setBuiltInBrowserMcpConnection } = require('../lib/browser-mcp-config');
const { buildPinnedProjectDispatch } = require('../lib/global-conversation');
const { resolveFollowUpTaskType, TASK_TYPE } = require('../lib/task-types');
const { PERMISSION_MODE } = require('../lib/permissions');
const { GLOBAL_ASSISTANT_SERVER } = require('../lib/global-assistant-tools');
const { createScheduler } = require('../lib/scheduler');
const TASK_STAGE = Object.freeze(require('../lib/task-stages.json'));

const temporaryDirectories = [];

function temporaryDirectory() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-pipeline-context-'));
  temporaryDirectories.push(directory);
  return directory;
}

function temporaryGitRepository() {
  const directory = temporaryDirectory();
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: directory, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q');
  git('config', 'user.name', 'Msg Agent Test');
  git('config', 'user.email', 'test@example.com');
  fs.writeFileSync(path.join(directory, 'sample.txt'), '初始内容\n');
  git('add', 'sample.txt');
  git('commit', '-qm', 'initial');
  return { directory, git };
}

function loadPipeline(dispatchImpl) {
  const dispatcherModule = require('../lib/dispatcher');
  const loggerModule = require('../lib/logger');
  mock.method(dispatcherModule, 'dispatch', dispatchImpl);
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

test('需求任务从实现到自动验收持有同一目录锁，排队任务不能插入', { timeout: 5000 }, async () => {
  const directory = temporaryDirectory();
  const project = { id: 'project-a', path: directory, requirement: { id: 'requirement-a' } };
  const scheduler = createScheduler({ maxConcurrent: 2 });
  const calls = [];
  let queued;
  let queuedGranted = false;
  const { processMessage } = loadPipeline(async (decision, options) => {
    calls.push(decision.taskType);
    assert.equal(options.workdir, directory);
    assert.equal(scheduler.status().running, 1);
    if (calls.length === 1) {
      queued = scheduler.acquire(project).then((lease) => { queuedGranted = true; return lease; });
    }
    assert.equal(queuedGranted, false);
    return successfulDispatch(directory, { output: decision.taskType === 'review' ? 'VERDICT: PASS' : '功能已完成' });
  });
  const result = await processMessage('完成需求', {
    execute: true, autoReview: true, scheduler,
    directDispatch: { project, projectId: project.id, taskType: 'code', isWrite: true },
  });
  assert.equal(result.review?.status, 'passed');
  assert.deepEqual(calls, ['code', 'review']);
  (await queued).release();
  assert.equal(scheduler.status().running, 0);
});

test('需求编排及其验收复用外层锁，不会再次排队导致死锁', { timeout: 5000 }, async () => {
  const directory = temporaryDirectory();
  const scheduler = createScheduler({ maxConcurrent: 1 });
  const calls = [];
  const { runOrchestration } = loadPipeline(async (decision, options) => {
    assert.equal(scheduler.status().running, 1);
    assert.equal(scheduler.status().waiting, 0);
    assert.equal(options.workdir, directory);
    calls.push(decision.taskType);
    return successfulDispatch(directory, { output: decision.taskType === 'review' ? 'VERDICT: PASS' : '功能已完成' });
  });
  const result = await runOrchestration({
    projectId: 'project-a', project: { id: 'project-a', path: directory, requirement: { id: 'requirement-a' } },
    background: '实现需求', review: true, workers: [],
    subtasks: [{ id: 'worker-a', title: '实现', goal: '完成功能', isWrite: true, requirements: [], acceptance: ['功能正常'] }],
  }, { scheduler, allowWrite: true });
  assert.equal(result.status, 'done');
  assert.equal(calls.length, 2);
  assert.equal(scheduler.status().running, 0);
});

test('需求续接拒绝其他目录的旧 session，旧入口也不能续接已绑定的目录', async () => {
  const directory = temporaryDirectory();
  const otherDirectory = temporaryDirectory();
  const scheduler = createScheduler({ isReservedDir: (cwd) => cwd === directory });
  const calls = [];
  const { processMessage } = loadPipeline(async (decision, options) => {
    calls.push(options);
    return successfulDispatch(directory);
  });
  mock.method(require('../lib/memory'), 'appendMemory', () => {});
  const project = { id: 'project-a', path: directory, requirement: { id: 'requirement-a' } };
  const result = await processMessage('继续', {
    execute: true, scheduler,
    directDispatch: { project, projectId: project.id, taskType: 'query', isWrite: false },
    resumeSessionId: 'session-other', lockedWorkdir: otherDirectory,
  });
  assert.equal(result.status, 'executed');
  assert.equal(calls[0].resumeSessionId, null);
  assert.equal(calls[0].workdir, directory);
  const legacy = await processMessage('继续旧会话', {
    execute: true, scheduler,
    directDispatch: { project: { id: project.id, path: otherDirectory }, projectId: project.id, taskType: 'query', isWrite: false },
    resumeSessionId: 'session-legacy', lockedWorkdir: directory,
  });
  assert.equal(legacy.status, 'dispatch_error');
  assert.match(legacy.reason, /已绑定需求/);
  assert.equal(calls.length, 1);
});

test('任务保留本地截图标记，不再生成 HTML 归档或效果文档链接', async () => {
  const directory = temporaryDirectory();
  const screenshot = path.join(directory, 'result.png');
  fs.writeFileSync(screenshot, 'screenshot');
  const output = `已完成验证\n[[SCREENSHOT:${screenshot}]]`;
  const { processMessage } = loadPipeline(async () => successfulDispatch(directory, { output }));
  const stages = [];
  const result = await processMessage('查看效果截图', {
    execute: true,
    allowWrite: true,
    directDispatch: { project: { id: 'project-a', path: directory }, projectId: 'project-a', taskType: 'query', isWrite: false },
    onStage: (stage, detail) => stages.push({ stage, detail }),
  });
  assert.equal(result.status, 'executed');
  assert.equal(result.result, output);
  assert.ok(fs.existsSync(screenshot));
  assert.ok(!Object.hasOwn(result, 'file'));
  assert.ok(!Object.hasOwn(result, 'docLink'));
  assert.ok(!JSON.stringify(stages).includes('归档'));
});

test('模型返回空内容时不标记完成或发起轻量验收', async () => {
  const directory = temporaryDirectory();
  const stages = [];
  let dispatchCount = 0;
  const { processMessage } = loadPipeline(async () => {
    dispatchCount += 1;
    return successfulDispatch(directory, { output: '', tokensUsed: 0 });
  });

  const result = await processMessage('现在是什么版本', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'code',
      isWrite: true,
    },
    onStage: (stage) => stages.push(stage),
  });

  assert.equal(result.status, 'dispatch_error');
  assert.match(result.reason, /未返回执行结果/);
  assert.equal(dispatchCount, 1);
  assert.ok(!stages.includes('reviewing'));
  assert.ok(!stages.includes('executed'));
});

test('不同引擎进入同一目录不排队，pipeline 按引擎申请工作区锁', { timeout: 5000 }, async () => {
  const directory = temporaryDirectory();
  const project = { id: 'project-a', path: directory };
  const scheduler = createScheduler({ maxConcurrent: 2 });
  const claude = await scheduler.acquire(project, { exactDir: directory, engine: 'claude' });
  let dispatchedEngine = null;
  const { processMessage } = loadPipeline(async (decision, options) => {
    dispatchedEngine = options.engine;
    return successfulDispatch(directory);
  });
  const stages = [];
  const result = await processMessage('用另一个引擎执行', {
    execute: true,
    allowWrite: true,
    directDispatch: { project, projectId: project.id, taskType: TASK_TYPE.QUERY, isWrite: false },
    fixedWorkdir: directory,
    scheduler,
    engine: 'codex',
    onStage: (stage) => stages.push(stage),
  });
  assert.equal(result.status, 'executed');
  assert.equal(dispatchedEngine, 'codex');
  assert.equal(scheduler.status().running, 1);
  assert.equal(scheduler.status().waiting, 0);
  assert.ok(!stages.includes('aborted'));
  claude.release();
  assert.equal(scheduler.status().running, 0);
});

test('不同引擎进入同一需求工作区也不排队', { timeout: 5000 }, async () => {
  const directory = temporaryDirectory();
  const requirement = { id: 'requirement-a' };
  const project = { id: 'project-a', path: directory, requirement };
  const scheduler = createScheduler({ maxConcurrent: 2 });
  const claude = await scheduler.acquire(project, { exactDir: directory, engine: 'claude' });
  let dispatchedEngine = null;
  let runningDuringDispatch = 0;
  const { processMessage } = loadPipeline(async (decision, options) => {
    dispatchedEngine = options.engine;
    runningDuringDispatch = scheduler.status().running;
    return successfulDispatch(directory);
  });
  const result = await processMessage('用另一个引擎完成需求', {
    execute: true,
    allowWrite: true,
    directDispatch: { project, projectId: project.id, taskType: TASK_TYPE.QUERY, isWrite: false },
    scheduler,
    engine: 'codex',
  });
  assert.equal(result.status, 'executed');
  assert.equal(dispatchedEngine, 'codex');
  assert.equal(runningDuringDispatch, 2);
  assert.equal(scheduler.status().waiting, 0);
  claude.release();
  assert.equal(scheduler.status().running, 0);
});

test('同项目第二个任务排队时停止立即返回 aborted，不启动引擎也不释放第一个任务的锁', { timeout: 2000 }, async (context) => {
  const directory = temporaryDirectory();
  const project = { id: 'project-a', path: directory };
  const scheduler = createScheduler({ maxConcurrent: 2 });
  const first = await scheduler.acquire(project, { exactDir: directory });
  context.after(first.release);
  let dispatchCount = 0;
  const { processMessage } = loadPipeline(async () => {
    dispatchCount += 1;
    return successfulDispatch(directory);
  });
  const controller = new AbortController();
  const stages = [];
  const pending = processMessage('第二个任务', {
    execute: true,
    allowWrite: true,
    directDispatch: { project, projectId: project.id, taskType: TASK_TYPE.QUERY, isWrite: false },
    fixedWorkdir: directory,
    scheduler,
    signal: controller.signal,
    onStage: (stage) => stages.push(stage),
  });
  assert.equal(scheduler.status().waiting, 1);
  controller.abort();
  const result = await pending;
  assert.equal(result.status, 'aborted');
  assert.equal(stages.at(-1), 'aborted');
  assert.ok(!stages.includes('dispatching'));
  assert.equal(dispatchCount, 0);
  assert.deepEqual(scheduler.status(), { running: 1, maxConcurrent: 2, busyDirs: [directory], waiting: 0 });
});

test('工作区刚授予时停止会释放自己的锁且不启动引擎', async () => {
  const directory = temporaryDirectory();
  const controller = new AbortController();
  let released = false;
  let dispatched = false;
  const { processMessage } = loadPipeline(async () => {
    dispatched = true;
    return successfulDispatch(directory);
  });
  const stages = [];
  const result = await processMessage('取消刚分配的任务', {
    execute: true,
    allowWrite: true,
    directDispatch: { project: { id: 'project-a', path: directory }, projectId: 'project-a', taskType: TASK_TYPE.QUERY, isWrite: false },
    signal: controller.signal,
    scheduler: {
      acquire: async (_project, options) => {
        assert.equal(options.signal, controller.signal);
        controller.abort();
        return { dir: directory, release: () => { released = true; }, isBackup: false };
      },
    },
    onStage: (stage) => stages.push(stage),
  });
  assert.equal(result.status, 'aborted');
  assert.equal(released, true);
  assert.equal(dispatched, false);
  assert.ok(!stages.includes('dispatching'));
});

test('固定目录通过调度器串行获取并保留同目录 session', async () => {
  const mainDirectory = temporaryDirectory();
  const fixedDirectory = temporaryDirectory();
  const calls = [];
  let released = false;
  const scheduler = {
    acquire: async (_project, options) => {
      assert.equal(options.exactDir, path.resolve(fixedDirectory));
      return {
        dir: path.resolve(fixedDirectory),
        isBackup: true,
        release: () => { released = true; },
      };
    },
  };
  const { processMessage } = loadPipeline(async (_decision, options) => {
    calls.push(options);
    return successfulDispatch(options.workdir);
  });

  const result = await processMessage('继续完成任务', {
    execute: true,
    allowWrite: true,
    scheduler,
    fixedWorkdir: fixedDirectory,
    resumeSessionId: 'session-old',
    lockedWorkdir: fixedDirectory,
    directDispatch: {
      project: { id: 'project-a', path: mainDirectory },
      projectId: 'project-a',
      taskType: 'code',
      isWrite: true,
    },
  });

  assert.equal(result.status, 'executed');
  assert.equal(calls[0].workdir, path.resolve(fixedDirectory));
  assert.equal(calls[0].resumeSessionId, 'session-old');
  assert.equal(released, true);
});

test('历史 session 不属于固定目录时不在旧目录恢复', async () => {
  const oldDirectory = temporaryDirectory();
  const fixedDirectory = temporaryDirectory();
  const calls = [];
  const scheduler = {
    acquire: async (_project, options) => ({
      dir: options.exactDir,
      isBackup: false,
      release: () => {},
    }),
  };
  const { processMessage } = loadPipeline(async (_decision, options) => {
    calls.push(options);
    return successfulDispatch(options.workdir);
  });

  const result = await processMessage('继续完成任务', {
    execute: true,
    allowWrite: true,
    scheduler,
    fixedWorkdir: fixedDirectory,
    resumeSessionId: 'session-old',
    lockedWorkdir: oldDirectory,
    conversationContext: '保留已有上下文',
    directDispatch: {
      project: { id: 'project-a', path: oldDirectory },
      projectId: 'project-a',
      taskType: 'code',
      isWrite: true,
    },
  });

  assert.equal(result.status, 'executed');
  assert.equal(calls[0].workdir, path.resolve(fixedDirectory));
  assert.equal(calls[0].resumeSessionId, null);
  assert.equal(calls[0].contextMode, CONTEXT_MODE.REHYDRATE);
});

test('自动验收和返工依次复用固定目录且不会被原任务占用阻塞', async () => {
  const fixedDirectory = temporaryDirectory();
  const calls = [];
  let workspaceBusy = false;
  let acquireCount = 0;
  const scheduler = {
    acquire: async (_project, options) => {
      assert.equal(options.exactDir, path.resolve(fixedDirectory));
      assert.equal(workspaceBusy, false);
      workspaceBusy = true;
      acquireCount += 1;
      return {
        dir: path.resolve(fixedDirectory),
        isBackup: false,
        release: () => { workspaceBusy = false; },
      };
    },
  };
  const { processMessage } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    if (calls.length === 1) return successfulDispatch(options.workdir, { output: '初次实现', sessionId: 'initial-session' });
    if (calls.length === 2) return successfulDispatch(options.workdir, { output: 'VERDICT: FAIL - 仍需修复' });
    if (decision.taskType === 'code') return successfulDispatch(options.workdir, { output: '修复完成', sessionId: 'repair-session' });
    return successfulDispatch(options.workdir, { output: 'VERDICT: PASS' });
  });

  const result = await processMessage('修复并验证功能', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    scheduler,
    fixedWorkdir: fixedDirectory,
    directDispatch: {
      project: { id: 'project-a', path: fixedDirectory },
      projectId: 'project-a',
      taskType: 'code',
      taskDescription: '修复并验证功能',
      isWrite: true,
    },
  });

  assert.equal(result.status, 'executed');
  assert.equal(result.review.status, 'passed');
  assert.equal(result.result, '修复完成');
  assert.equal(result.originalResult, '初次实现');
  assert.equal(result.repairResult, '修复完成');
  assert.equal(result.review.initialReview.status, 'failed');
  assert.match(result.review.initialReview.note, /仍需修复/);
  assert.equal(acquireCount, 4);
  assert.deepEqual(calls.map(({ options }) => options.permissionMode), [
    PERMISSION_MODE.WORKSPACE_WRITE,
    PERMISSION_MODE.READ_ONLY,
    PERMISSION_MODE.WORKSPACE_WRITE,
    PERMISSION_MODE.READ_ONLY,
  ]);
  assert.equal(workspaceBusy, false);
  assert.ok(calls.every(({ options }) => options.workdir === path.resolve(fixedDirectory)));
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

test('DSH 旧会话恢复失败时自动用完整上下文创建新会话', async () => {
  const { callDeepSeek } = require('../lib/deepseek');
  const directory = temporaryDirectory();
  const calls = [];
  const { processMessage } = loadPipeline(async (decision, options) => {
    calls.push(options);
    if (options.resumeSessionId) return callDeepSeek('继续', options);
    return successfulDispatch(directory, { sessionId: 'dsh-new-session' });
  });
  const result = await processMessage('继续完成任务', {
    execute: true,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'query',
      isWrite: false,
    },
    engine: 'deepseek',
    resumeSessionId: 'dsh-old-session',
    lockedWorkdir: directory,
    sessionContext: { policyVersion: 'old-policy' },
    contextMode: CONTEXT_MODE.RESUME,
    recoveryContext: '完整任务及对话记录',
  });
  assert.equal(result.status, 'executed');
  assert.equal(result.sessionId, 'dsh-new-session');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].resumeSessionId, null);
  assert.equal(calls[1].sessionContext, null);
  assert.equal(calls[1].contextMode, CONTEXT_MODE.REHYDRATE);
  assert.equal(calls[1].conversationContext, '完整任务及对话记录');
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
  const resumePatch = workerPatches.find(({ patch }) => patch.status === 'running' && Array.isArray(patch.answeredQuestions));
  assert.ok(resumePatch, '恢复执行时应持久化已答复的拍板问题');
  assert.deepEqual(resumePatch.patch.questions, []);
  assert.deepEqual(resumePatch.patch.answeredQuestions, orchestration.workers[0].questions);
  assert.ok(workerPatches.some(({ patch }) => patch.status === 'done'));
});

test('独立轻量验收只挂载内置浏览器工具，不提前打开窗口', async (t) => {
  const directory = temporaryDirectory();
  const fixedDirectory = temporaryDirectory();
  const calls = [];
  let browserOpenCount = 0;
  const ensureBuiltInBrowser = () => { browserOpenCount += 1; };
  setBuiltInBrowserMcpConnection({ url: 'http://127.0.0.1:4567', token: 'review-secret' });
  t.after(() => setBuiltInBrowserMcpConnection(null));
  const { runLightReview } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    return successfulDispatch(options.workdir, { output: 'VERDICT: PASS' });
  });

  const review = await runLightReview({
    message: '验证页面交互',
    taskDescription: '使用浏览器验证页面',
    result: '功能已完成',
    project: { id: 'project-a', path: directory },
    projectId: 'project-a',
    engine: 'claude',
    fixedWorkdir: fixedDirectory,
    ensureBuiltInBrowser,
  });

  assert.equal(review.passed, true);
  assert.equal(calls.length, 1);
  assert.equal(browserOpenCount, 0);
  assert.equal(calls[0].options.workdir, path.resolve(fixedDirectory));
  assert.equal(calls[0].options.ensureBuiltInBrowser, ensureBuiltInBrowser);
  assert.equal(calls[0].options.mcpServers['msg-agent-browser'].env.MSG_AGENT_BROWSER_BRIDGE_URL, 'http://127.0.0.1:4567');
});

test('非页面轻量验收不准备或打开内置浏览器', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  let browserOpenCount = 0;
  const { runLightReview } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    return successfulDispatch(directory, { output: 'VERDICT: PASS' });
  });

  const review = await runLightReview({
    message: '修复模型配置备份与还原逻辑',
    result: '功能已完成',
    project: { id: 'project-a', path: directory },
    projectId: 'project-a',
    engine: 'claude',
    ensureBuiltInBrowser: () => { browserOpenCount += 1; },
  });

  assert.equal(review.passed, true);
  assert.equal(browserOpenCount, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.mcpServers, undefined);
});

test('轻量验收首次接口失败后自动重试并返回通过', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  const { runLightReview } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    if (calls.length === 1) {
      return successfulDispatch(directory, {
        output: '429 Too Many Requests',
        isError: true,
      });
    }
    return successfulDispatch(directory, { output: 'VERDICT: PASS' });
  });

  const review = await runLightReview({
    message: '验证功能',
    result: '功能已完成',
    project: { id: 'project-a', path: directory },
    projectId: 'project-a',
    engine: 'claude',
  });

  assert.equal(review.status, 'passed');
  assert.equal(review.passed, true);
  assert.equal(calls.length, 2);
});

test('轻量验收连续两次无明确结论时标记操作失败', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  const { runLightReview } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    return successfulDispatch(directory, { output: '检查结束，但没有输出规范结论' });
  });

  const review = await runLightReview({
    message: '验证功能',
    result: '功能已完成',
    project: { id: 'project-a', path: directory },
    projectId: 'project-a',
    engine: 'claude',
  });

  assert.equal(review.status, 'error');
  assert.equal(review.passed, false);
  assert.match(review.note, /验收操作失败/);
  assert.equal(calls.length, 2);
});

test('轻量验收未通过时自动修复并重新验收', async () => {
  const directory = temporaryDirectory();
  const mcpServers = { [GLOBAL_ASSISTANT_SERVER]: { command: process.execPath, args: ['assistant-client.js'] } };
  const calls = [];
  const stages = [];
  const { runLightReview } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    if (calls.length === 1) return successfulDispatch(directory, { output: 'VERDICT: FAIL - 缺少边界处理' });
    if (decision.taskType === 'code') {
      return successfulDispatch(directory, { output: '已补齐边界处理', sessionId: 'repair-session' });
    }
    return successfulDispatch(directory, { output: 'VERDICT: PASS' });
  });

  const review = await runLightReview({
    message: '修复边界问题',
    result: '初次实现完成',
    project: { id: 'project-a', path: directory },
    projectId: 'project-a',
    engine: 'claude',
    autoFix: true,
    permissionMode: PERMISSION_MODE.FULL_ACCESS,
    mcpServers,
    onStage: (stage) => stages.push(stage),
    resumeSessionId: 'original-session',
    lockedWorkdir: directory,
  });

  assert.equal(review.status, 'passed');
  assert.equal(review.passed, true);
  assert.equal(review.repair.status, 'executed');
  assert.equal(review.repair.result, '已补齐边界处理');
  assert.equal(calls.length, 3);
  assert.equal(calls[1].decision.taskType, 'code');
  assert.equal(calls[1].options.resumeSessionId, 'original-session');
  assert.equal(calls[1].options.mcpServers, mcpServers);
  assert.equal(calls[1].options.permissionMode, PERMISSION_MODE.FULL_ACCESS);
  for (const call of [calls[0], calls[2]]) {
    assert.equal(call.options.permissionMode, PERMISSION_MODE.READ_ONLY);
    assert.equal(call.options.mcpServers?.[GLOBAL_ASSISTANT_SERVER], undefined);
  }
  assert.ok(stages.includes('review_fixing'));
  assert.ok(stages.lastIndexOf('reviewing') > stages.indexOf('review_fixing'));
});

test('轻量验收修复在旧 Session 不兼容时重建产品上下文', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  const { runLightReview } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    if (calls.length === 1) return successfulDispatch(directory, { output: 'VERDICT: FAIL - 需要修复' });
    if (decision.taskType === 'code') {
      return successfulDispatch(directory, { output: '已使用新 Session 修复', sessionId: 'repair-session' });
    }
    return successfulDispatch(directory, { output: 'VERDICT: PASS' });
  });

  const review = await runLightReview({
    message: '切换模型后修复问题',
    result: '旧模型执行结果',
    project: { id: 'project-a', path: directory },
    projectId: 'project-a',
    engine: 'codex',
    autoFix: true,
    resumeSessionId: null,
    previousSessionId: 'old-model-session',
    lockedWorkdir: directory,
    taskContext: '【任务状态锚点】\n任务 ID：task-a',
  });

  assert.equal(review.status, 'passed');
  assert.equal(calls[1].decision.taskType, 'code');
  assert.equal(calls[1].options.resumeSessionId, null);
  assert.equal(calls[1].options.contextMode, CONTEXT_MODE.REHYDRATE);
  assert.equal(calls[1].options.taskContext, '【任务状态锚点】\n任务 ID：task-a');
  assert.match(calls[1].options.conversationContext, /旧模型执行结果/);
});

test('编排执行与编排 reviewer 透传浏览器能力但不提前打开窗口', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  let browserOpenCount = 0;
  const ensureBuiltInBrowser = () => { browserOpenCount += 1; };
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
  assert.equal(browserOpenCount, 0);
  assert.equal(calls[0].options.ensureBuiltInBrowser, ensureBuiltInBrowser);
  assert.equal(calls[1].options.ensureBuiltInBrowser, ensureBuiltInBrowser);
  assert.equal(calls[1].options.permissionMode, PERMISSION_MODE.READ_ONLY);
});

test('编排验收无明确结论时自动重试并继续完成', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  const { runOrchestration } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    if (decision.taskType !== 'review') return successfulDispatch(directory, { output: '功能已完成' });
    const reviewCount = calls.filter(({ decision: callDecision }) => callDecision.taskType === 'review').length;
    return successfulDispatch(directory, { output: reviewCount === 1 ? '未输出规范结论' : 'VERDICT: PASS' });
  });

  const result = await runOrchestration({
    projectId: 'project-a',
    project: { id: 'project-a', path: directory },
    background: '完成页面功能',
    review: true,
    subtasks: [{
      id: 'worker-1',
      title: '完成页面功能',
      goal: '实现页面交互',
      isWrite: true,
      requirements: [],
      acceptance: ['页面交互正常'],
    }],
    workers: [],
  }, {
    engine: 'claude',
    allowWrite: true,
  });

  assert.equal(result.status, 'done');
  assert.equal(calls.length, 3);
});

test('编排验收连续异常时标记验收操作失败并暂停', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  const workerPatches = [];
  const { runOrchestration } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    const output = decision.taskType === 'review' ? '仍未输出规范结论' : '功能已完成';
    return successfulDispatch(directory, { output });
  });

  const result = await runOrchestration({
    projectId: 'project-a',
    project: { id: 'project-a', path: directory },
    background: '完成页面功能',
    review: true,
    subtasks: [{
      id: 'worker-1',
      title: '完成页面功能',
      goal: '实现页面交互',
      isWrite: true,
      requirements: [],
      acceptance: ['页面交互正常'],
    }],
    workers: [],
  }, {
    engine: 'claude',
    allowWrite: true,
    onWorker: (subtaskId, patch) => workerPatches.push({ subtaskId, patch }),
  });

  assert.equal(result.status, 'paused');
  assert.match(result.reason, /验收操作失败/);
  assert.equal(calls.length, 3);
  assert.ok(workerPatches.some(({ patch }) => patch.status === 'review_error'));
});

test('编排验收最多自动返工一次', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  const workerPatches = [];
  const { runOrchestration } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    if (calls.length === 1) return successfulDispatch(directory, { output: '初次实现', sessionId: 'initial-session' });
    if (calls.length === 2) return successfulDispatch(directory, { output: 'VERDICT: FAIL - 第一处问题' });
    if (calls.length === 3) return successfulDispatch(directory, { output: '第一次返工', sessionId: 'repair-session' });
    if (calls.length === 4) return successfulDispatch(directory, { output: 'VERDICT: FAIL - 第二处问题' });
    throw new Error('不应继续触发第二次编排返工');
  });

  const result = await runOrchestration({
    projectId: 'project-a',
    project: { id: 'project-a', path: directory },
    background: '完成页面功能',
    review: true,
    subtasks: [{
      id: 'worker-1',
      title: '完成页面功能',
      goal: '实现页面交互',
      isWrite: true,
      requirements: [],
      acceptance: ['页面交互正常'],
    }],
    workers: [],
  }, {
    engine: 'claude',
    allowWrite: true,
    onWorker: (subtaskId, patch) => workerPatches.push({ subtaskId, patch }),
  });

  assert.equal(calls.length, 4);
  assert.equal(result.status, 'done');
  assert.equal(result.workers?.length || 0, 0);
  assert.equal(workerPatches.filter(({ patch }) => patch.status === 'running').length, 2);
  assert.ok(workerPatches.some(({ patch }) => patch.status === 'review_failed'));
});

test('编排验收、返工和复验同步会话状态，worker 进度不覆盖验收且新子任务恢复执行中', async () => {
  const directory = temporaryDirectory();
  const { useStore } = await import('../app/renderer/src/store.js');
  const { advanceTaskStage } = await import('../app/renderer/src/constants/taskStages.js');
  const { deriveState, isActiveState, CONVERSATION_STATE } = await import('../app/renderer/src/utils/convStatus.mjs');
  const events = [];
  const taskId = 'orchestration-review-test';
  let reviewCount = 0;
  let executionCount = 0;
  let browserOpenCount = 0;
  const { runOrchestration } = loadPipeline(async (decision, options) => {
    const expectedState = decision.taskType === 'review' ? CONVERSATION_STATE.REVIEWING : CONVERSATION_STATE.RUNNING;
    const state = () => deriveState(true, null, false, useStore.getState().taskStageById[taskId]);
    assert.equal(state(), expectedState);
    assert.equal(isActiveState(state()), true);
    options.onStage(TASK_STAGE.ACTIVITY, { kind: 'tool', label: '检查功能' });
    options.onStage(TASK_STAGE.TEXT, { text: '检查进度' });
    assert.equal(state(), expectedState);
    if (decision.taskType === 'review') {
      reviewCount += 1;
      return successfulDispatch(directory, { output: reviewCount === 1 ? 'VERDICT: FAIL - 需要返工' : 'VERDICT: PASS' });
    }
    executionCount += 1;
    return successfulDispatch(directory, { output: `完成执行 ${executionCount}` });
  });

  try {
    const result = await runOrchestration({
      projectId: 'project-a',
      project: { id: 'project-a', path: directory },
      background: '完成两项功能',
      review: true,
      subtasks: [{ id: 'worker-1', title: '第一项', goal: '实现第一项', isWrite: true }, { id: 'worker-2', title: '第二项', goal: '实现第二项', isWrite: true }],
      workers: [],
    }, {
      engine: 'claude',
      allowWrite: true,
      ensureBuiltInBrowser: () => { browserOpenCount += 1; },
      onStage: (stage, detail) => {
        events.push({ stage, detail });
        useStore.getState().setTaskStage(taskId, stage);
      },
      onWorker: (subtaskId, patch) => {
        useStore.getState().setTaskStage(taskId, TASK_STAGE.WORKER);
      },
    });
    assert.equal(result.status, 'done');
    assert.equal(reviewCount, 3);
    assert.equal(executionCount, 3);
    assert.equal(browserOpenCount, 0);
    const lifecycle = events.filter(({ stage }) => [TASK_STAGE.REVIEWING, TASK_STAGE.REVIEWED, TASK_STAGE.REVIEW_FIXING].includes(stage));
    assert.deepEqual(lifecycle.map(({ stage }) => stage), [
      TASK_STAGE.REVIEWING, TASK_STAGE.REVIEWED, TASK_STAGE.REVIEW_FIXING,
      TASK_STAGE.REVIEWING, TASK_STAGE.REVIEWED,
      TASK_STAGE.REVIEWING, TASK_STAGE.REVIEWED,
    ]);
    for (const [index, event] of events.entries()) {
      if (event.stage !== TASK_STAGE.WORKER || !event.detail.review) continue;
      const restored = events.slice(0, index + 1).reduce((stage, entry) => advanceTaskStage(stage, entry.stage), null);
      assert.equal(restored, TASK_STAGE.REVIEWING);
      assert.equal(isActiveState(deriveState(true, null, false, restored)), true);
    }
  } finally {
    useStore.getState().setTaskStage(taskId, null);
  }
});

test('只读或关闭验收的编排不发送会话验收阶段', async () => {
  const directory = temporaryDirectory();
  const { runOrchestration } = loadPipeline(async () => successfulDispatch(directory));
  for (const { isWrite, review } of [{ isWrite: false, review: true }, { isWrite: true, review: false }]) {
    const stages = [];
    const result = await runOrchestration({
      projectId: 'project-a',
      project: { id: 'project-a', path: directory },
      subtasks: [{ id: 'worker-1', title: '功能检查', goal: '检查功能', isWrite }],
      review,
    }, {
      engine: 'claude',
      allowWrite: true,
      onStage: (stage) => stages.push(stage),
    });
    assert.equal(result.status, 'done');
    assert.ok(!stages.includes(TASK_STAGE.REVIEWING));
    assert.ok(!stages.includes(TASK_STAGE.REVIEW_FIXING));
    assert.ok(!stages.includes(TASK_STAGE.REVIEWED));
  }
});

test('自动轻量验收透传浏览器能力但不因进入验收而打开窗口', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  let browserOpenCount = 0;
  const ensureBuiltInBrowser = () => { browserOpenCount += 1; };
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
  assert.equal(browserOpenCount, 0);
  assert.equal(calls[1].options.ensureBuiltInBrowser, ensureBuiltInBrowser);
});

test('项目续接被标记为可写聊天时也自动执行轻量验收', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  const { processMessage } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    return successfulDispatch(directory, { output: decision.taskType === 'review' ? 'VERDICT: PASS' : '功能已完成' });
  });

  const result = await processMessage('继续完成项目功能', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'chat',
      isWrite: true,
    },
  });

  assert.equal(result.status, 'executed');
  assert.equal(result.review?.status, 'passed');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].decision.taskType, 'review');
});

test('只读项目聊天不触发自动验收', async () => {
  const directory = temporaryDirectory();
  let calls = 0;
  const { processMessage } = loadPipeline(async () => {
    calls += 1;
    return successfulDispatch(directory, { output: '查询完成' });
  });

  const result = await processMessage('查询项目状态', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'chat',
      isWrite: false,
    },
  });

  assert.equal(result.status, 'executed');
  assert.equal(result.review, null);
  assert.equal(calls, 1);
});

test('即使路由误标成代码类型，只读任务也不触发验收', async () => {
  const directory = temporaryDirectory();
  let calls = 0;
  const { processMessage } = loadPipeline(async () => {
    calls += 1;
    return successfulDispatch(directory, { output: '代码逻辑已解释' });
  });

  const result = await processMessage('解释代码逻辑', {
    execute: true, autoReview: true,
    directDispatch: {
      project: { id: 'project-a', path: directory }, projectId: 'project-a',
      taskType: TASK_TYPE.CODE, isWrite: false,
    },
  });

  assert.equal(result.review, null);
  assert.equal(calls, 1);
});

test('固定项目续接从只读任务切到代码修改时直接执行且保留写权限', async () => {
  const directory = temporaryDirectory();
  const project = { id: 'project-a', path: directory };
  const prior = { decision: { taskType: TASK_TYPE.CHAT, isWrite: false, taskDescription: '解释页签实现' } };
  const directDispatch = buildPinnedProjectDispatch(project, '修复页签拖拽问题', resolveFollowUpTaskType(prior));
  const calls = [];
  const { processMessage } = loadPipeline(async (decision, options) => {
    calls.push(decision);
    if (calls.length === 1) options.onStage('activity', { kind: 'file_change', label: '已编辑页面文件' });
    return successfulDispatch(directory, { output: calls.length === 2 ? 'VERDICT: PASS' : '已修复' });
  });

  const result = await processMessage('修复页签拖拽问题', {
    execute: true, allowWrite: true, autoReview: true, directDispatch,
  });

  assert.equal(result.status, 'executed');
  assert.equal(result.review?.status, 'passed');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].taskType, TASK_TYPE.CHAT);
  assert.equal(calls[0].isWrite, true);
});

test('上轮代码任务后只读提问不因继承任务类型而误触发验收', async () => {
  const directory = temporaryDirectory();
  const prior = { decision: { taskType: TASK_TYPE.CODE, isWrite: true, taskDescription: '修复页签' } };
  const dispatch = buildPinnedProjectDispatch({ id: 'project-a', path: directory }, '解释页签的实现', resolveFollowUpTaskType(prior));
  let calls = 0;
  const { processMessage } = loadPipeline(async () => {
    calls += 1;
    return successfulDispatch(directory, { output: '页签由自定义组件实现' });
  });

  const result = await processMessage('解释页签的实现', {
    execute: true, allowWrite: true, autoReview: true, directDispatch: dispatch,
  });

  assert.equal(result.decision.isWrite, false);
  assert.equal(result.decision.taskType, TASK_TYPE.CODE);
  assert.equal(result.review, null);
  assert.equal(calls, 1);
});

test('回答待确认问题沿用原任务意图且不重新路由', async () => {
  const directory = temporaryDirectory();
  const prior = { decision: { taskType: TASK_TYPE.CHAT, isWrite: true } };
  const directDispatch = {
    ...buildPinnedProjectDispatch({ id: 'project-a', path: directory }, '确认', resolveFollowUpTaskType(prior)),
    reviewOnChanges: false,
  };
  const calls = [];
  const { processMessage } = loadPipeline(async (decision) => {
    calls.push(decision);
    return successfulDispatch(directory, { output: decision.taskType === 'review' ? 'VERDICT: PASS' : '已完成' });
  });

  const result = await processMessage('确认', { execute: true, allowWrite: true, autoReview: true, directDispatch });
  assert.equal(result.review?.status, 'passed');
  assert.equal(calls.length, 2);
});

test('已存在未提交改动时 Bash 再次修改文件仍触发本轮验收', async () => {
  const { directory } = temporaryGitRepository();
  const filePath = path.join(directory, 'sample.txt');
  fs.writeFileSync(filePath, '旧的未提交修改\n');
  let calls = 0;
  const { processMessage } = loadPipeline(async () => {
    calls += 1;
    if (calls === 1) fs.writeFileSync(filePath, '本轮新的修改\n');
    return successfulDispatch(directory, { output: calls === 2 ? 'VERDICT: PASS' : '修改完成' });
  });

  const result = await processMessage('修复问题', {
    execute: true, allowWrite: true, autoReview: true,
    directDispatch: buildPinnedProjectDispatch({ id: 'project-a', path: directory }, '修复问题', TASK_TYPE.QUERY),
  });

  assert.equal(result.review?.status, 'passed');
  assert.equal(calls, 2);
});

test('已存在未提交改动但本轮只读时不触发验收', async () => {
  const { directory } = temporaryGitRepository();
  fs.writeFileSync(path.join(directory, 'sample.txt'), '旧的未提交修改\n');
  let calls = 0;
  const { processMessage } = loadPipeline(async () => {
    calls += 1;
    return successfulDispatch(directory, { output: '当前版本 2.4.0' });
  });

  const result = await processMessage('现在是什么版本', {
    execute: true, allowWrite: true, autoReview: true,
    directDispatch: buildPinnedProjectDispatch({ id: 'project-a', path: directory }, '现在是什么版本', TASK_TYPE.CODE),
  });

  assert.equal(result.review, null);
  assert.equal(calls, 1);
});

test('自动轻量验收未通过后修复并用修复结果完成任务', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  const { processMessage } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    if (calls.length === 1) return successfulDispatch(directory, { output: '初次实现', sessionId: 'initial-session' });
    if (calls.length === 2) return successfulDispatch(directory, { output: 'VERDICT: FAIL - 交互仍有问题' });
    if (decision.taskType === 'code') return successfulDispatch(directory, { output: '修复后的实现', sessionId: 'repair-session' });
    return successfulDispatch(directory, { output: 'VERDICT: PASS' });
  });

  const result = await processMessage('修复页面交互', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'code',
      taskDescription: '修复页面交互',
      isWrite: true,
    },
  });

  assert.equal(result.status, 'executed');
  assert.equal(result.result, '修复后的实现');
  assert.equal(result.originalResult, '初次实现');
  assert.equal(result.repairResult, '修复后的实现');
  assert.equal(result.review.initialReview.status, 'failed');
  assert.equal(result.sessionId, 'repair-session');
  assert.equal(result.review.status, 'passed');
  assert.equal(calls.length, 4);
  assert.equal(calls[2].options.resumeSessionId, 'initial-session');
});

test('普通 Markdown 选项提示会进入待拍板状态', async () => {
  const directory = temporaryDirectory();
  let callCount = 0;
  const { processMessage } = loadPipeline(async () => {
    callCount += 1;
    return successfulDispatch(directory, {
      output: [
        '现状与文档一致的最小方案如下，**请确认接口方案？**',
        '',
        '- A（推荐）：保留现有接口，仅调整新接口。',
        '- B：两个系统都改用新接口。',
        '- C：补充具体接口规则。',
      ].join('\n'),
    });
  });

  const result = await processMessage('修改接口方案', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'code',
      taskDescription: '修改接口方案',
      isWrite: true,
    },
  });

  assert.equal(result.status, 'needs_input');
  assert.equal(callCount, 1);
  assert.equal(result.questions[0].text, '请确认接口方案');
  assert.deepEqual(result.questions[0].options, [
    { label: 'A', desc: '保留现有接口，仅调整新接口。', recommended: true },
    { label: 'B', desc: '两个系统都改用新接口。', recommended: false },
    { label: 'C', desc: '补充具体接口规则。', recommended: false },
  ]);
});

test('JoyCode 以句点和加粗标题返回选项时也会进入待拍板状态', async () => {
  const directory = temporaryDirectory();
  const { processMessage } = loadPipeline(async () => successfulDispatch(directory, {
    output: [
      '检测到非本任务文件被并发修改，已暂停避免覆盖：',
      '',
      'A. **保留并继续（推荐）**：仅验证本次 5 个文件',
      'B. 等其他任务完成后再验证',
      'C. 先检查并发改动是否影响本次修复',
    ].join('\n'),
  }));

  const result = await processMessage('继续修复', {
    execute: true,
    allowWrite: true,
    autoReview: false,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'code',
      taskDescription: '继续修复',
      isWrite: true,
    },
  });

  assert.equal(result.status, 'needs_input');
  assert.equal(result.questions[0].text, '检测到非本任务文件被并发修改，已暂停避免覆盖');
  assert.deepEqual(result.questions[0].options, [
    { label: 'A. 保留并继续', desc: '仅验证本次 5 个文件', recommended: true },
    { label: 'B. 等其他任务完成后再验证', desc: '', recommended: false },
    { label: 'C. 先检查并发改动是否影响本次修复', desc: '', recommended: false },
  ]);
});

test('普通正文中的字母列表不会误判为待拍板', async () => {
  const directory = temporaryDirectory();
  const { processMessage } = loadPipeline(async () => successfulDispatch(directory, {
    output: ['已完成兼容性检查：', '- A：桌面端通过', '- B：移动端通过'].join('\n'),
  }));

  const result = await processMessage('检查兼容性', {
    execute: true,
    allowWrite: true,
    autoReview: false,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'code',
      taskDescription: '检查兼容性',
      isWrite: true,
    },
  });

  assert.equal(result.status, 'executed');
  assert.equal(result.questions, undefined);
});

test('检测到服务停止的状态列表不会误判为待拍板', async () => {
  const directory = temporaryDirectory();
  const { processMessage } = loadPipeline(async () => successfulDispatch(directory, {
    output: ['检测到以下服务已停止，等待自动恢复：', 'A. API 服务', 'B. Web 服务'].join('\n'),
  }));

  const result = await processMessage('检查服务状态', {
    execute: true,
    allowWrite: true,
    autoReview: false,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'query',
      taskDescription: '检查服务状态',
      isWrite: false,
    },
  });

  assert.equal(result.status, 'executed');
  assert.equal(result.questions, undefined);
});

test('自动修复需要拍板时保留原结果、验收结论和拍板选项', async () => {
  const directory = temporaryDirectory();
  let callCount = 0;
  const { processMessage } = loadPipeline(async () => {
    callCount += 1;
    if (callCount === 1) return successfulDispatch(directory, { output: '初次实现', sessionId: 'initial-session' });
    if (callCount === 2) return successfulDispatch(directory, { output: 'VERDICT: FAIL - 需要确认方案' });
    return successfulDispatch(directory, {
      output: '[[NEEDS_INPUT: 选择修复方案 | 选项: 方案A | 方案B]]',
      sessionId: 'repair-session',
    });
  });

  const result = await processMessage('修复页面交互', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'code',
      taskDescription: '修复页面交互',
      isWrite: true,
    },
  });

  assert.equal(result.status, 'needs_input');
  assert.equal(result.originalResult, '初次实现');
  assert.match(result.repairResult, /NEEDS_INPUT/);
  assert.equal(result.review.status, 'failed');
  assert.equal(result.questions[0].text, '选择修复方案');
  assert.deepEqual(result.questions[0].options.map((option) => option.label), ['方案A', '方案B']);
});

test('自动轻量验收连续异常时保留任务结果并标记验收操作失败', async () => {
  const directory = temporaryDirectory();
  const calls = [];
  const { processMessage } = loadPipeline(async (decision, options) => {
    calls.push({ decision, options });
    const output = decision.taskType === 'review' ? '未生成验收结论' : '原任务已完成';
    return successfulDispatch(directory, { output });
  });

  const result = await processMessage('完成页面功能', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'code',
      taskDescription: '完成页面功能',
      isWrite: true,
    },
  });

  assert.equal(result.status, 'executed');
  assert.equal(result.result, '原任务已完成');
  assert.equal(result.review.status, 'error');
  assert.equal(result.review.passed, false);
  assert.equal(calls.length, 3);
  assert.equal(calls.filter(({ decision }) => decision.taskType === 'code').length, 1);
});

test('自动轻量验收被停止时保留原执行结果并允许重新验收', async () => {
  const directory = temporaryDirectory();
  const controller = new AbortController();
  let callCount = 0;
  const { processMessage } = loadPipeline(async (decision) => {
    callCount += 1;
    if (decision.taskType !== 'review') {
      return successfulDispatch(directory, { output: '原任务已完成' });
    }
    controller.abort();
    return successfulDispatch(directory, { output: '429 请求过多' });
  });

  const result = await processMessage('完成页面功能', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    signal: controller.signal,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'code',
      taskDescription: '完成页面功能',
      isWrite: true,
    },
  });

  assert.equal(result.status, 'executed');
  assert.equal(result.result, '原任务已完成');
  assert.equal(result.review.status, 'error');
  assert.equal(result.review.aborted, true);
  assert.match(result.review.note, /验收已由用户停止/);
  assert.equal(callCount, 2);
});

test('自动修复停止按验收中断处理，不误报验收失败且不再复验', async () => {
  const directory = temporaryDirectory();
  const controller = new AbortController();
  let callCount = 0;
  const stages = [];
  const { processMessage } = loadPipeline(async (decision) => {
    callCount += 1;
    if (callCount === 1) return successfulDispatch(directory, { output: '原任务已完成' });
    if (decision.taskType === 'review') return successfulDispatch(directory, { output: 'VERDICT: FAIL - 需要修改' });
    controller.abort();
    throw new Error('aborted');
  });
  const result = await processMessage('完成代码修改', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    signal: controller.signal,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a', taskType: TASK_TYPE.CODE, isWrite: true,
    },
    onStage: (stage, detail) => stages.push({ stage, detail }),
  });
  assert.equal(callCount, 3);
  assert.equal(result.status, 'executed');
  assert.equal(result.result, '原任务已完成');
  assert.equal(result.review.status, 'error');
  assert.equal(result.review.aborted, true);
  assert.match(result.review.note, /验收已由用户停止/);
  assert.equal(stages.find(event => event.stage === TASK_STAGE.REVIEWED).detail.aborted, true);
});

test('浏览器验收环境失败时不触发自动修复', async () => {
  const directory = temporaryDirectory();
  let callCount = 0;
  const { processMessage } = loadPipeline(async () => {
    callCount += 1;
    if (callCount === 1) return successfulDispatch(directory, { output: '样式已修复', sessionId: 'initial-session' });
    return successfulDispatch(directory, { output: 'VERDICT: FAIL - 当前环境无法连接 msg-agent-browser，未完成页面实测' });
  });

  const result = await processMessage('修复页面样式', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'code',
      taskDescription: '修复页面样式',
      isWrite: true,
    },
  });

  assert.equal(callCount, 2);
  assert.equal(result.result, '样式已修复');
  assert.equal(result.review.status, 'error');
  assert.equal(result.review.passed, false);
  assert.match(result.review.note, /无法连接 msg-agent-browser/);
});

test('浏览器工具未暴露或未挂载时不触发自动修复', async () => {
  const directory = temporaryDirectory();
  let callCount = 0;
  const { processMessage } = loadPipeline(async () => {
    callCount += 1;
    if (callCount === 1) return successfulDispatch(directory, { output: '样式已修复', sessionId: 'initial-session' });
    return successfulDispatch(directory, { output: 'VERDICT: FAIL - 当前环境未暴露/未挂载 msg-agent-browser，无法完成强制页面实测' });
  });

  const result = await processMessage('修复页面样式', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'code',
      taskDescription: '修复页面样式',
      isWrite: true,
    },
  });

  assert.equal(callCount, 2);
  assert.equal(result.result, '样式已修复');
  assert.equal(result.review.status, 'error');
  assert.equal(result.review.passed, false);
  assert.match(result.review.note, /未暴露\/未挂载 msg-agent-browser/);
});

test('只能访问旧版本时不按代码缺陷自动修复', async () => {
  const directory = temporaryDirectory();
  let callCount = 0;
  const { processMessage } = loadPipeline(async () => {
    callCount += 1;
    if (callCount === 1) return successfulDispatch(directory, { output: '页面已修改' });
    return successfulDispatch(directory, { output: 'VERDICT: FAIL - 无法访问本次改动后的版本，当前浏览器还是旧页面' });
  });
  const result = await processMessage('修复页面样式', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'code',
      taskDescription: '修复页面样式',
      isWrite: true,
    },
  });
  assert.equal(callCount, 2);
  assert.equal(result.review.status, 'error');
  assert.match(result.review.note, /无法访问本次改动后的版本/);
});

test('reviewer 可显式返回验收环境错误且不重试', async () => {
  const directory = temporaryDirectory();
  let callCount = 0;
  const { runLightReview } = loadPipeline(async () => {
    callCount += 1;
    return successfulDispatch(directory, { output: 'VERDICT: ERROR - msg-agent-browser 调用失败' });
  });

  const review = await runLightReview({
    message: '验证页面样式',
    taskDescription: '验证页面样式',
    result: '样式已修复',
    project: { id: 'project-a', path: directory },
    projectId: 'project-a',
  });

  assert.equal(callCount, 1);
  assert.equal(review.status, 'error');
  assert.equal(review.passed, false);
  assert.match(review.note, /msg-agent-browser 调用失败/);
});

test('自动轻量验收最多自动修复一次', async () => {
  const directory = temporaryDirectory();
  let callCount = 0;
  const { processMessage } = loadPipeline(async () => {
    callCount += 1;
    if (callCount === 1) return successfulDispatch(directory, { output: '初次实现', sessionId: 'initial-session' });
    if (callCount === 2) return successfulDispatch(directory, { output: 'VERDICT: FAIL - 第一处问题' });
    if (callCount === 3) return successfulDispatch(directory, { output: '第一次修复', sessionId: 'repair-session-1' });
    if (callCount === 4) return successfulDispatch(directory, { output: 'VERDICT: FAIL - 第二处问题' });
    throw new Error('不应继续触发第二轮自动修复');
  });

  const result = await processMessage('连续修复问题', {
    execute: true,
    allowWrite: true,
    autoReview: true,
    directDispatch: {
      project: { id: 'project-a', path: directory },
      projectId: 'project-a',
      taskType: 'code',
      taskDescription: '连续修复问题',
      isWrite: true,
    },
  });

  assert.equal(callCount, 4);
  assert.equal(result.review.status, 'failed');
  assert.equal(result.originalResult, '初次实现');
  assert.equal(result.repairResult, '第一次修复');
  assert.equal(result.result, '第一次修复');
  assert.equal(result.review.repairs.length, 1);
});

test('页面任务的轻量验收必须实际调用内置浏览器', () => {
  const { renderReviewSpec } = loadPipeline(async () => successfulDispatch(temporaryDirectory()));
  const prompt = renderReviewSpec({
    title: '修复设置页面交互',
    goal: '确认按钮和弹窗行为正确',
    requirements: [],
    acceptance: [],
  }, '', '实现已完成');

  assert.match(prompt, /必须实际调用 msg-agent-browser/);
  assert.match(prompt, /browser_list_tabs/);
  assert.match(prompt, /首次调用会自动打开内置浏览器/);
  assert.match(prompt, /msg-agent:\/\/app/);
  assert.match(prompt, /当前运行中的 Electron 实例/);
  assert.match(prompt, /主进程的改动已重启/);
  assert.match(prompt, /VERDICT: ERROR - 无法访问本次改动后的版本/);
});
