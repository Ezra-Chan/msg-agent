'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { buildTasks } = require('../app/task-board/service');

test('同一需求同一版本的多个产品分别保留并标记父子顺序', () => {
  const tasks = buildTasks({
    erp: 'current',
    name: '当前用户',
    requirements: [{
      id: 988,
      requirementYear: 2026,
      sequenceNumber: 921,
      name: '支持京专复用五星双通能力产品需求',
      projectName: '线上线下融合项目(二期)',
      status: '开发中',
    }],
    mineTasks: [],
    schedules: [
      { requirementId: 988, versionId: 'pending', versionName: '待定', systemName: '京东五星享购小程序', frontendDevStartDate: '2026-09-11', plannedOnlineDate: '2026-09-20', roleItems: [{ roleKey: 'frontend', ownerAccount: 'current', startDate: '2026-09-11' }] },
      { requirementId: 988, versionId: 'pending', versionName: '待定', systemName: '有客', frontendDevStartDate: '2026-09-10', plannedOnlineDate: '2026-09-30', roleItems: [{ roleKey: 'frontend', ownerAccount: 'current', startDate: '2026-09-10' }] },
    ],
    localData: {},
  });

  assert.deepEqual(tasks.map((task) => task.systemName), ['有客', '京东五星享购小程序']);
  assert.deepEqual(tasks.map((task) => task.id), ['sched_988_1', 'sched_988_0']);
  assert.deepEqual(tasks.map((task) => task.gid), ['988', '988']);
  assert.deepEqual(tasks.map((task) => task.sysIdx), [0, 1]);
  assert.deepEqual(tasks.map((task) => task.sysCount), [2, 2]);
});

test('同一 XQ 的产品版本和角色按当前用户最早开始时间排序', () => {
  const tasks = buildTasks({
    erp: 'current',
    name: '当前用户',
    requirements: [{ id: 1, name: '多产品需求', status: '开发中' }],
    mineTasks: [],
    schedules: [
      { requirementId: 1, systemName: '产品甲', versionName: '版本二', frontendDevStartDate: '2026-10-01', roleItems: [{ roleKey: 'test', ownerAccount: 'current', startDate: '2026-09-18' }] },
      { requirementId: 1, systemName: '产品乙', versionName: '版本一', frontendDevStartDate: '2026-09-10', roleItems: [{ roleKey: 'frontend', ownerAccount: 'current', startDate: '2026-09-15' }, { roleKey: 'devIntegration', owners: [{ account: 'current' }], startDate: '2026-09-12' }] },
    ],
    localData: {},
  });

  assert.deepEqual(tasks.map((task) => task.systemName), ['产品乙', '产品甲']);
  assert.deepEqual(tasks.map((task) => task.sortStartDate), ['2026-09-12', '2026-09-18']);
  assert.deepEqual(tasks[0].myRoles.map((role) => role.start), ['2026-09-12', '2026-09-15']);
});

test('XQ 排期角色返回空对象或对象映射时看板仍能加载', () => {
  const tasks = buildTasks({
    erp: 'current',
    name: '当前用户',
    requirements: [{ id: 7, name: '角色格式需求', status: '开发中' }],
    mineTasks: [],
    schedules: [
      { requirementId: 7, systemName: '产品甲', systemFrontendAccount: 'current', roleItems: {} },
      { requirementId: 7, systemName: '产品乙', systemFrontendAccount: 'other', roleItems: { frontend: { roleKey: 'frontend', ownerAccount: 'current', startDate: '2026-10-01' } } },
      { requirementId: 7, systemName: '产品丙', systemFrontendAccount: 'other', roleItems: [{ roleKey: 'test', owners: { first: { account: 'current' } }, startDate: '2026-10-02' }] },
    ],
    localData: {},
  });

  const bySystem = Object.fromEntries(tasks.map((task) => [task.systemName, task]));
  assert.deepEqual(Object.keys(bySystem).sort(), ['产品丙', '产品乙', '产品甲']);
  assert.deepEqual(bySystem['产品甲'].myRoles, []);
  assert.deepEqual(bySystem['产品乙'].myRoles.map((role) => role.key), ['frontend']);
  assert.deepEqual(bySystem['产品丙'].myRoles.map((role) => role.key), ['test']);
});

test('多产品需求保持连续排序，子产品筛选后可独立展示', async () => {
  const { taskBoardHierarchy, taskBoardRows, taskBoardDimensionSorter } = await import('../app/renderer/src/utils/taskBoardLayout.mjs');
  const tasks = [
    { id: 'sched_988_0', gid: '988', sysIdx: 0, requirementName: '需求', systemName: '产品甲', startDate: '2026-09-11' },
    { id: 'sched_988_1', gid: '988', sysIdx: 1, requirementName: '需求', systemName: '产品乙', startDate: '2026-09-10' },
    { id: 'sched_999', gid: '999', sysIdx: 0, requirementName: '其他需求', startDate: '2026-09-12' },
  ];

  const hierarchical = taskBoardHierarchy(tasks);
  assert.equal(hierarchical[0].hierarchyChild, false);
  assert.equal(hierarchical[1].hierarchyChild, true);
  assert.deepEqual(
    taskBoardRows(hierarchical, { compare: taskBoardDimensionSorter('dev'), order: 'ascend' }).map((task) => task.id),
    ['sched_988_0', 'sched_988_1', 'sched_999'],
  );

  const [orphan] = taskBoardHierarchy([tasks[1]]);
  assert.equal(orphan.hierarchyChild, false);
  assert.equal(orphan.hierarchyOrphan, true);
});

test('多产品子行按原看板样式展示产品名称', () => {
  const grid = fs.readFileSync('app/renderer/src/components/TaskBoardGrid.jsx', 'utf8');
  const css = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');

  assert.match(grid, /task\.hierarchyChild && column\.key === 'requirementCode'/);
  assert.match(grid, /task-name-branch">└/);
  assert.match(grid, /task\.hierarchyOrphan && column\.key === 'requirementName'/);
  assert.match(css, /\.task-grid-table \.task-hierarchy-child-row td:first-child/);
});
