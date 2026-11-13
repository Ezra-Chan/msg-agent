'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TaskBoardService } = require('../app/task-board/service');

function createService(context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-board-xq-sync-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const erp = 'tester';
  return {
    erp,
    service: new TaskBoardService({
      getStatus: async () => ({ loggedIn: true, userInfo: { erp, name: '测试用户' } }),
    }, directory),
  };
}

test('新增个人任务按 XQ 编码复用已加载的完整看板字段', async (context) => {
  const { erp, service } = createService(context);
  service.cache = {
    erp,
    savedAt: Date.now(),
    data: {
      tasks: [{
        id: 'sched_1394',
        platformId: '1394',
        requirementCode: '2026-1327',
        requirementName: '十一黄金月观星台看板',
        projectName: '观星台',
        versionName: '9.22 版本',
        systemName: '观星台 3.0',
        startDate: '2026-09-08',
        deadline: '2026-09-18',
        releaseDate: '2026-09-22',
        xqStatus: '开发中',
      }],
    },
  };
  service.request = async () => assert.fail('缓存命中时不应重新请求 XQ');

  const result = await service.lookupRequirement({ erp, requirementCode: '2026-1327' });

  assert.equal(result.platformId, '1394');
  assert.equal(result.xqLinked, true);
  assert.equal(result.requirementName, '十一黄金月观星台看板');
  assert.equal(result.systemName, '观星台 3.0');
  assert.equal(result.releaseDate, '2026-09-22');
});

test('未在个人看板命中时按年份和序号查询 XQ 并回填需求字段', async (context) => {
  const { erp, service } = createService(context);
  service.request = async (endpoint) => {
    assert.equal(endpoint, 'requirements');
    return [
      { id: 1, requirementYear: 2025, sequenceNumber: 88, name: '旧需求' },
      {
        id: 2,
        requirementYear: 2026,
        sequenceNumber: 88,
        name: '新需求',
        projectName: '任务平台',
        mainDev: '主研发',
        mainTester: '主测试',
        status: '开发中',
        versionSchedulePlans: [{ scheduledOnlineTime: '2026-10-01T08:00:00.000Z' }],
      },
    ];
  };

  const result = await service.lookupRequirement({ erp, requirementCode: '2026-88' });

  assert.deepEqual(result, {
    platformId: '2',
    xqLinked: true,
    requirementCode: '2026-88',
    requirementName: '新需求',
    projectName: '任务平台',
    mainProduct: '主研发',
    tester: '主测试',
    releaseDate: '2026-10-01',
    xqStatus: '开发中',
  });
  await assert.rejects(service.lookupRequirement({ erp, requirementCode: '2026-999' }), /未找到 XQ 需求/);
  await assert.rejects(service.lookupRequirement({ erp, requirementCode: '错误编码' }), /格式不正确/);
});

test('看板新增表单通过安全 IPC 自动同步 XQ 字段', () => {
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const controller = fs.readFileSync('app/browser/browser-controller.js', 'utf8');
  const board = fs.readFileSync('app/renderer/src/components/TaskBoard.jsx', 'utf8');

  assert.match(preload, /lookupRequirement: \(payload\) => ipcRenderer\.invoke\('taskBoard:lookupRequirement', payload\)/);
  assert.match(controller, /'taskBoard:lookupRequirement': \(payload\) => taskBoard\.lookupRequirement\(payload\)/);
  assert.match(board, /syncRequirementCode[\s\S]*?taskBoard\.lookupRequirement/);
  assert.match(board, /name="requirementCode"[\s\S]*?onBlur=[\s\S]*?syncRequirementCode/);
  assert.match(board, /editing\?\.isNew && requirementCode \? await syncRequirementCode\(requirementCode\)/);
});

test('独立任务与系统排期并列展示，使用任务内容、任务时间和需求发布日期', async (context) => {
  const { erp, service } = createService(context);
  const requirement = {
    id: 1103, projectId: 213, requirementYear: 2026, sequenceNumber: 1036,
    name: '星汇运营协同系统升级--舒适家', projectName: '星汇项目', status: '开发中',
    versionSchedulePlans: [{ scheduledOnlineTime: '2026-10-08T00:00:00+08:00' }],
  };
  const ownTask = { id: '7448', requirementId: '1103', erp, content: '舒适家前端表单与状态颜色规范改造', startDate: '2026-09-23T00:00:00+08:00', deadline: '2026-09-24T00:00:00+08:00', plannedDays: 2 };
  const calls = [];
  service.request = async (endpoint, params) => {
    calls.push([endpoint, params]);
    if (endpoint === 'value-dashboard-user-requirements') return [{ id: 1103 }];
    if (endpoint === 'requirements') return [requirement];
    if (endpoint === 'requirement-tasks') return params.mine ? [ownTask] : [ownTask, { id: 'other', erp: 'someone-else', requirementId: '1103' }];
    if (endpoint === 'schedule-batch-query') return { schedules: [{ requirementId: 1103, systemId: 1, systemFrontendAccount: 'another', roleItems: [{ roleKey: 'backend', ownerAccount: erp, startDate: '2026-09-25', endDate: '2026-09-29', workload: 3 }] }] };
    throw new Error(`未知接口：${endpoint}`);
  };

  const result = await service.load({ force: true });
  assert.ok(calls.some(([endpoint, params]) => endpoint === 'requirement-tasks' && params.requirementId === '1103'));
  assert.equal(result.tasks.length, 2);
  const separateTask = result.tasks.find((task) => task.id === 'xq_task_7448');
  assert.equal(separateTask.requirementName, ownTask.content);
  assert.equal(separateTask.requirementCode, '2026-1036');
  assert.equal(separateTask.startDate, '2026-09-23');
  assert.equal(separateTask.deadline, '2026-09-24');
  assert.equal(separateTask.releaseDate, '2026-10-08');
  assert.equal(separateTask.frontendDev, undefined);
  const backendSchedule = result.tasks.find((task) => task.id === 'sched_1103');
  assert.equal(backendSchedule.startDate, '2026-09-25');
  assert.equal(backendSchedule.deadline, '2026-09-29');
  assert.equal(backendSchedule.workload, 3);

  // 发布日期以 XQ 为准：本地填写不覆盖平台值，只保留在本地数据里
  await service.updateLocalFields({ erp, taskId: separateTask.id, platformId: '1103', fields: { releaseDate: '2026-10-12' } });
  const refreshed = await service.load({ force: true });
  assert.equal(refreshed.tasks.find((task) => task.id === separateTask.id).releaseDate, '2026-10-08');
  assert.equal(refreshed.tasks.find((task) => task.id === backendSchedule.id).releaseDate, '2026-10-08');
  assert.equal(service.read(erp)[separateTask.id].releaseDate, '2026-10-12');
});

test('XQ 没有发布日期时展示本地填写的发布日期', async (context) => {
  const { erp, service } = createService(context);
  service.request = async (endpoint) => {
    if (endpoint === 'value-dashboard-user-requirements') return [{ id: 2201 }];
    if (endpoint === 'requirements') return [{ id: 2201, projectId: 9, requirementYear: 2026, sequenceNumber: 2001, name: '无平台发布日期需求', status: '开发中' }];
    if (endpoint === 'requirement-tasks') return [];
    if (endpoint === 'schedule-batch-query') return { schedules: [{ requirementId: 2201, systemId: 3, systemName: '系统A', systemFrontendAccount: erp }] };
    throw new Error(`未知接口：${endpoint}`);
  };

  const task = (await service.load({ force: true })).tasks[0];
  assert.equal(task.releaseDate, '');
  await service.updateLocalFields({ erp, taskId: task.id, platformId: '2201', fields: { releaseDate: '2026-11-05' } });
  const refreshed = await service.load({ force: true });
  assert.equal(refreshed.tasks[0].releaseDate, '2026-11-05');
});

test('仅在个人任务中出现的后端需求也查询系统排期，缺失个人时间不借用前端排期', async (context) => {
  const { erp, service } = createService(context);
  service.request = async (endpoint, params) => {
    if (endpoint === 'value-dashboard-user-requirements') return [];
    if (endpoint === 'requirements') return [{ id: 1103, projectId: 213, name: '后端需求' }];
    if (endpoint === 'requirement-tasks') return params.mine
      ? [{ id: '7448', erp, requirementId: '1103', content: '后端接口改造' }]
      : [];
    if (endpoint === 'schedule-batch-query') {
      assert.equal(params.requirementIds, '1103');
      return { schedules: [{ requirementId: 1103, systemFrontendAccount: 'someone-else', frontendDevStartDate: '2026-09-01', frontendDevEndDate: '2026-09-02', roleItems: [{ roleKey: 'backend', ownerAccount: erp }] }] };
    }
    throw new Error(`未知接口：${endpoint}`);
  };

  const tasks = (await service.load({ force: true })).tasks;
  assert.equal(tasks.length, 2);
  assert.equal(tasks.find((task) => task.id === 'sched_1103').startDate, '');
  assert.equal(tasks.find((task) => task.id === 'sched_1103').deadline, '');
  assert.equal(tasks.find((task) => task.id === 'xq_task_7448').requirementName, '后端接口改造');
});

test('先查询系统排期，独立任务与需求同名时无论有无排期均不展示', async (context) => {
  const { erp, service } = createService(context);
  const calls = [];
  service.request = async (endpoint, params) => {
    calls.push([endpoint, params]);
    if (endpoint === 'value-dashboard-user-requirements') return [{ id: 1103 }];
    if (endpoint === 'requirements') return [{ id: 1103, projectId: 213, name: '需求名称' }, { id: 1104, projectId: 213, name: '另一个需求' }];
    if (endpoint === 'requirement-tasks') {
      if (params.mine) return [{ id: 'unscheduled', requirementId: 1104, erp, content: '另一个需求' }];
      return params.requirementId === '1103'
        ? [{ id: 'duplicate', requirementId: 1103, erp, content: ' 需求名称 ' }, { id: 'specific', requirementId: 1103, erp, content: '具体任务' }]
        : [{ id: 'unscheduled', requirementId: 1104, erp, content: '另一个需求' }];
    }
    if (endpoint === 'schedule-batch-query') return { schedules: [{ requirementId: 1103, systemFrontendAccount: erp }] };
    throw new Error(`未知接口：${endpoint}`);
  };

  const result = await service.load({ force: true });
  assert.equal(result.tasks[0].id, 'sched_1103');
  assert.deepEqual(result.tasks.slice(1).map((task) => task.id), ['xq_task_specific']);
  assert.ok(calls.findIndex(([endpoint]) => endpoint === 'schedule-batch-query') < calls.findIndex(([endpoint, params]) => endpoint === 'requirement-tasks' && params.requirementId));
});

test('2026-921 同名加系统后缀的独立任务不重复展示', async (context) => {
  const { erp, service } = createService(context);
  const name = '支持京专复用五星双通能力产品需求';
  const tasks = [
    { id: '6688', requirementId: '988', erp, content: `${name}-H5` },
    { id: '6684', requirementId: '988', erp, content: `${name}-有客` },
    { id: 'other', requirementId: '988', erp, content: '具体接口开发' },
  ];
  service.request = async (endpoint, params) => {
    if (endpoint === 'value-dashboard-user-requirements') return [{ id: 988 }];
    if (endpoint === 'requirements') return [{ id: 988, projectId: 208, requirementYear: 2026, sequenceNumber: 921, name }];
    if (endpoint === 'requirement-tasks') return params.mine ? tasks : tasks;
    if (endpoint === 'schedule-batch-query') return { schedules: [
      { requirementId: 988, systemId: 1, systemName: '有客', systemFrontendAccount: erp },
      { requirementId: 988, systemId: 2, systemName: '京东五星享购小程序', systemFrontendAccount: erp },
    ] };
    throw new Error(`未知接口：${endpoint}`);
  };

  const result = await service.load({ force: true });
  assert.deepEqual(result.tasks.map((task) => task.id), ['sched_988_0', 'sched_988_1', 'xq_task_other']);
});

test('需求没有独立任务时平台返回空对象或 null 不影响看板加载', async (context) => {
  const { erp, service } = createService(context);
  service.request = async (endpoint, params) => {
    if (endpoint === 'value-dashboard-user-requirements') return [{ id: 1 }, { id: 2 }, { id: 3 }];
    if (endpoint === 'requirements') return [{ id: 1 }, { id: 2 }, { id: 3 }];
    if (endpoint === 'requirement-tasks') {
      if (params.mine) return [];
      if (params.requirementId === '1') return {};
      return params.requirementId === '2' ? null : [{ id: 42, requirementId: 3, erp, content: '独立任务' }];
    }
    throw new Error(`未知接口：${endpoint}`);
  };

  const result = await service.load({ force: true });
  assert.deepEqual(result.tasks.map((task) => task.id), ['xq_task_42']);

  const request = service.request;
  service.request = (endpoint, params) => endpoint === 'requirement-tasks' && params.requirementId === '1'
    ? { items: [] }
    : request(endpoint, params);
  service.cache = null;
  await assert.rejects(service.load({ force: true }), /需求平台任务列表格式不正确/);
});

test('同步到已关联的 XQ 任务后将个人任务转换为平台任务', async (context) => {
  const { erp, service } = createService(context);
  await service.upsertCustomTask({
    erp,
    taskId: 'custom_linked',
    task: {
      platformId: '1394',
      xqLinked: true,
      requirementCode: '2026-1327',
      requirementName: '个人任务旧名称',
      systemName: '个人任务旧系统',
      devStatus: 'testing',
      progress: 60,
      apiDocLink: 'https://example.com/api',
      remark: '保留个人备注',
    },
  });
  service.request = async (endpoint) => {
    if (endpoint === 'value-dashboard-user-requirements') return [{ id: 1394 }];
    if (endpoint === 'requirements') return [{ id: 1394, projectId: 7, requirementYear: 2026, sequenceNumber: 1327, name: 'XQ 平台名称', projectName: 'XQ 平台项目', status: '开发中' }];
    if (endpoint === 'requirement-tasks') return [];
    if (endpoint === 'schedule-batch-query') return { schedules: [{ requirementId: 1394, systemId: 8, systemName: 'XQ 平台系统', systemFrontendAccount: erp }] };
    throw new Error(`未知接口：${endpoint}`);
  };

  const result = await service.load({ force: true });

  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].id, 'sched_1394');
  assert.equal(result.tasks[0].isCustom, undefined);
  assert.equal(result.tasks[0].requirementName, 'XQ 平台名称');
  assert.equal(result.tasks[0].systemName, 'XQ 平台系统');
  assert.equal(result.tasks[0].devStatus, 'testing');
  assert.equal(result.tasks[0].progress, 60);
  assert.equal(result.tasks[0].apiDocLink, 'https://example.com/api');
  assert.equal(result.tasks[0].remark, '保留个人备注');
  assert.equal(result.localData.custom_linked, undefined);
  assert.deepEqual(result.localData.sched_1394, { devStatus: 'testing', progress: 60 });
  assert.deepEqual(result.localData['requirement:1394'], { apiDocLink: 'https://example.com/api', remark: '保留个人备注' });
  assert.deepEqual(service.read(erp), result.localData);
});

test('XQ 尚未把关联需求分配给当前用户时保留个人任务', async (context) => {
  const { erp, service } = createService(context);
  await service.upsertCustomTask({ erp, taskId: 'custom_waiting', task: { platformId: '1394', xqLinked: true, requirementCode: '2026-1327', requirementName: '等待排期' } });
  service.request = async (endpoint) => {
    if (endpoint === 'value-dashboard-user-requirements' || endpoint === 'requirement-tasks') return [];
    if (endpoint === 'requirements') return [{ id: 1394, requirementYear: 2026, sequenceNumber: 1327, name: 'XQ 平台名称' }];
    throw new Error(`未知接口：${endpoint}`);
  };

  const result = await service.load({ force: true });

  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].id, 'custom_waiting');
  assert.equal(result.tasks[0].isCustom, true);
  assert.ok(result.localData.custom_waiting);
});

test('个人任务删除操作与取消保存按钮位于同一弹窗底栏', () => {
  const board = fs.readFileSync('app/renderer/src/components/TaskBoard.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');

  assert.match(board, /footer=\{editing\?\.isCustom && !editing\?\.isNew \? \[[\s\S]*?task-edit-modal__delete[\s\S]*?>取消<\/Button>[\s\S]*?>保存<\/Button>/);
  assert.doesNotMatch(board, /<\/Form>\s*\{editing\?\.isCustom && !editing\?\.isNew && <Button danger/);
  assert.match(styles, /\.task-edit-modal \.ant-modal-footer \{ display: flex; align-items: center; justify-content: flex-end; \}/);
  assert.match(styles, /\.task-edit-modal__delete \{ margin-right: auto; \}/);
});
