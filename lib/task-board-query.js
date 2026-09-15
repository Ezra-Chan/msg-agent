'use strict';

const TASK_FIELDS = Object.freeze([
  ['id', '任务 ID'],
  ['requirementCode', '需求编号'],
  ['requirementName', '需求名称'],
  ['content', '任务内容'],
  ['projectName', '项目'],
  ['versionName', '版本'],
  ['systemName', '系统'],
  ['mainFunction', '主要功能'],
  ['mainProduct', '一号位'],
  ['frontendDev', '前端'],
  ['backendDev', '后端'],
  ['tester', '测试'],
  ['workload', '工作量'],
  ['xqStatus', '平台状态'],
  ['devStatus', '个人状态'],
  ['progress', '进度'],
  ['startDate', '开发开始'],
  ['deadline', '开发结束'],
  ['debugStartDate', '联调开始'],
  ['debugEndDate', '联调结束'],
  ['testStartDate', '测试开始'],
  ['testEndDate', '测试结束'],
  ['releaseDate', '上线日期'],
  ['priority', '优先级'],
  ['product', '产品'],
  ['docLink', '需求文档'],
  ['apiDocLink', '接口文档'],
  ['highFidelityLink', '高保真'],
  ['remark', '备注'],
  ['platformId', '平台任务 ID'],
  ['xqLinked', '已关联平台'],
  ['isCustom', '个人自建任务'],
  ['myRoles', '我的排期角色'],
  ['gid', '任务分组 ID'],
  ['sysIdx', '分组内序号'],
  ['sysCount', '分组任务数'],
]);

const DATE_RANGES = Object.freeze([
  { label: '开发', start: 'startDate', end: 'deadline' },
  { label: '联调', start: 'debugStartDate', end: 'debugEndDate' },
  { label: '测试', start: 'testStartDate', end: 'testEndDate' },
]);

function localDateText(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizedDate(value) {
  const match = String(value || '').match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function dateInRange(date, startValue, endValue) {
  const start = normalizedDate(startValue);
  const end = normalizedDate(endValue);
  if (start && end) return date >= start && date <= end;
  return date === (start || end);
}

function taskStagesOnDate(task, date) {
  const stages = DATE_RANGES
    .filter(({ start, end }) => dateInRange(date, task[start], task[end]))
    .map(({ label }) => label);
  if (normalizedDate(task.releaseDate) === date) stages.push('上线');
  return stages;
}

function tasksOnDate(tasks, date) {
  return (Array.isArray(tasks) ? tasks : [])
    .map((task) => ({ task, stages: taskStagesOnDate(task, date) }))
    .filter(({ stages }) => stages.length > 0);
}

function isTodayTaskQuery(message) {
  const text = String(message || '').replace(/[\s，。！？、,.!?]/g, '');
  if (!/(今天|今日)/.test(text)) return false;
  if (/(实现|新增|增加|开发.{0,4}功能|修改.{0,4}代码|修复)/.test(text)) return false;
  const mentionsTasks = /(任务|需求|工作安排|待办)/.test(text) || /今天(?:需要|要)做什么/.test(text);
  const asksForData = /(哪些|什么|查询|查|看看|看一下|告诉|列出|详情|信息|安排|有|做)/.test(text);
  return mentionsTasks && asksForData && text.length <= 80;
}

function formatValue(value) {
  if (value === undefined || value === null || value === '') return '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'object') {
    try { return JSON.stringify(value); } catch (_) { return String(value); }
  }
  return String(value).replace(/\r?\n/g, '；');
}

function formatTodayTasks(boardData, date = new Date()) {
  const dateText = localDateText(date);
  const matches = tasksOnDate(boardData && boardData.tasks, dateText);
  if (!matches.length) return `今天（${dateText}）任务看板中没有排期任务。`;

  const knownFields = new Set(TASK_FIELDS.map(([key]) => key));
  const sections = matches.map(({ task, stages }, index) => {
    const title = task.requirementName || task.content || task.requirementCode || task.id || `任务 ${index + 1}`;
    const fields = [
      ['今日阶段', stages.join('、')],
      ...TASK_FIELDS.map(([key, label]) => [label, task[key]]),
      ...Object.keys(task)
        .filter((key) => !knownFields.has(key))
        .sort()
        .map((key) => [key, task[key]]),
    ];
    return `### ${index + 1}. ${title}\n${fields.map(([label, value]) => `- ${label}：${formatValue(value)}`).join('\n')}`;
  });

  return `今天（${dateText}）共有 ${matches.length} 个任务：\n\n${sections.join('\n\n')}`;
}

module.exports = {
  TASK_FIELDS,
  formatTodayTasks,
  isTodayTaskQuery,
  localDateText,
  taskStagesOnDate,
  tasksOnDate,
};
