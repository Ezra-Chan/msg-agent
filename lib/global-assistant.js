'use strict';

const TASK_BOARD_FIELDS = require('../app/task-board/fields.json');
const STATUSES = require('../app/task-board/statuses.json');
const { localDateText, selectTaskBoardTasks, taskBoardPeriod, tasksStartingOnDate } = require('./task-board-query');

const ASSISTANT_KIND = Object.freeze({
  REPLY: 'reply',
  BOARD_QUERY: 'board_query',
  BOARD_UPDATE: 'board_update',
  BATCH_CONFIRM: 'batch_confirm',
  PROJECT_CONFIRM: 'project_confirm',
  DISPATCH: 'dispatch',
  STATUS: 'status',
});
const WRITABLE_LABELS = Object.freeze({
  devStatus: '个人状态',
  progress: '进度',
  priority: '优先级',
  product: '产品',
  docLink: '需求文档',
  apiDocLink: '接口文档',
  highFidelityLink: '高保真',
  remark: '备注',
});
const XQ_FIELD_PATTERN = /(所属系统|系统名称|需求名称|需求编号|项目名称|版本名称|开发开始|开发结束|联调开始|联调结束|测试开始|测试结束|上线日期|工作量|前端负责人|后端负责人|测试负责人|XQ状态|平台状态)/i;
const WRITE_VERB_PATTERN = /(设置|修改|更新|写入|补充|填写|改成|改为|替换|覆盖|追加)/;
const OVERRIDE_PATTERN = /(改成|改为|替换|覆盖|强制更新)/;
const CONFIRM_PATTERN = /^(确认|确定|好的?|可以|是|覆盖|替换|继续)(覆盖|更新|写入)?[。！!]?$/i;
const DISPATCH_CONFIRM_PATTERN = /^(确认|确定|好的?|可以|是|就这个|用这个项目|确认分发|继续)[。！!]?$/i;
const GENERAL_PROJECT_ID = '__general__';

function fieldLabel(field) {
  return WRITABLE_LABELS[field] || field;
}

function urlsAfterLabel(message, label) {
  const index = message.indexOf(label);
  if (index < 0) return '';
  const tail = message.slice(index + label.length);
  const nextLabelIndex = ['需求文档', '接口文档', '高保真', '备注', '进度', '优先级', '产品', '个人状态']
    .filter((candidate) => candidate !== label)
    .map((candidate) => tail.indexOf(candidate))
    .filter((candidateIndex) => candidateIndex >= 0)
    .sort((left, right) => left - right)[0];
  const segment = nextLabelIndex === undefined ? tail : tail.slice(0, nextLabelIndex);
  return [...new Set(segment.match(/https?:\/\/[^\s，。；;]+/gi) || [])].join('\n');
}

function parseBoardUpdate(message) {
  const text = String(message || '').trim();
  if (!WRITE_VERB_PATTERN.test(text) && !/(是|为|：|:)/.test(text)) return null;
  if (XQ_FIELD_PATTERN.test(text) && WRITE_VERB_PATTERN.test(text)) {
    return { forbidden: true, reason: '该字段来自 XQ，只能读取，不能从全局助理写回。' };
  }
  const fields = {};
  for (const [field, label] of [['docLink', '需求文档'], ['apiDocLink', '接口文档'], ['highFidelityLink', '高保真']]) {
    const value = urlsAfterLabel(text, label);
    if (value) fields[field] = value;
  }
  const progress = text.match(/进度(?:设置|更新|修改|改)?(?:为|到|成|：|:)?\s*(\d{1,3})%?/);
  if (progress) fields.progress = Number(progress[1]);
  const priority = text.match(/优先级(?:设置|更新|修改|改)?(?:为|到|成|：|:)?\s*(P[0-3])/i);
  if (priority) fields.priority = priority[1].toUpperCase();
  const statusValues = STATUSES.map((item) => item.value).sort((left, right) => right.length - left.length);
  const status = text.match(new RegExp(`(?:个人状态|开发状态|状态)(?:设置|更新|修改|改)?(?:为|到|成|：|:)?\\s*(${statusValues.join('|')})`));
  if (status) fields.devStatus = status[1];
  const product = text.match(/产品(?:设置|更新|修改|改)?(?:为|到|成|：|:)\s*([^，。；;\n]+)/);
  if (product) fields.product = product[1].trim();
  const remark = text.match(/备注(?:追加|补充|设置|更新|修改|改|替换|覆盖)?(?:为|是|：|:)?\s*([^\n]+)/);
  if (remark) fields.remark = remark[1].trim();
  if (!Object.keys(fields).length) return null;
  return { fields, explicitOverride: OVERRIDE_PATTERN.test(text) };
}

function taskSearchText(task) {
  return [task.id, task.platformId, task.requirementCode, task.requirementName, task.projectName, task.systemName]
    .filter(Boolean).map(String);
}

function matchBoardTasks(message, tasks) {
  const text = String(message || '').toLowerCase();
  return (Array.isArray(tasks) ? tasks : []).filter((task) => taskSearchText(task).some((value) => text.includes(value.toLowerCase())));
}

function ordinalIndex(message) {
  const match = String(message || '').match(/第\s*([零一二两三四五六七八九十百\d]+)\s*(?:个|条|项)/);
  if (!match) return null;
  if (/^\d+$/.test(match[1])) return Number(match[1]) - 1;
  const digits = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (match[1] === '十') return 9;
  const parts = match[1].split('十');
  const number = parts.length === 2
    ? (parts[0] ? digits[parts[0]] : 1) * 10 + (parts[1] ? digits[parts[1]] : 0)
    : digits[match[1]];
  return Number.isFinite(number) ? number - 1 : null;
}

function contextualBoardTasks(message, boardData, context = {}) {
  const tasks = Array.isArray(boardData?.tasks) ? boardData.tasks : [];
  let candidates = [];
  if (taskBoardPeriod(message)) {
    candidates = selectTaskBoardTasks(boardData, message).matches.map(({ task }) => task);
  } else if (Array.isArray(context.taskIds)) {
    const tasksById = new Map(tasks.map((task) => [String(task.id), task]));
    candidates = context.taskIds.map((id) => tasksById.get(String(id))).filter(Boolean);
  }
  const index = ordinalIndex(message);
  if (index !== null) return candidates[index] ? [candidates[index]] : [];
  return /(刚才|上面|前面)(?:查到|提到|说到|列出)?的?(?:那个|这个)?(?:任务|需求)|(?:这个|该)(?:任务|需求)/.test(String(message || ''))
    ? candidates
    : [];
}

function finishBoardUpdate(parsed, task) {
  const fields = { ...parsed.fields };
  if (fields.remark && task.remark && !parsed.explicitOverride) {
    fields.remark = `${task.remark}\n[${localDateText()}] ${fields.remark}`;
  }
  const conflicts = Object.entries(fields).filter(([field, value]) => {
    const current = task[field];
    return field !== 'remark' && current !== undefined && current !== null && current !== '' && String(current) !== String(value);
  }).map(([field, value]) => ({ field, label: fieldLabel(field), before: task[field], after: value }));
  return { ...parsed, fields, task, conflicts };
}

function resolveBoardUpdate(message, boardData, context = {}) {
  const parsed = parseBoardUpdate(message);
  if (!parsed || parsed.forbidden) return parsed;
  const directMatches = matchBoardTasks(message, boardData?.tasks);
  const contextualMatches = contextualBoardTasks(message, boardData, context);
  const matches = ordinalIndex(message) !== null
    ? contextualMatches
    : directMatches.length ? directMatches : contextualMatches;
  if (!matches.length) return { ...parsed, needsTarget: true };
  const requirementOnly = Object.keys(parsed.fields).every((field) => TASK_BOARD_FIELDS.requirementShared.includes(field));
  const platformIds = new Set(matches.map((task) => String(task.platformId || '')).filter(Boolean));
  if (matches.length > 1 && !(requirementOnly && platformIds.size === 1)) {
    return { ...parsed, candidates: matches.map((task) => ({ id: task.id, title: task.requirementName || task.content || task.id, systemName: task.systemName || '' })) };
  }
  return finishBoardUpdate(parsed, matches[0]);
}

function pendingBoardUpdate(messages) {
  const last = [...(Array.isArray(messages) ? messages : [])].reverse().find((item) => item.role === 'agent');
  return last?.assistantData?.pendingBoardUpdate || null;
}

function pendingBoardChoice(messages) {
  const last = [...(Array.isArray(messages) ? messages : [])].reverse().find((item) => item.role === 'agent');
  return last?.assistantData?.pendingBoardChoice || null;
}

function pendingBatchDispatch(messages) {
  const last = [...(Array.isArray(messages) ? messages : [])].reverse().find((item) => item.role === 'agent');
  return last?.assistantKind === ASSISTANT_KIND.BATCH_CONFIRM && !last.assistantData?.resolved
    ? { messageId: last.id, ...last.assistantData?.pendingBatchDispatch }
    : null;
}

function recentBoardQuery(messages) {
  const match = [...(Array.isArray(messages) ? messages : [])].reverse().find((item) => (
    item.role === 'agent' && Array.isArray(item.assistantData?.taskIds) && item.assistantData.taskIds.length
  ));
  return match ? { taskIds: match.assistantData.taskIds, period: match.assistantData.period || null } : null;
}

function resolveStatusBoardTasks(message, boardData, context = {}) {
  const tasks = Array.isArray(boardData?.tasks) ? boardData.tasks : [];
  const directMatches = matchBoardTasks(message, tasks);
  if (directMatches.length) return directMatches;

  const tasksById = new Map();
  for (const task of tasks) {
    if (task.id != null) tasksById.set(String(task.id), task);
    if (task.platformId != null) tasksById.set(String(task.platformId), task);
  }
  const contextualTasks = [...new Set((context.taskIds || []).map((id) => tasksById.get(String(id))).filter(Boolean))];
  const index = ordinalIndex(message);
  if (index !== null) return contextualTasks[index] ? [contextualTasks[index]] : [];
  if (/(这些|全部|所有|它们|分别|各个)(?:任务|需求|会话)?/.test(String(message || ''))) return contextualTasks;
  return contextualTasks.length === 1 ? contextualTasks : [];
}

function resolveDispatchBoardTask(message, boardData, context = {}) {
  const text = String(message || '').toLowerCase();
  const tasks = Array.isArray(boardData?.tasks) ? boardData.tasks : [];
  const scoredTasks = tasks
    .map((task) => {
      const strongFields = [task.id, task.platformId, task.requirementCode].filter(Boolean).map(String);
      const descriptiveFields = [task.requirementName, task.projectName, task.systemName].filter(Boolean).map(String);
      const score = strongFields.filter((value) => text.includes(value.toLowerCase())).length * 100
        + descriptiveFields.filter((value) => text.includes(value.toLowerCase())).length * 10;
      return { task, score };
    })
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score);

  if (scoredTasks.length && (scoredTasks.length === 1 || scoredTasks[0].score > scoredTasks[1].score)) {
    return scoredTasks[0].task;
  }
  const contextualTasks = resolveStatusBoardTasks(message, boardData, context);
  return contextualTasks.length === 1 ? contextualTasks[0] : null;
}

function matchBoardTaskConversations(conversations, tasks) {
  const taskList = Array.isArray(tasks) ? tasks : [];
  if (!taskList.length) return [];
  const taskIds = new Set(taskList.flatMap((task) => [task.id, task.platformId]).filter(Boolean).map(String));
  const taskNames = taskList.flatMap((task) => {
    const stableNames = [task.requirementCode, task.requirementName].filter(Boolean);
    return stableNames.length ? stableNames : [task.content];
  })
    .filter(Boolean)
    .map((value) => String(value).toLowerCase());
  return (Array.isArray(conversations) ? conversations : []).filter((item) => {
    const detail = item.detail || item;
    if (item.globalEntry || item.selfDev || detail.globalEntry || detail.selfDev || (item.lastProject || detail.lastProject) === GENERAL_PROJECT_ID) return false;
    const dispatchedTaskIds = (detail.messages || []).flatMap((message) => [
      message.assistantData?.sourceTaskId,
      message.assistantData?.dispatchId,
    ]).filter(Boolean).map(String);
    if (dispatchedTaskIds.some((id) => taskIds.has(id))) return true;
    const searchText = [item.title, item.alias, detail.title, detail.alias]
      .concat((detail.messages || []).filter((message) => message.role === 'user').map((message) => message.text))
      .filter(Boolean)
      .join('\n')
      .toLowerCase();
    return taskNames.some((name) => searchText.includes(name));
  });
}

function resolveBoardChoice(message, pending, boardData) {
  if (!pending || !Array.isArray(pending.candidateIds)) return null;
  const tasksById = new Map((Array.isArray(boardData?.tasks) ? boardData.tasks : []).map((task) => [String(task.id), task]));
  const tasks = pending.candidateIds.map((id) => tasksById.get(String(id))).filter(Boolean);
  const index = ordinalIndex(message);
  const direct = matchBoardTasks(message, tasks);
  const task = index !== null ? tasks[index] : direct[0];
  if (!task) return null;
  return {
    ...finishBoardUpdate({ fields: pending.fields || {}, explicitOverride: !!pending.explicitOverride }, task),
    dispatchAfter: !!pending.dispatchAfter,
  };
}

function pendingProjectDispatch(messages) {
  const last = [...(Array.isArray(messages) ? messages : [])].reverse().find((item) => item.role === 'agent');
  return last?.assistantKind === ASSISTANT_KIND.PROJECT_CONFIRM && !last.assistantData?.resolved
    ? { messageId: last.id, ...last.assistantData?.pendingDispatch }
    : null;
}

function isBoardUpdateConfirmation(message) {
  return CONFIRM_PATTERN.test(String(message || '').trim());
}

function isDispatchConfirmation(message) {
  return DISPATCH_CONFIRM_PATTERN.test(String(message || '').trim());
}

function isProjectWorkRequest(message) {
  return /(实现|新增|增加|开发|修改|修复|处理|完成|执行|发布|上线|提交|推送|部署|重构|改造)/.test(String(message || ''));
}

function isResetGlobalContextCommand(message) {
  return /^(请|帮我)?(新开会话|重新开始|清空上下文|丢弃上下文|忘掉之前的对话)[。！!]?$/i.test(String(message || '').replace(/\s+/g, ''));
}

function isCompleteTodayCommand(message) {
  const text = String(message || '').replace(/[\s，。！？、,.!?]/g, '');
  return /^(请|帮我|麻烦)?(开始|处理|完成|执行)(一下)?(我)?今天(开始)?的?(任务|需求)$/.test(text);
}

function buildBoardTaskPrompt(task) {
  const value = (field) => task[field] || '未提供';
  return [
    `请完成需求：${value('requirementName')}`,
    `需求编号：${value('requirementCode')}`,
    `所属系统：${value('systemName')}`,
    `所属项目：${value('projectName')}`,
    `主要功能：${value('mainFunction')}`,
    `开始日期：${value('startDate')}`,
    `截止日期：${value('deadline')}`,
    `接口文档：${value('apiDocLink')}`,
    `需求文档：${value('docLink')}`,
    `高保真链接：${value('highFidelityLink')}`,
    `备注：${value('remark')}`,
  ].join('\n');
}

function buildBoardDispatchPrompt(task, message) {
  const instruction = String(message || '').trim();
  return `${buildBoardTaskPrompt(task)}${instruction ? `\n\n用户本次要求：${instruction}` : ''}`;
}

function buildBoardAnalysisPrompt(message, boardData, tasks, codeRoot) {
  const matchedTasks = Array.isArray(tasks) ? tasks : [];
  const boardMeta = {
    cachedAt: boardData?.cachedAt || null,
    cacheReason: boardData?.cacheReason || null,
  };
  return [
    '【用户原始问题】',
    String(message || '').trim(),
    '',
    '【当前任务看板匹配数据】',
    matchedTasks.length ? JSON.stringify(matchedTasks, null, 2) : '当前看板快照未匹配到明确任务，请结合源码和上下文继续排查。',
    '',
    '【看板缓存信息】',
    JSON.stringify(boardMeta, null, 2),
    ...(codeRoot ? ['', '【msg-agent 源码目录】', codeRoot] : []),
    '',
    '【分析要求】',
    '- 这是看板字段来源、计算规则或展示异常的解释/排查问题，不是按日期列出任务。',
    '- 请完整理解用户问题，结合真实任务数据分析；必要时检查任务看板的数据加载、字段映射、日期聚合与展示代码。',
    '- 明确说明当前值来自哪个原始字段或数据源、为何显示成该日期、是否经过计算或聚合；不要只返回该日期有哪些任务。',
  ].join('\n');
}

function todayStartTasks(boardData, date = new Date()) {
  const grouped = new Map();
  for (const task of tasksStartingOnDate(boardData?.tasks, localDateText(date)).filter((item) => item.requirementName || item.content)) {
    const key = String(task.platformId || task.id);
    const previous = grouped.get(key);
    if (!previous) {
      grouped.set(key, { ...task });
      continue;
    }
    previous.systemName = [...new Set([previous.systemName, task.systemName].filter(Boolean))].join('、');
    previous.mainFunction = [...new Set([previous.mainFunction, task.mainFunction].filter(Boolean))].join('；');
    for (const field of TASK_BOARD_FIELDS.requirementShared) {
      if (!previous[field] && task[field]) previous[field] = task[field];
    }
  }
  return [...grouped.values()];
}

function isTaskStatusQuery(message) {
  const text = String(message || '').replace(/[\s，。！？、,.!?]/g, '');
  const hasTaskReference = /(任务|需求|会话|刚才|派出|分发)/.test(text)
    || /第[零一二两三四五六七八九十百\d]+(?:个|条|项)/.test(text);
  const asksStatus = /(状态|进度|怎么样|完成了吗|做完了吗|是否完成|做到哪|结果)/.test(text)
    || /(完成|做完).{0,12}(确认|看看|查下|看下)/.test(text);
  return hasTaskReference && asksStatus && !WRITE_VERB_PATTERN.test(text);
}

function formatDispatchedStatus(conversations, query = '') {
  const text = String(query || '');
  let items = Array.isArray(conversations) ? conversations : [];
  if (/今天/.test(text)) items = items.filter((item) => String(item.createdAt || '').slice(0, 10) === localDateText());
  const explicitMatches = items.filter((item) => [item.title, item.lastProject].filter(Boolean).some((value) => text.toLowerCase().includes(String(value).toLowerCase())));
  if (explicitMatches.length) items = explicitMatches;
  if (!items.length) return '没有找到匹配的已分发任务。';
  const labels = { running: '执行中', needs_input: '等待你确认', executed: '已完成', dispatch_error: '执行失败', aborted: '已停止' };
  return `找到 ${items.length} 个相关任务会话：\n${items.map((item, index) => `${index + 1}. ${item.title || '未命名任务'} · ${labels[item.lastStatus] || item.lastStatus || '等待执行'}${item.lastProject ? ` · ${item.lastProject}` : ''}`).join('\n')}`;
}

module.exports = {
  ASSISTANT_KIND,
  GENERAL_PROJECT_ID,
  buildBoardAnalysisPrompt,
  buildBoardDispatchPrompt,
  buildBoardTaskPrompt,
  fieldLabel,
  formatDispatchedStatus,
  isBoardUpdateConfirmation,
  isCompleteTodayCommand,
  isDispatchConfirmation,
  isProjectWorkRequest,
  isResetGlobalContextCommand,
  isTaskStatusQuery,
  matchBoardTaskConversations,
  matchBoardTasks,
  parseBoardUpdate,
  pendingBatchDispatch,
  pendingBoardUpdate,
  pendingBoardChoice,
  pendingProjectDispatch,
  recentBoardQuery,
  resolveDispatchBoardTask,
  resolveStatusBoardTasks,
  resolveBoardChoice,
  resolveBoardUpdate,
  todayStartTasks,
};
