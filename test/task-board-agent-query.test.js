'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {
  formatTodayTasks,
  isTodayTaskQuery,
  localDateText,
  taskStagesOnDate,
  tasksOnDate,
} = require('../lib/task-board-query');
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

  assert.match(controller, /loadTaskBoard\(\)\s*\{\s*return taskBoard\.load\(\)/);
  assert.match(main, /loadTaskBoard: \(\) => browserController\.loadTaskBoard\(\)/);
  assert.match(main, /taskBoardQueryMessage: message/);
  assert.match(pipeline, /isTodayTaskQuery\(taskBoardMessage\)/);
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
  assert.match(result.result, /管线任务/);
  assert.match(result.result, /今日阶段：上线/);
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
