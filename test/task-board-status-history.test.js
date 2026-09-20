'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TaskBoardService, STATUS, sanitizeLocalData } = require('../app/task-board/service');

function serviceFixture(context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-board-status-history-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const erp = 'tester';
  return {
    erp,
    service: new TaskBoardService({ getStatus: async () => ({ loggedIn: true, userInfo: { erp, name: '测试用户' } }) }, directory),
  };
}

test('个人状态切换会记录原状态、目标状态和时间', async (context) => {
  const { erp, service } = serviceFixture(context);
  service.cache = {
    erp,
    savedAt: Date.now(),
    data: { tasks: [{ id: 'sched_1', devStatus: STATUS.DEV }] },
  };

  await service.updateLocalFields({ erp, taskId: 'sched_1', fields: { devStatus: STATUS.WAIT_DEBUG } });
  await service.updateLocalFields({ erp, taskId: 'sched_1', fields: { devStatus: STATUS.WAIT_DEBUG } });

  const history = service.read(erp).sched_1.statusHistory;
  assert.equal(history.length, 1);
  assert.deepEqual(history[0], {
    fromStatus: STATUS.DEV,
    toStatus: STATUS.WAIT_DEBUG,
    changedAt: history[0].changedAt,
  });
  assert.equal(Number.isNaN(Date.parse(history[0].changedAt)), false);
});

test('自定义任务编辑状态时保留并追加日志', async (context) => {
  const { erp, service } = serviceFixture(context);
  await service.upsertCustomTask({ erp, taskId: 'custom_1', task: { requirementName: '个人任务', devStatus: STATUS.DEV } });
  await service.upsertCustomTask({ erp, taskId: 'custom_1', task: { requirementName: '个人任务', devStatus: STATUS.WAIT_DEBUG } });

  const task = service.read(erp).custom_1;
  assert.equal(task.statusHistory.length, 1);
  assert.equal(task.statusHistory[0].fromStatus, STATUS.DEV);
  assert.equal(task.statusHistory[0].toStatus, STATUS.WAIT_DEBUG);
});

test('导入导出清洗会保留有效的个人状态日志', () => {
  const localData = sanitizeLocalData({
    sched_1: {
      devStatus: STATUS.ONLINE,
      statusHistory: [{ fromStatus: STATUS.TEST_DONE, toStatus: STATUS.ONLINE, changedAt: '2026-09-18T08:00:00+08:00' }],
    },
  });

  assert.deepEqual(localData.sched_1.statusHistory, [{
    fromStatus: STATUS.TEST_DONE,
    toStatus: STATUS.ONLINE,
    changedAt: '2026-09-18T00:00:00.000Z',
  }]);
  assert.throws(() => sanitizeLocalData({ sched_1: { statusHistory: [{ toStatus: 'unknown', changedAt: new Date().toISOString() }] } }), /未知目标状态/);
});

test('年度统计按最终上线判断提前完成，阶段提前单独统计', async () => {
  const { taskBoardYearStats } = await import('../app/renderer/src/utils/taskBoardStats.mjs');
  const stats = taskBoardYearStats([
    {
      id: 'sched_late',
      projectName: '延期项目',
      requirementName: '阶段提前但上线延期',
      deadline: '2026-09-20',
      debugEndDate: '2026-09-22',
      testEndDate: '2026-09-24',
      releaseDate: '2026-09-26',
      statusHistory: [
        { fromStatus: STATUS.DEV, toStatus: STATUS.WAIT_DEBUG, changedAt: '2026-09-18T08:00:00+08:00' },
        { fromStatus: STATUS.DEBUG, toStatus: STATUS.WAIT_TEST, changedAt: '2026-09-22T08:00:00+08:00' },
        { fromStatus: STATUS.TESTING, toStatus: STATUS.TEST_DONE, changedAt: '2026-09-25T08:00:00+08:00' },
        { fromStatus: STATUS.TEST_DONE, toStatus: STATUS.ONLINE, changedAt: '2026-09-27T08:00:00+08:00' },
      ],
    },
    {
      id: 'sched_early',
      projectName: '提前项目',
      requirementName: '最终提前完成',
      releaseDate: '2026-09-29',
      statusHistory: [{ fromStatus: STATUS.TEST_DONE, toStatus: STATUS.ONLINE, changedAt: '2026-09-27T08:00:00+08:00' }],
    },
    {
      id: 'sched_unplanned',
      projectName: '无计划项目',
      requirementName: '缺少上线计划',
      releaseDate: '',
      statusHistory: [{ fromStatus: STATUS.TEST_DONE, toStatus: STATUS.ONLINE, changedAt: '2026-09-27T08:00:00+08:00' }],
    },
    {
      id: 'sched_on_time',
      projectName: '按期项目',
      requirementName: '按期完成',
      releaseDate: '2026-09-28',
      statusHistory: [{ fromStatus: STATUS.TEST_DONE, toStatus: STATUS.ONLINE, changedAt: '2026-09-28T08:00:00+08:00' }],
    },
  ], 2026);

  assert.equal(stats.transitionCount, 7);
  assert.equal(stats.earlyTaskCount, 1);
  assert.equal(stats.earlyProjectCount, 1);
  assert.equal(stats.onTimeTaskCount, 1);
  assert.equal(stats.lateTaskCount, 1);
  assert.equal(stats.unplannedTaskCount, 1);
  assert.equal(stats.earlyTasks[0].task.id, 'sched_early');
  assert.equal(stats.earlyTasks[0].days, 2);
  assert.equal(stats.earlyPhaseCount, 1);
  assert.equal(stats.onTimePhaseCount, 1);
  assert.equal(stats.latePhaseCount, 1);
  assert.equal(stats.unplannedPhaseCount, 0);
  assert.equal(stats.earlyPhases[0].task.id, 'sched_late');
});
