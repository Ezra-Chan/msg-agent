'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TaskBoardService, buildTasks, sanitizeLocalData, STATUS } = require('../app/task-board/service');

test('看板无登录或无 ERP 时拒绝请求，不弹登录窗或使用默认账号', async () => {
  const service = new TaskBoardService({ getStatus: async () => ({ loggedIn: false }) });
  await assert.rejects(service.load(), /尚未登录/);
  service.auth.getStatus = async () => ({ loggedIn: true, userInfo: { name: '测试用户' } });
  await assert.rejects(service.load(), /缺少 ERP/);
});

test('看板个人存储按账号隔离并拒绝过期账号写入', async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-board-test-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let erp = 'first';
  const service = new TaskBoardService({ getStatus: async () => ({ loggedIn: true, userInfo: { erp } }) }, directory);
  await service.save({ erp, localData: { custom_one: { requirementName: '个人任务', devStatus: STATUS.DEV } } });
  erp = 'second';
  assert.deepEqual(service.read(erp), {});
  await assert.rejects(service.save({ erp: 'first', localData: {} }), /账号已切换/);
  assert.equal(service.read('first').custom_one.requirementName, '个人任务');
});

test('导入数据拒绝非法状态并过滤原型键及非业务字段', () => {
  const result = sanitizeLocalData(JSON.parse('{"__proto__":{"remark":"bad"},"custom_a":{"remark":"ok","progress":200,"cookie":"secret"}}'));
  assert.deepEqual(result, { custom_a: { remark: 'ok', progress: 100 } });
  assert.throws(() => sanitizeLocalData({ task: { devStatus: 'unknown' } }), /未知任务状态/);
});

test('表格编辑中的人员字段保存在个人数据中', () => {
  const task = { frontendDev: '前端成员', backendDev: '后端成员', tester: '测试成员' };
  assert.deepEqual(sanitizeLocalData({ sched_1: task }), { sched_1: task });
});

test('看板只展示当前用户排期，应用旧版本地状态和自定义任务', () => {
  const tasks = buildTasks({ erp: 'current', name: '当前用户', requirements: [{ id: 1, name: '需求', projectName: '项目', status: '开发中' }], mineTasks: [{ id: 99, requirementId: 1 }], schedules: [{ requirementId: 1, systemId: 'system', versionId: 'v1', roleItems: [{ owners: [{ account: 'current' }] }] }, { requirementId: 2, systemFrontendAccount: 'other' }], localData: { sched_1: { devStatus: STATUS.TESTING, remark: '保留' }, custom_local: { content: '本地任务', devStatus: STATUS.TODO } } });
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].devStatus, STATUS.TESTING);
  assert.equal(tasks[0].remark, '保留');
  assert.equal(tasks[1].requirementName, '本地任务');
});

test('需求接口鉴权失败不调用交互式认证，不返回模拟数据', async () => {
  const service = new TaskBoardService({ authSession: { fetch: async () => ({ status: 302, ok: false }) } });
  await assert.rejects(service.request('requirements'), /登录已失效/);
});
