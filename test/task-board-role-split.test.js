'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { buildTasks } = require('../app/task-board/service');
const { TASK_FIELDS } = require('../lib/task-board-query');

function schedule(roles, extra = {}) {
  return {
    requirementId: 1392,
    versionId: '26.10',
    systemName: '观星台3.0',
    versionName: '26.10',
    integrationStartDate: '2026-09-20',
    integrationEndDate: '2026-09-22',
    roleItems: roles,
    ...extra,
  };
}

const backend = { roleKey: 'backend', roleName: '后端研发', ownerAccount: 'me', startDate: '2026-09-01', endDate: '2026-09-03', workload: 1, integrationStartDate: '2026-09-10', integrationEndDate: '2026-09-11' };
const frontend = { roleKey: 'frontend', roleName: '前端研发', ownerAccount: 'me', startDate: '2026-09-08', endDate: '2026-09-09', workload: 1, integrationStartDate: '2026-09-15', integrationEndDate: '2026-09-16' };

function build(tasks, localData = {}) {
  return buildTasks({
    erp: 'me',
    name: '我',
    requirements: [{ id: 1392, requirementYear: 2026, sequenceNumber: 1392, name: '逆向数据上观星台和有数平台', projectName: '有数', status: '测试中', versionSchedulePlans: [{ versionId: '26.10', scheduledOnlineTime: '2026-10-08' }] }],
    mineTasks: [],
    schedules: tasks,
    localData,
  });
}

test('前后端同属一个排期时拆成两行，各自使用自己的开发起止时间', () => {
  const tasks = build([schedule([backend, frontend])]);

  assert.equal(tasks.length, 2);
  assert.deepEqual(tasks.map((task) => task.id), ['sched_1392_backend', 'sched_1392_frontend']);
  assert.deepEqual(tasks.map((task) => task.roleName), ['后端', '前端']);
  assert.deepEqual(tasks.map((task) => task.startDate), ['2026-09-01', '2026-09-08']);
  assert.deepEqual(tasks.map((task) => task.deadline), ['2026-09-03', '2026-09-09']);
  assert.deepEqual(tasks.map((task) => task.workload), [1, 1]);
  assert.deepEqual(tasks.map((task) => task.sortStartDate), ['2026-09-01', '2026-09-08']);
  // 联调也按角色单独取，不取顶层产品排期
  assert.deepEqual(tasks.map((task) => [task.debugStartDate, task.debugEndDate]), [['2026-09-10', '2026-09-11'], ['2026-09-15', '2026-09-16']]);
  assert.deepEqual(tasks.map((task) => task.releaseDate), ['2026-10-08', '2026-10-08']);
  assert.deepEqual(tasks.map((task) => [task.gid, task.sysIdx, task.sysCount]), [['1392', 0, 1], ['1392', 0, 1]]);
});

test('拆分后的任务仍沿用旧的整行个人数据', () => {
  const tasks = build([schedule([backend, frontend])], {
    sched_1392: {
      devStatus: 'testing',
      remark: '沿用旧备注',
      priority: 'P1',
      statusHistory: [{ fromStatus: 'dev', toStatus: 'testing', changedAt: '2026-09-05T08:00:00.000Z' }],
    },
  });

  assert.deepEqual(tasks.map((task) => task.devStatus), ['testing', 'testing']);
  assert.deepEqual(tasks.map((task) => task.remark), ['沿用旧备注', '沿用旧备注']);
  assert.deepEqual(tasks.map((task) => task.priority), ['P1', 'P1']);
  // 状态日志只留在第一行，年度统计不会把同一次流转算两遍
  assert.deepEqual(tasks.map((task) => task.statusHistory?.length || 0), [1, 0]);
});

test('只有前端角色时保持一行，联调角色不再拆行', () => {
  const integration = { roleKey: 'devIntegration', roleName: '前端联调', ownerAccount: 'me', startDate: '2026-09-15', endDate: '2026-09-16', integrationStartDate: '2026-09-18', integrationEndDate: '2026-09-19' };
  const tasks = build([schedule([frontend, integration])]);

  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, 'sched_1392');
  assert.equal(tasks[0].roleName, '');
  assert.equal(tasks[0].startDate, '2026-09-08');
  assert.equal(tasks[0].deadline, '2026-09-16');
  assert.equal(tasks[0].workload, 1);
  assert.deepEqual([tasks[0].debugStartDate, tasks[0].debugEndDate], ['2026-09-15', '2026-09-19']);
});

test('多产品各自拆分前后端时保留产品父子顺序', () => {
  const tasks = build([
    schedule([backend, frontend], { systemName: '观星台3.0' }),
    schedule([backend, frontend], { systemName: '有数', versionName: '26.11' }),
  ]);

  assert.deepEqual(tasks.map((task) => task.systemName), ['观星台3.0', '观星台3.0', '有数', '有数']);
  assert.deepEqual(tasks.map((task) => task.sysIdx), [0, 0, 1, 1]);
  assert.deepEqual(tasks.map((task) => task.sysCount), [2, 2, 2, 2]);
  assert.deepEqual(tasks.map((task) => task.roleName), ['后端', '前端', '后端', '前端']);
});

test('看板按角色标签区分同名两行，甘特条也带角色', () => {
  const board = fs.readFileSync('app/renderer/src/components/TaskBoard.jsx', 'utf8');
  const grid = fs.readFileSync('app/renderer/src/components/TaskBoardGrid.jsx', 'utf8');
  const css = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');

  assert.match(board, /task\.roleName \? <Tag className="task-role-tag">/);
  assert.match(board, /task\.roleName \|\| ''/);
  assert.match(grid, /const taskLabel = `\$\{task\.requirementName\}\$\{task\.roleName/);
  assert.match(grid, /task\.hierarchyChild[\s\S]*?task\.roleName \? <Tag className="task-role-tag">/);
  assert.match(css, /\.task-name-text \{[^}]*text-overflow: ellipsis/);
  assert.match(css, /\.task-role-tag \{ flex: none; \}/);
  assert.ok(TASK_FIELDS.some(([key]) => key === 'roleName'));
});
