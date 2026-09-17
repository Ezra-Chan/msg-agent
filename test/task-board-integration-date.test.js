'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTasks } = require('../app/task-board/service');

function buildTask(roleIntegration = {}) {
  return buildTasks({
    erp: 'chenxin559',
    name: '陈鑫',
    requirements: [{ id: 1394, requirementYear: 2026, sequenceNumber: 1327, name: '十一黄金月观星台看板' }],
    mineTasks: [],
    schedules: [{
      requirementId: 1394,
      systemName: '观星台3.0',
      integrationStartDate: '2026-09-01',
      integrationEndDate: '2026-09-22',
      frontendDevStartDate: '2026-09-08',
      frontendDevEndDate: '2026-09-08',
      roleItems: [{
        roleKey: 'frontend',
        roleName: '前端研发',
        ownerAccount: 'chenxin559',
        startDate: '2026-09-08',
        endDate: '2026-09-08',
        ...roleIntegration,
      }],
    }],
    localData: {},
  })[0];
}

test('个人看板联调排期不使用 XQ 顶层产品排期', () => {
  const task = buildTask();
  assert.equal(task.debugStartDate, '');
  assert.equal(task.debugEndDate, '');
});

test('个人看板联调排期使用当前用户角色的联调字段', () => {
  const task = buildTask({ integrationStartDate: '2026-09-09', integrationEndDate: '2026-09-10' });
  assert.equal(task.debugStartDate, '2026-09-09');
  assert.equal(task.debugEndDate, '2026-09-10');
});
