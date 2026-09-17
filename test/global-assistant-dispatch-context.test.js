'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {
  buildBoardDispatchPrompt,
  isTaskStatusQuery,
  resolveStatusBoardTasks,
} = require('../lib/global-assistant');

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
