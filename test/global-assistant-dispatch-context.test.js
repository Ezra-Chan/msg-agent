'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {
  buildBoardDispatchPrompt,
  isTaskStatusQuery,
  resolveDispatchBoardTask,
  resolveStatusBoardTasks,
} = require('../lib/global-assistant');
const { buildGlobalDispatchExecutionMessage } = require('../lib/global-conversation');
const { GLOBAL_ACTION, buildPrompt, normalizeGlobalDecision } = require('../lib/router');

test('全局助理按最近看板序号补齐分发任务关键信息', () => {
  const boardData = {
    tasks: [
      { id: 'task-1', requirementName: '需求一' },
      {
        id: 'task-5',
        platformId: 'req-5',
        requirementName: '京东家装数据对接有数',
        requirementCode: 'XQ-5',
        systemName: '有数',
        projectName: 'youshu-web',
        apiDocLink: 'https://api.example.com/5',
        docLink: 'https://doc.example.com/5',
        highFidelityLink: 'https://design.example.com/5',
        remark: '优先确认现有实现',
      },
    ],
  };
  const context = { taskIds: ['task-1', 'task-5'] };
  const [task] = resolveStatusBoardTasks('第2个需求帮我处理', boardData, context);
  const prompt = buildBoardDispatchPrompt(task, '第2个需求帮我处理');

  assert.match(prompt, /京东家装数据对接有数/);
  assert.match(prompt, /所属系统：有数/);
  assert.match(prompt, /所属项目：youshu-web/);
  assert.match(prompt, /接口文档：https:\/\/api\.example\.com\/5/);
  assert.match(prompt, /需求文档：https:\/\/doc\.example\.com\/5/);
  assert.match(prompt, /高保真链接：https:\/\/design\.example\.com\/5/);
  assert.match(prompt, /备注：优先确认现有实现/);
  assert.match(prompt, /用户本次要求：第2个需求帮我处理/);
});

test('全局助理按需求编号优先读取看板信息后派发', () => {
  const boardData = {
    tasks: [
      { id: 'task-1', requirementCode: '2026-1001', requirementName: '旧需求', systemName: '有数' },
      {
        id: 'task-2',
        requirementCode: '2026-1086',
        requirementName: '政府补贴挂靠看板补充需求',
        systemName: '有数',
        projectName: 'youshu-web',
        apiDocLink: 'https://api.example.com/1086',
      },
    ],
  };

  const task = resolveDispatchBoardTask(
    '完成有数的这个需求：2026-1086，相关信息从任务看板里获取',
    boardData,
  );
  const prompt = buildBoardDispatchPrompt(task, '完成这个需求');

  assert.equal(task.id, 'task-2');
  assert.match(prompt, /政府补贴挂靠看板补充需求/);
  assert.match(prompt, /所属项目：youshu-web/);
  assert.match(prompt, /接口文档：https:\/\/api\.example\.com\/1086/);
});

test('全局派发同时携带看板字段和筛选后的历史上下文', () => {
  const boardMessage = buildBoardDispatchPrompt({
    requirementCode: '2026-1086',
    requirementName: '政府补贴挂靠看板补充需求',
    systemName: '有数',
    projectName: 'youshu-web',
  }, '完成这个需求');
  const executionMessage = buildGlobalDispatchExecutionMessage(boardMessage, {
    engine: 'codex',
    model: 'global-model',
    effort: 'high',
    messages: [
      { role: 'user', text: '这个需求需要兼容旧版入口' },
      { role: 'agent', result: '已确认不能改动现有跳转方式。' },
      { role: 'system', text: '不应注入的内部消息' },
    ],
  });

  assert.match(executionMessage, /需求编号：2026-1086/);
  assert.match(executionMessage, /【全局会话相关历史】/);
  assert.match(executionMessage, /这个需求需要兼容旧版入口/);
  assert.match(executionMessage, /已确认不能改动现有跳转方式/);
  assert.doesNotMatch(executionMessage, /global-model|high|codex|不应注入的内部消息/);
});

test('已做完并要求确认会识别为任务状态查询', () => {
  assert.equal(isTaskStatusQuery('第5个需求应该已经做完了，帮我确认下'), true);
  assert.equal(isTaskStatusQuery('第5个已经创建过会话了，读取下现在是什么进度'), true);
});

test('全局分发使用看板增强消息并保留用户原话', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');
  assert.match(source, /dispatchMessage = buildBoardDispatchPrompt\(referencedBoardTask, message\)/);
  assert.match(source, /globalUserMessage: message/);
  assert.match(source, /source: 'board_context'/);
});

test('全局分发先读取看板，并为项目会话使用当前默认模型配置', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');
  const boardLoadIndex = source.indexOf('const boardData = await browserController.loadTaskBoard();', source.indexOf('const boardContext = recentBoardQuery'));
  const routeIndex = source.indexOf('decision = await route(dispatchMessage', boardLoadIndex);

  assert.ok(boardLoadIndex > 0);
  assert.ok(routeIndex > boardLoadIndex);
  assert.match(source, /engine: cfg\.defaultEngine/);
  assert.match(source, /model: cfg\.defaultModel/);
  assert.match(source, /effort: normalizeReasoningEffort\(cfg\.defaultEngine, cfg\.defaultEffort\)/);
  assert.match(source, /buildGlobalDispatchExecutionMessage\(message, entryConversation\)/);
  assert.match(source, /executionMessage,/);
});

test('全局助理提示词让 AI 统一选择回答、内置能力、项目分发或澄清', () => {
  const prompt = buildPrompt('分析这个需求是否合理', [{
    id: 'project-a',
    path: '/tmp/project-a',
    description: '项目 A',
    capabilities: ['code'],
    keywords: ['项目A'],
  }], {
    globalAssistant: true,
    conversationContext: '用户之前只是在讨论方案，还没有要求执行。',
  });

  assert.match(prompt, /先理解用户此刻真正想要什么，再选择唯一 action/);
  assert.match(prompt, /直接调用产品内置能力/);
  assert.match(prompt, /需要完整分析、解释、讨论或普通回答/);
  assert.match(prompt, /不要因为消息里出现“修改”“处理”“完成”等词就机械要求确认项目/);
  assert.match(prompt, /用户之前只是在讨论方案/);
  assert.deepEqual(Object.values(GLOBAL_ACTION), [
    'reply',
    'memory',
    'board_query',
    'board_analysis',
    'board_update',
    'board_update_and_dispatch',
    'task_status',
    'complete_today',
    'project_dispatch',
    'reset_context',
    'clarify',
  ]);
});

test('全局 AI 决策默认回退完整回答，只有明确项目分发才保留项目', () => {
  assert.deepEqual(normalizeGlobalDecision({ intent: 'chat', projectId: 'project-a', project: { id: 'project-a' } }), {
    intent: 'task',
    projectId: null,
    project: null,
    action: GLOBAL_ACTION.REPLY,
    taskType: 'query',
    isWrite: false,
  });

  assert.equal(normalizeGlobalDecision({ projectId: 'project-a', project: { id: 'project-a' } }).action, GLOBAL_ACTION.REPLY);
  assert.equal(normalizeGlobalDecision({
    action: GLOBAL_ACTION.PROJECT_DISPATCH,
    scaffoldRule: { command: 'create' },
  }).action, GLOBAL_ACTION.PROJECT_DISPATCH);

  const project = { id: 'project-a' };
  assert.deepEqual(normalizeGlobalDecision({
    action: GLOBAL_ACTION.PROJECT_DISPATCH,
    intent: 'task',
    projectId: 'project-a',
    project,
    taskType: 'code',
    isWrite: true,
  }), {
    action: GLOBAL_ACTION.PROJECT_DISPATCH,
    intent: 'task',
    projectId: 'project-a',
    project,
    taskType: 'code',
    isWrite: true,
  });
});

test('全局入口在任何业务正则前先执行 AI 决策', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');
  const start = source.indexOf('async function handleGlobalMessage');
  const end = source.indexOf('\nasync function handleMessage', start);
  const handler = source.slice(start, end);
  const decisionIndex = handler.indexOf('globalDecision = await route(');

  assert.ok(decisionIndex > 0);
  assert.ok(decisionIndex < handler.indexOf('action === GLOBAL_ACTION.RESET_CONTEXT'));
  assert.ok(decisionIndex < handler.indexOf('parseBoardUpdate(message)'));
  assert.ok(decisionIndex < handler.indexOf('action === GLOBAL_ACTION.BOARD_QUERY'));
  assert.doesNotMatch(handler, /if \(isProjectWorkRequest\(message\)\)/);
  assert.doesNotMatch(handler, /const routed = isRoutableProjectDecision\(decision\)/);
  assert.match(handler, /globalDecision\.scaffoldRule[\s\S]*?globalRouteDecision: globalDecision/);
  assert.match(handler, /action === GLOBAL_ACTION\.CLARIFY[\s\S]*?executionMessage:/);
  assert.match(handler, /decision\.action !== GLOBAL_ACTION\.PROJECT_DISPATCH[\s\S]*?globalRouteDecision: decision/);
  assert.match(handler, /GLOBAL_ACTION\.BOARD_UPDATE_AND_DISPATCH/);
  assert.match(handler, /globalDecision\.project[\s\S]*?mentionedProject/);
  assert.doesNotMatch(handler, /dispatchAfter: update\.dispatchAfter === true \|\| \/\(然后/);
  assert.match(handler, /dispatchAfter: action === GLOBAL_ACTION\.BOARD_UPDATE_AND_DISPATCH/);
  assert.match(handler, /if \(pendingUpdate && isBoardUpdateConfirmation\(message\)\)/);
  assert.match(handler, /if \(pendingChoice\)/);
  assert.match(handler, /forceTaskBoardQuery: true/);
});

test('项目续接分类仅使用上一任务理解本次请求', () => {
  const prompt = buildPrompt('解释页签实现', [{ id: 'project-a', path: '/tmp/project-a' }], {
    followUpContext: '修复页签拖拽问题',
  });
  assert.match(prompt, /【项目续接上下文[^\n]*】\n修复页签拖拽问题/);
  assert.match(prompt, /请根据本次请求而非上次任务判断 taskType 和 isWrite/);
  assert.match(prompt, /【收到的消息】\n解释页签实现/);
});

test('主进程项目续接在执行入口分类，覆盖固定项目和粘性项目', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');
  const start = source.indexOf('async function handleMessage');
  const handler = source.slice(start);
  assert.match(handler, /buildPinnedProjectDispatch\(/);
  assert.match(handler, /lastProject[\s\S]*?resolveFollowUpIsWrite\(followUpAgent\)/);
  assert.match(handler, /directDispatch = await resolveProjectTurnDispatch\([\s\S]*?r = await processMessage\(/);
});
