'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {
  formatTaskBoardQuery,
  formatTodayTasks,
  isTaskBoardAnalysisRequest,
  isTaskBoardQuery,
  isTodayTaskQuery,
  localDateText,
  selectTaskBoardTasks,
  taskBoardPeriod,
  taskStagesOnDate,
  tasksOnDate,
} = require('../lib/task-board-query');

test('看板查询支持明天、前几天和指定日期范围', () => {
  const now = new Date(2026, 8, 16);
  assert.deepEqual(taskBoardPeriod('明天有哪些任务', now), {
    startDate: '2026-09-17',
    endDate: '2026-09-17',
    label: '明天（2026-09-17）',
  });
  assert.deepEqual(taskBoardPeriod('查看前几天的任务', now), {
    startDate: '2026-09-13',
    endDate: '2026-09-15',
    label: '前几天',
  });
  assert.deepEqual(taskBoardPeriod('查询9月18日到20日的排期', now), {
    startDate: '2026-09-18',
    endDate: '2026-09-20',
    label: '2026-09-18 至 2026-09-20',
  });
  assert.deepEqual(taskBoardPeriod('查看未来3天的任务', now), {
    startDate: '2026-09-17',
    endDate: '2026-09-19',
    label: '未来 3 天',
  });
  assert.equal(isTaskBoardQuery('明天有哪些任务'), true);
  assert.equal(isTaskBoardQuery('本周有哪些安排'), true);
  assert.equal(isTaskBoardQuery('这周有哪些安排'), true);
  assert.equal(isTaskBoardQuery('9月22号有哪些任务'), true);
  const analysisQuestion = '看下个人任务看板里，为什么会查出来【十一黄金月观星台看板】这个需求的联调时间会到9月22号，从哪里获取的数据';
  assert.equal(isTaskBoardAnalysisRequest(analysisQuestion), true);
  assert.equal(isTaskBoardQuery(analysisQuestion), false);
  const result = formatTaskBoardQuery({ tasks: [{ requirementName: '明日任务', devStatus: 'dev', startDate: '2026-09-17', deadline: '2026-09-18' }] }, '明天有哪些任务', now);
  assert.match(result, /明天（2026-09-17）共有 1 个任务/);
  assert.match(result, /个人状态：开发中/);
  assert.doesNotMatch(result, /个人状态：dev/);
});

test('看板查询返回稳定任务顺序供后续自然语言引用', () => {
  const selection = selectTaskBoardTasks({
    tasks: [
      { id: 'first', startDate: '2026-09-17', deadline: '2026-09-17' },
      { id: 'second', startDate: '2026-09-17', deadline: '2026-09-18' },
      { id: 'other', startDate: '2026-09-18', deadline: '2026-09-18' },
    ],
  }, '明天有哪些任务', new Date(2026, 8, 16));
  assert.deepEqual(selection.matches.map(({ task }) => task.id), ['first', 'second']);
});
const { processMessage } = require('../lib/pipeline');

test('识别用户直接查询今日任务的自然语言', () => {
  assert.equal(isTodayTaskQuery('我今天有哪些任务？'), true);
  assert.equal(isTodayTaskQuery('帮我查一下今日待办详情'), true);
  assert.equal(isTodayTaskQuery('今天要做什么'), true);
  assert.equal(isTodayTaskQuery('请实现“今天有哪些任务”的查询功能'), false);
  assert.equal(isTodayTaskQuery('明天有哪些任务'), false);
});

test('今日任务覆盖开发、联调、测试与上线排期', () => {
  const tasks = [
    { id: 'dev', startDate: '2026-09-14', deadline: '2026-09-16' },
    { id: 'debug', debugStartDate: '2026-09-15', debugEndDate: '2026-09-17' },
    { id: 'test', testStartDate: '2026-09-13', testEndDate: '2026-09-15' },
    { id: 'release', releaseDate: '2026-09-15' },
    { id: 'future', startDate: '2026-09-16', deadline: '2026-09-18' },
  ];

  assert.deepEqual(taskStagesOnDate(tasks[0], '2026-09-15'), ['开发']);
  assert.deepEqual(tasksOnDate(tasks, '2026-09-15').map(({ task }) => task.id), [
    'dev',
    'debug',
    'test',
    'release',
  ]);
});

test('今日任务回答展示看板全部字段和平台扩展字段', () => {
  const result = formatTodayTasks({
    tasks: [{
      id: 'task-1',
      requirementCode: '2026-001',
      requirementName: '任务查询',
      startDate: '2026-09-15',
      deadline: '2026-09-16',
      progress: 50,
      docLink: 'https://example.com/doc',
      platformExtra: '额外信息',
    }],
  }, new Date(2026, 8, 15));

  assert.match(result, /今天（2026-09-15）共有 1 个任务/);
  assert.match(result, /今日阶段：开发/);
  assert.match(result, /需求编号：2026-001/);
  assert.match(result, /进度：50/);
  assert.match(result, /接口文档：—/);
  assert.match(result, /platformExtra：额外信息/);
});

test('主进程将看板读取能力提供给普通 Agent 会话', () => {
  const controller = fs.readFileSync('app/browser/browser-controller.js', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  const pipeline = fs.readFileSync('lib/pipeline.js', 'utf8');

  assert.match(controller, /loadTaskBoard\(options\)\s*\{\s*return taskBoard\.load\(options\)/);
  assert.match(main, /loadTaskBoard: \(\) => browserController\.loadTaskBoard\(/);
  assert.match(main, /taskBoardQueryMessage: message/);
  assert.match(main, /action === GLOBAL_ACTION\.BOARD_ANALYSIS[\s\S]*?buildBoardAnalysisPrompt\(message, boardData, matchedTasks, CODE_ROOT\)/);
  assert.match(main, /executionMessage: analysisPrompt[\s\S]*?intent: 'task'[\s\S]*?taskType: 'query'/);
  assert.match(pipeline, /forceTaskBoardQuery \|\| \(!routeDecision && \(isTaskBoardQuery\(taskBoardMessage\)/);
});

test('消息管线直接读取看板回答，不进入项目路由', async () => {
  const today = localDateText();
  const result = await processMessage('我今天有哪些任务？', {
    loadTaskBoard: async () => ({
      tasks: [{
        id: 'pipeline-task',
        requirementName: '管线任务',
        releaseDate: today,
      }],
    }),
  });

  assert.equal(result.status, 'chat');
  assert.equal(result.decision.intent, 'task_board');
  assert.deepEqual(result.assistantData.taskIds, ['pipeline-task']);
  assert.match(result.result, /管线任务/);
  assert.match(result.result, /今日阶段：上线/);
});

test('AI 选择直接回答后不会再被看板关键词规则覆盖', async () => {
  let boardReads = 0;
  const result = await processMessage('我今天有哪些任务？', {
    routeDecision: {
      action: 'reply',
      intent: 'task',
      projectId: null,
      project: null,
      taskType: 'query',
      isWrite: false,
    },
    loadTaskBoard: async () => {
      boardReads += 1;
      return { tasks: [] };
    },
  });

  assert.equal(result.status, 'routed_only');
  assert.equal(boardReads, 0);
});

test('AI 选择看板能力后无需依赖关键词正则也会直接读取', async () => {
  const today = localDateText();
  const result = await processMessage('今天', {
    forceTaskBoardQuery: true,
    loadTaskBoard: async () => ({
      tasks: [{ id: 'ai-selected-task', requirementName: 'AI 选择的任务', releaseDate: today }],
    }),
  });

  assert.equal(result.status, 'chat');
  assert.equal(result.decision.intent, 'task_board');
  assert.deepEqual(result.assistantData.taskIds, ['ai-selected-task']);
});

test('本周安排通过消息管线直接读取看板', async () => {
  const today = localDateText();
  const result = await processMessage('本周有哪些安排', {
    loadTaskBoard: async () => ({ tasks: [{ id: 'weekly-task', requirementName: '本周任务', releaseDate: today }] }),
  });

  assert.equal(result.status, 'chat');
  assert.equal(result.decision.intent, 'task_board');
  assert.deepEqual(result.assistantData.taskIds, ['weekly-task']);
  assert.match(result.result, /本周共有 1 个任务/);
});

test('会话目标包装消息后仍按用户原话识别今日任务查询', async () => {
  const today = localDateText();
  const result = await processMessage('【当前会话持续目标】\n开发项目\n\n【本次请求】\n我今天有哪些任务？', {
    taskBoardQueryMessage: '我今天有哪些任务？',
    loadTaskBoard: async () => ({
      tasks: [{ id: 'wrapped-task', requirementName: '包装消息任务', releaseDate: today }],
    }),
  });

  assert.equal(result.decision.intent, 'task_board');
  assert.match(result.result, /包装消息任务/);
});
