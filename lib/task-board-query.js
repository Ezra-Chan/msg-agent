'use strict';

const TASK_BOARD_STATUSES = require('../app/task-board/statuses.json');

const TASK_FIELDS = Object.freeze([
  ['id', '任务 ID'], ['requirementCode', '需求编号'], ['requirementName', '需求名称'],
  ['content', '任务内容'], ['projectName', '项目'], ['versionName', '版本'], ['systemName', '系统'],
  ['mainFunction', '主要功能'], ['mainProduct', '一号位'], ['frontendDev', '前端'],
  ['backendDev', '后端'], ['tester', '测试'], ['workload', '工作量'], ['xqStatus', '平台状态'],
  ['devStatus', '个人状态'], ['progress', '进度'], ['startDate', '开发开始'], ['deadline', '开发结束'],
  ['debugStartDate', '联调开始'], ['debugEndDate', '联调结束'], ['testStartDate', '测试开始'],
  ['testEndDate', '测试结束'], ['releaseDate', '上线日期'], ['priority', '优先级'], ['product', '产品'],
  ['docLink', '需求文档'], ['apiDocLink', '接口文档'], ['highFidelityLink', '高保真'], ['remark', '备注'],
  ['platformId', '平台任务 ID'], ['xqLinked', '已关联平台'], ['isCustom', '个人自建任务'],
  ['myRoles', '我的排期角色'], ['roleName', '我的任务角色'], ['gid', '任务分组 ID'], ['sysIdx', '分组内序号'], ['sysCount', '分组任务数'],
]);

const TASK_STATUS_LABELS = Object.freeze(Object.fromEntries(
  TASK_BOARD_STATUSES.map(({ value, label }) => [value, label]),
));

const DATE_RANGES = Object.freeze([
  { label: '开发', start: 'startDate', end: 'deadline' },
  { label: '联调', start: 'debugStartDate', end: 'debugEndDate' },
  { label: '测试', start: 'testStartDate', end: 'testEndDate' },
]);
const QUERY_WORDS = /(任务|需求|安排|待办|排期)/;
const QUERY_ACTIONS = /(哪些|什么|查询|查|看看|看一下|告诉|列出|详情|信息|安排|有|做|状态|进度)/;
const EXECUTION_WORDS = /(实现|新增|增加|开发.{0,4}功能|修改.{0,4}代码|修复|完成.{0,8}(任务|需求)|开始.{0,8}(任务|需求))/;
const ANALYSIS_ACTIONS = /(为什么|为何|原因|怎么(?:会|算|来的|得到|获取)|如何(?:计算|得到|获取)|从哪(?:里)?(?:获取|读取|来)|哪(?:里)?来的|数据来源|字段来源|取值逻辑|计算逻辑|数据逻辑|依据)/;

function localDateText(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function normalizedDate(value) {
  const match = String(value || '').match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function addDays(date, days) {
  const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  result.setDate(result.getDate() + days);
  return result;
}

function startOfWeek(date) {
  const weekday = date.getDay() || 7;
  return addDays(date, 1 - weekday);
}

function explicitDate(year, month, day, reference) {
  const candidate = new Date(Number(year || reference.getFullYear()), Number(month) - 1, Number(day));
  if (candidate.getMonth() !== Number(month) - 1 || candidate.getDate() !== Number(day)) return null;
  return candidate;
}

function parseExplicitDates(text, reference) {
  const dates = [];
  const pattern = /(?:(\d{4})[年\-/])?(\d{1,2})[月\-/](\d{1,2})日?/g;
  for (const match of text.matchAll(pattern)) {
    const date = explicitDate(match[1], match[2], match[3], reference);
    if (date) dates.push(date);
  }
  const shortRange = text.match(/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日?\s*(?:到|至|~|～|—|－)\s*(\d{1,2})日?/);
  if (shortRange) {
    const end = explicitDate(shortRange[1], shortRange[2], shortRange[4], reference);
    if (end) dates.push(end);
  }
  return dates;
}

function taskBoardPeriod(message, reference = new Date()) {
  const text = String(message || '').replace(/[，。！？、,.!?]/g, '');
  const explicit = parseExplicitDates(text, reference);
  if (explicit.length) {
    const first = explicit[0];
    const last = explicit[explicit.length - 1];
    const start = first <= last ? first : last;
    const end = first <= last ? last : first;
    const startText = localDateText(start);
    const endText = localDateText(end);
    return { startDate: startText, endDate: endText, label: startText === endText ? startText : `${startText} 至 ${endText}` };
  }
  const relative = [
    [/大前天/, -3, '大前天'], [/前天/, -2, '前天'], [/(昨天|昨日)/, -1, '昨天'],
    [/后天/, 2, '后天'], [/(明天|明日)/, 1, '明天'],
  ].find(([pattern]) => pattern.test(text));
  if (relative) {
    const date = addDays(reference, relative[1]);
    const dateText = localDateText(date);
    return { startDate: dateText, endDate: dateText, label: `${relative[2]}（${dateText}）` };
  }
  if (/前几天/.test(text)) {
    return { startDate: localDateText(addDays(reference, -3)), endDate: localDateText(addDays(reference, -1)), label: '前几天' };
  }
  const recent = text.match(/(?:过去|近|最近)(\d{1,2})天/);
  if (recent) {
    const days = Math.max(1, Math.min(31, Number(recent[1])));
    return { startDate: localDateText(addDays(reference, 1 - days)), endDate: localDateText(reference), label: `最近 ${days} 天` };
  }
  const future = text.match(/(?:未来|接下来)(\d{1,2})天/);
  if (future) {
    const days = Math.max(1, Math.min(31, Number(future[1])));
    return { startDate: localDateText(addDays(reference, 1)), endDate: localDateText(addDays(reference, days)), label: `未来 ${days} 天` };
  }
  const daysAgo = text.match(/(\d{1,3})天前/);
  if (daysAgo) {
    const date = addDays(reference, -Math.min(365, Number(daysAgo[1])));
    const dateText = localDateText(date);
    return { startDate: dateText, endDate: dateText, label: `${daysAgo[1]} 天前（${dateText}）` };
  }
  const weekOffset = /下周/.test(text) ? 1 : /上周/.test(text) ? -1 : /本周|这周/.test(text) ? 0 : null;
  if (weekOffset !== null) {
    const start = addDays(startOfWeek(reference), weekOffset * 7);
    const end = addDays(start, 6);
    const label = weekOffset === 1 ? '下周' : weekOffset === -1 ? '上周' : '本周';
    return { startDate: localDateText(start), endDate: localDateText(end), label };
  }
  if (/今天|今日/.test(text)) {
    const date = localDateText(reference);
    return { startDate: date, endDate: date, label: `今天（${date}）` };
  }
  return null;
}

function taskStagesInRange(task, startDate, endDate) {
  const stages = DATE_RANGES.filter(({ start, end }) => {
    const taskStart = normalizedDate(task[start]);
    const taskEnd = normalizedDate(task[end]) || taskStart;
    return taskStart && taskStart <= endDate && taskEnd >= startDate;
  }).map(({ label }) => label);
  const releaseDate = normalizedDate(task.releaseDate);
  if (releaseDate && releaseDate >= startDate && releaseDate <= endDate) stages.push('上线');
  return stages;
}

function taskStagesOnDate(task, dateText) {
  return taskStagesInRange(task, dateText, dateText);
}

function tasksInRange(tasks, startDate, endDate) {
  return (Array.isArray(tasks) ? tasks : [])
    .map((task) => ({ task, stages: taskStagesInRange(task, startDate, endDate) }))
    .filter(({ stages }) => stages.length > 0);
}

function tasksOnDate(tasks, dateText) {
  return tasksInRange(tasks, dateText, dateText);
}

function tasksStartingOnDate(tasks, dateText) {
  return (Array.isArray(tasks) ? tasks : []).filter((task) => normalizedDate(task.startDate) === dateText);
}

function isTaskBoardQuery(message) {
  const text = String(message || '').replace(/[\s，。！？、,.!?]/g, '');
  if (!taskBoardPeriod(text) || EXECUTION_WORDS.test(text) || isTaskBoardAnalysisRequest(text)) return false;
  return (QUERY_WORDS.test(text) || /(?:今天|明天|昨天|前天|本周|上周|下周)(?:需要|要)做什么/.test(text))
    && QUERY_ACTIONS.test(text)
    && text.length < 120;
}

function isTaskBoardAnalysisRequest(message) {
  const text = String(message || '').replace(/[\s，。！？、,.!?]/g, '');
  return /(任务|需求|看板|排期|联调|测试|上线|日期|时间|字段)/.test(text)
    && ANALYSIS_ACTIONS.test(text);
}

function isTodayTaskQuery(message) {
  const period = taskBoardPeriod(message);
  const today = localDateText();
  return isTaskBoardQuery(message) && period?.startDate === today && period?.endDate === today;
}

function formatValue(value) {
  if (value === undefined || value === null || value === '') return '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'object') {
    try { return JSON.stringify(value); } catch (_) { return String(value); }
  }
  return String(value).replace(/\r?\n/g, '；');
}

function formatTaskFieldValue(field, value) {
  if (field === 'devStatus' && value) return TASK_STATUS_LABELS[value] || formatValue(value);
  return formatValue(value);
}

function selectTaskBoardTasks(boardData, message, reference = new Date()) {
  const period = typeof message === 'object' && message ? message : taskBoardPeriod(message, reference);
  if (!period) throw new Error('没有识别到要查询的日期');
  const sourceTasks = Array.isArray(boardData?.tasks) ? boardData.tasks : [];
  const messageText = typeof message === 'string' ? message : '';
  const mentionedProjects = [...new Set(sourceTasks.flatMap((task) => [task.projectName, task.systemName]).filter((value) => value && messageText.includes(value)))];
  const mentionedStatuses = [...new Set(sourceTasks.flatMap((task) => [task.devStatus, task.xqStatus]).filter((value) => (
    value && (messageText.includes(value) || messageText.includes(TASK_STATUS_LABELS[value] || ''))
  )))];
  const requestedStages = DATE_RANGES.map((item) => item.label).filter((label) => messageText.includes(label));
  if (messageText.includes('上线')) requestedStages.push('上线');
  let matches = tasksInRange(sourceTasks, period.startDate, period.endDate);
  if (mentionedProjects.length) matches = matches.filter(({ task }) => mentionedProjects.some((value) => task.projectName === value || task.systemName === value));
  if (mentionedStatuses.length) matches = matches.filter(({ task }) => mentionedStatuses.includes(task.devStatus) || mentionedStatuses.includes(task.xqStatus));
  if (requestedStages.length) matches = matches.filter(({ stages }) => stages.some((stage) => requestedStages.includes(stage)));
  return { period, matches, messageText };
}

function formatTaskBoardQuery(boardData, message, reference = new Date()) {
  const { period, matches, messageText } = selectTaskBoardTasks(boardData, message, reference);
  if (!matches.length) return `${period.label}任务看板中没有排期任务。`;
  const detailed = /详情|详细|全部字段|完整信息/.test(messageText) || typeof message === 'object';
  const knownFields = new Set(TASK_FIELDS.map(([key]) => key));
  const sections = matches.map(({ task, stages }, index) => {
    const title = task.requirementName || task.content || task.requirementCode || task.id || `任务 ${index + 1}`;
    const stageLabel = period.label.startsWith('今天（') && period.startDate === period.endDate ? '今日阶段' : '涉及阶段';
    const fields = detailed ? [
      [stageLabel, stages.join('、')], ...TASK_FIELDS.map(([key, label]) => [label, task[key], key]),
      ...Object.keys(task).filter((key) => !knownFields.has(key)).sort().map((key) => [key, task[key], key]),
    ] : [
      [stageLabel, stages.join('、')], ['个人状态', task.devStatus, 'devStatus'], ['项目', task.projectName],
      ['开发日期', [task.startDate, task.deadline].filter(Boolean).join(' 至 ')],
    ];
    return `### ${index + 1}. ${title}\n${fields.map(([label, value, key]) => `- ${label}：${formatTaskFieldValue(key, value)}`).join('\n')}`;
  });
  const cacheNote = boardData?.cached ? `\n\n> 当前展示缓存数据（${boardData.cachedAt || '时间未知'}）${boardData.cacheReason ? `：${boardData.cacheReason}` : ''}` : '';
  return `${period.label}共有 ${matches.length} 个任务：\n\n${sections.join('\n\n')}${cacheNote}`;
}

function formatTodayTasks(boardData, date = new Date()) {
  const dateText = localDateText(date);
  return formatTaskBoardQuery(boardData, { startDate: dateText, endDate: dateText, label: `今天（${dateText}）` }, date);
}

module.exports = {
  TASK_FIELDS,
  formatTaskBoardQuery,
  formatTodayTasks,
  isTaskBoardAnalysisRequest,
  isTaskBoardQuery,
  isTodayTaskQuery,
  localDateText,
  normalizedDate,
  selectTaskBoardTasks,
  taskBoardPeriod,
  taskStagesInRange,
  taskStagesOnDate,
  tasksInRange,
  tasksOnDate,
  tasksStartingOnDate,
};
