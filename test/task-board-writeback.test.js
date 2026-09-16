'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  TaskBoardService,
  buildTasks,
  requirementDataKey,
} = require('../app/task-board/service');

function serviceFixture(context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-board-writeback-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const erp = 'tester';
  return {
    erp,
    service: new TaskBoardService({ getStatus: async () => ({ loggedIn: true, userInfo: { erp, name: '测试用户' } }) }, directory),
  };
}

test('全局助理只能原子写入 PERSONAL_FIELDS', async (context) => {
  const { erp, service } = serviceFixture(context);
  await service.save({ erp, localData: { sched_1: { progress: 10 } } });
  await Promise.all([
    service.updateLocalFields({ erp, taskId: 'sched_1', platformId: 'req-1', fields: { progress: 35 } }),
    service.updateLocalFields({ erp, taskId: 'sched_1', platformId: 'req-1', fields: { apiDocLink: 'https://example.com/api' } }),
  ]);

  const localData = service.read(erp);
  assert.equal(localData.sched_1.progress, 35);
  assert.equal(localData[requirementDataKey('req-1')].apiDocLink, 'https://example.com/api');
  await assert.rejects(
    service.updateLocalFields({ erp, taskId: 'sched_1', platformId: 'req-1', fields: { requirementName: '禁止修改' } }),
    /不能写回/,
  );
  assert.equal(service.read(erp).sched_1.requirementName, undefined);
});

test('需求级文档资料共享到同一需求的所有排期行', () => {
  const tasks = buildTasks({
    requirements: [{ id: 1, name: '共享文档需求', projectName: '项目 A', status: '开发中' }],
    mineTasks: [],
    schedules: [
      { requirementId: 1, systemId: 'system-a', versionId: 'v1', systemName: '系统 A', systemFrontendAccount: 'tester' },
      { requirementId: 1, systemId: 'system-b', versionId: 'v1', systemName: '系统 B', systemFrontendAccount: 'tester' },
    ],
    erp: 'tester',
    name: '测试用户',
    localData: {
      sched_1_0: { requirementName: '本地伪覆盖', systemName: '伪系统' },
      [requirementDataKey('1')]: { docLink: 'https://example.com/requirement' },
    },
  });

  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].docLink, 'https://example.com/requirement');
  assert.equal(tasks[1].docLink, 'https://example.com/requirement');
  assert.equal(tasks[0].requirementName, '共享文档需求');
  assert.equal(tasks[0].systemName, '系统 A');
});

test('看板查询按 ERP 复用五分钟缓存，写入后立即失效', async (context) => {
  const { erp, service } = serviceFixture(context);
  const cachedData = { user: { erp }, localData: {}, tasks: [{ id: 'cached' }] };
  service.cache = { erp, savedAt: Date.now(), data: cachedData };
  service.request = async () => { throw new Error('不应请求 XQ'); };

  const cached = await service.load();
  assert.equal(cached.cached, true);
  assert.equal(cached.tasks[0].id, 'cached');

  await service.updateLocalFields({ erp, taskId: 'task-1', fields: { progress: 20 } });
  assert.equal(service.cache, null);
});

test('排期接口失败时回退到当前 ERP 的最近缓存', async (context) => {
  const { erp, service } = serviceFixture(context);
  service.cache = {
    erp,
    savedAt: Date.now() - 10 * 60 * 1000,
    data: { user: { erp }, tasks: [{ id: 'cached-task' }], localData: {} },
  };
  service.request = async (endpoint) => {
    if (endpoint === 'value-dashboard-user-requirements') return [{ id: 1 }];
    if (endpoint === 'requirements') return [{ id: 1, projectId: 'project-1' }];
    if (endpoint === 'requirement-tasks') return [];
    throw new Error('排期接口暂时不可用');
  };

  const result = await service.load({ force: true });
  assert.equal(result.cached, true);
  assert.equal(result.tasks[0].id, 'cached-task');
  assert.match(result.cacheReason, /排期接口暂时不可用/);
});

test('看板页面原子写入个人任务和导入数据，不覆盖并发字段', async (context) => {
  const { erp, service } = serviceFixture(context);
  await service.save({
    erp,
    localData: {
      sched_1: { apiDocLink: 'https://example.com/api', progress: 10 },
    },
  });

  await Promise.all([
    service.updateLocalFields({ erp, taskId: 'sched_1', fields: { progress: 35 } }),
    service.upsertCustomTask({ erp, taskId: 'custom_1', task: { requirementName: '个人任务', devStatus: 'todo' } }),
  ]);
  await service.importLocalData({
    erp,
    localData: {
      sched_1: { progress: 60, requirementName: '禁止伪覆盖' },
      custom_2: { requirementName: '导入任务', devStatus: 'todo' },
    },
  });

  let localData = service.read(erp);
  assert.equal(localData.sched_1.progress, 60);
  assert.equal(localData.sched_1.apiDocLink, 'https://example.com/api');
  assert.equal(localData.sched_1.requirementName, undefined);
  assert.equal(localData.custom_1.requirementName, '个人任务');
  assert.equal(localData.custom_2.requirementName, '导入任务');

  await service.deleteCustomTask({ erp, taskId: 'custom_1' });
  localData = service.read(erp);
  assert.equal(localData.custom_1, undefined);
  assert.equal(localData.custom_2.requirementName, '导入任务');
});

test('渲染层不再暴露或调用整份看板保存接口', () => {
  const taskBoard = fs.readFileSync('app/renderer/src/components/TaskBoard.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const controller = fs.readFileSync('app/browser/browser-controller.js', 'utf8');

  assert.doesNotMatch(taskBoard, /taskBoard\.save/);
  assert.match(taskBoard, /updatePersonalFields/);
  assert.match(taskBoard, /upsertCustomTask/);
  assert.match(taskBoard, /deleteCustomTask/);
  assert.match(taskBoard, /importLocalData/);
  assert.doesNotMatch(preload, /taskBoard:save/);
  assert.doesNotMatch(controller, /'taskBoard:save'/);
});
