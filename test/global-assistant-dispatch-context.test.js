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
