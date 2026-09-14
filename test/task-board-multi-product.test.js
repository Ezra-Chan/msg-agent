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
      { requirementId: 988, versionId: 'pending', versionName: '待定', systemName: '京东五星享购小程序', frontendDevStartDate: '2026-09-11', roleItems: [{ ownerAccount: 'current' }] },
      { requirementId: 988, versionId: 'pending', versionName: '待定', systemName: '有客', frontendDevStartDate: '2026-09-10', roleItems: [{ ownerAccount: 'current' }] },
    ],
    localData: {},
  });

  assert.deepEqual(tasks.map((task) => task.systemName), ['京东五星享购小程序', '有客']);
  assert.deepEqual(tasks.map((task) => task.id), ['sched_988_0', 'sched_988_1']);
  assert.deepEqual(tasks.map((task) => task.gid), ['988', '988']);
  assert.deepEqual(tasks.map((task) => task.sysIdx), [0, 1]);
  assert.deepEqual(tasks.map((task) => task.sysCount), [2, 2]);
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
