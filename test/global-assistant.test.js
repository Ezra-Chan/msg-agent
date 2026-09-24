'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildBoardAnalysisPrompt,
  buildBoardTaskPrompt,
  formatDispatchedStatus,
  isBoardUpdateConfirmation,
  isCompleteTodayCommand,
  isResetGlobalContextCommand,
  matchBoardTaskConversations,
  parseBoardUpdate,
  pendingBatchDispatch,
  recentBoardQuery,
  resolveBoardChoice,
  resolveBoardUpdate,
  resolveStatusBoardTasks,
  todayStartTasks,
} = require('../lib/global-assistant');

test('识别本地字段更新并拒绝 XQ 字段写回', () => {
  assert.deepEqual(parseBoardUpdate('把需求 A 的接口文档更新为 https://example.com/api'), {
    fields: { apiDocLink: 'https://example.com/api' },
    explicitOverride: false,
  });
  assert.equal(parseBoardUpdate('把需求名称改成新名称').forbidden, true);
  assert.equal(isBoardUpdateConfirmation('确认覆盖'), true);
});

test('看板字段冲突要求确认，明确覆盖则直接更新', () => {
  const board = { tasks: [{ id: 'task-1', platformId: 'req-1', requirementName: '需求 A', apiDocLink: 'https://old.example.com' }] };
  const pending = resolveBoardUpdate('需求 A 的接口文档更新为 https://new.example.com', board);
  assert.equal(pending.task.id, 'task-1');
  assert.equal(pending.conflicts.length, 1);

  const overwrite = resolveBoardUpdate('把需求 A 的接口文档覆盖为 https://new.example.com', board);
  assert.equal(overwrite.explicitOverride, true);
});

test('完成今天任务只选择今天开始的需求并组装完整资料', () => {
  const tasks = todayStartTasks({ tasks: [
    { id: 'today', requirementName: '今日需求', startDate: '2026-09-16', systemName: '系统 A', apiDocLink: 'https://api.example.com' },
    { id: 'old', requirementName: '旧需求', startDate: '2026-09-15' },
  ] }, new Date(2026, 8, 16));
  assert.deepEqual(tasks.map((task) => task.id), ['today']);
  assert.equal(isCompleteTodayCommand('完成今天的任务'), true);
  assert.equal(isResetGlobalContextCommand('丢弃上下文'), true);
  assert.match(buildBoardTaskPrompt(tasks[0]), /所属系统：系统 A/);
  assert.match(buildBoardTaskPrompt(tasks[0]), /接口文档：https:\/\/api\.example\.com/);
  assert.match(buildBoardTaskPrompt(tasks[0]), /高保真链接：未提供/);
});

test('看板字段溯源问题携带匹配任务数据进入完整分析', () => {
  const prompt = buildBoardAnalysisPrompt(
    '为什么这个需求的联调时间会到9月22号，从哪里获取的数据',
    { cachedAt: '2026-09-17T10:00:00.000Z', cacheReason: 'remote' },
    [{ requirementName: '十一黄金月观星台看板', debugEndDate: '2026-09-22', platformId: 'xq-1' }],
    '/Users/example/msg-agent',
  );

  assert.match(prompt, /用户原始问题/);
  assert.match(prompt, /十一黄金月观星台看板/);
  assert.match(prompt, /debugEndDate/);
  assert.match(prompt, /不是按日期列出任务/);
  assert.match(prompt, /不要只返回该日期有哪些任务/);
  assert.match(prompt, /\/Users\/example\/msg-agent/);
});

test('全局助理汇总已分发项目会话状态', () => {
  const result = formatDispatchedStatus([
    { title: '需求 A', lastStatus: 'running', lastProject: 'project-a' },
    { title: '需求 B', lastStatus: 'executed', lastProject: 'project-b' },
  ]);
  assert.match(result, /需求 A · 执行中 · project-a/);
  assert.match(result, /需求 B · 已完成 · project-b/);
});

test('看板更新可引用最近查询结果和序号', () => {
  const board = {
    tasks: [
      { id: 'task-1', requirementName: '需求 A', progress: 10 },
      { id: 'task-2', requirementName: '需求 B', progress: 20 },
    ],
  };
  const context = recentBoardQuery([{
    role: 'agent',
    assistantKind: 'board_query',
    assistantData: { taskIds: ['task-2', 'task-1'] },
  }]);
  const update = resolveBoardUpdate('第 1 个任务进度改成 60%', board, context);
  assert.equal(update.task.id, 'task-2');
  assert.equal(update.fields.progress, 60);
  assert.equal(update.conflicts.length, 1);

  const single = resolveBoardUpdate('刚才那个需求的高保真补充为 https://example.com/design', board, { taskIds: ['task-1'] });
  assert.equal(single.task.id, 'task-1');
  assert.equal(single.fields.highFidelityLink, 'https://example.com/design');
});

test('多候选看板更新可按后续序号继续', () => {
  const board = {
    tasks: [
      { id: 'task-1', projectName: '项目 A', requirementName: '需求 A' },
      { id: 'task-2', projectName: '项目 A', requirementName: '需求 B' },
    ],
  };
  const pending = resolveBoardUpdate('项目 A 的进度改成 30%', board);
  assert.equal(pending.candidates.length, 2);
  const selected = resolveBoardChoice('第 2 个', {
    candidateIds: pending.candidates.map((item) => item.id),
    fields: pending.fields,
    explicitOverride: pending.explicitOverride,
    dispatchAfter: true,
  }, board);
  assert.equal(selected.task.id, 'task-2');
  assert.equal(selected.fields.progress, 30);
  assert.equal(selected.dispatchAfter, true);
});

test('批量分发确认只读取最近未解决的确认卡', () => {
  const pending = pendingBatchDispatch([{
    id: 'message-1',
    role: 'agent',
    assistantKind: 'batch_confirm',
    assistantData: { pendingBatchDispatch: { message: '完成今天的任务' } },
  }]);
  assert.deepEqual(pending, { messageId: 'message-1', message: '完成今天的任务' });
  assert.equal(pendingBatchDispatch([{
    role: 'agent',
    assistantKind: 'batch_confirm',
    assistantData: { resolved: true, pendingBatchDispatch: { message: '完成今天的任务' } },
  }]), null);
});

test('看板任务状态可匹配手动创建的项目会话并排除闲聊会话', () => {
  const tasks = [{ id: 'sched_1256', requirementName: '京东家装数据对接有数' }];
  const conversations = [
    {
      id: 'project-conversation',
      title: '开始做明天有数的一个需求：京东家装数据对接有数',
      lastProject: 'youshu-web',
      lastStatus: 'executed',
      detail: { messages: [{ role: 'user', text: '开始处理京东家装数据对接有数' }] },
    },
    {
      id: 'general-conversation',
      title: '💬 闲聊 · 今天和明天的任务是什么',
      lastProject: '__general__',
      lastStatus: 'executed',
      detail: { messages: [{ role: 'user', text: '京东家装数据对接有数现在是什么状态' }] },
    },
  ];

  assert.deepEqual(matchBoardTaskConversations(conversations, tasks).map((item) => item.id), ['project-conversation']);
});

test('状态查询先按当前提问限定看板任务且多任务指代不明确时不猜测', () => {
  const boardData = { tasks: [
    { id: 'task-a', requirementName: '需求 A' },
    { id: 'task-b', requirementName: '需求 B' },
    { id: 'task-c', requirementName: '需求 C' },
  ] };
  const context = { taskIds: ['task-b', 'task-a'] };

  assert.deepEqual(resolveStatusBoardTasks('需求 A 现在是什么状态', boardData, context).map((task) => task.id), ['task-a']);
  assert.deepEqual(resolveStatusBoardTasks('第 1 个任务现在是什么状态', boardData, context).map((task) => task.id), ['task-b']);
  assert.deepEqual(resolveStatusBoardTasks('这些任务分别是什么状态', boardData, context).map((task) => task.id), ['task-b', 'task-a']);
  assert.deepEqual(resolveStatusBoardTasks('这个任务现在是什么状态', boardData, context), []);
  assert.deepEqual(resolveStatusBoardTasks('这个任务现在是什么状态', boardData, { taskIds: ['task-c'] }).map((task) => task.id), ['task-c']);
});

test('有最近看板上下文时状态查询不回退全部历史分发会话', () => {
  const mainSource = require('node:fs').readFileSync('app/main.js', 'utf8');
  const statusBranch = mainSource.slice(mainSource.indexOf('if (action === GLOBAL_ACTION.TASK_STATUS)'), mainSource.indexOf('if (action === GLOBAL_ACTION.COMPLETE_TODAY)'));
  assert.match(statusBranch, /if \(context\?\.taskIds\?\.length\)/);
  assert.match(statusBranch, /else \{\s*items = dispatchedConversations\(entryConversation\.id\);\s*\}/);
  assert.doesNotMatch(statusBranch, /if \(!items\.length\) items = dispatchedConversations/);
});
