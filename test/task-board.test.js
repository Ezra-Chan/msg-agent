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
  const tasks = buildTasks({ erp: 'current', name: '当前用户', requirements: [{ id: 1, name: '需求', projectName: '项目', status: '开发中' }], mineTasks: [], schedules: [{ requirementId: 1, systemId: 'system', versionId: 'v1', roleItems: [{ owners: [{ account: 'current' }] }] }, { requirementId: 2, systemFrontendAccount: 'other' }], localData: { sched_1: { devStatus: STATUS.TESTING, remark: '保留' }, custom_local: { content: '本地任务', devStatus: STATUS.TODO } } });
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].devStatus, STATUS.TESTING);
  assert.equal(tasks[0].remark, '保留');
  assert.equal(tasks[1].requirementName, '本地任务');
});

test('需求接口鉴权失败不调用交互式认证，不返回模拟数据', async () => {
  const service = new TaskBoardService({ authSession: { fetch: async () => ({ status: 302, ok: false }) } });
  await assert.rejects(service.request('requirements'), /登录已失效/);
});

test('个人状态支持「已转交」：可写入与记日志，且不算我的逾期、默认不进筛选', async (context) => {
  const statuses = JSON.parse(fs.readFileSync('app/task-board/statuses.json', 'utf8'));
  const transferred = statuses.find((item) => item.label === '已转交');
  assert.ok(transferred, '状态枚举里必须有「已转交」');
  assert.equal(STATUS.TRANSFERRED, transferred.value);
  // 颜色要落在甘特条已定义的色调里，否则条形图会退回无样式
  assert.ok(['default', 'blue', 'cyan', 'green', 'orange', 'purple', 'red'].includes(transferred.color));
  // 已转交不是排期里程碑，不该进「提前完成」统计
  const milestones = JSON.parse(fs.readFileSync('app/task-board/status-milestones.json', 'utf8'));
  assert.equal(milestones.some((item) => item.status === transferred.value), false);

  // 服务层：能作为合法状态写入，状态日志也认它
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-board-transferred-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const service = new TaskBoardService({ getStatus: async () => ({ loggedIn: true, userInfo: { erp: 'me' } }) }, directory);
  await service.save({ erp: 'me', localData: { custom_a: {
    requirementName: '转交给别人的需求',
    devStatus: STATUS.TRANSFERRED,
    statusHistory: [{ fromStatus: STATUS.DEV, toStatus: STATUS.TRANSFERRED, changedAt: '2026-10-19T08:00:00+08:00' }],
  } } });
  assert.equal(service.read('me').custom_a.devStatus, STATUS.TRANSFERRED);
  assert.equal(service.read('me').custom_a.statusHistory[0].toStatus, STATUS.TRANSFERRED);

  // 渲染层：已转交要和已上线、挂起一样进 FINISHED(逾期统计与默认筛选都排除它)
  const board = fs.readFileSync('app/renderer/src/components/TaskBoard.jsx', 'utf8');
  assert.match(board, /const FINISHED = new Set\(\[STATUS\.ONLINE, STATUS\.ONHOLD, STATUS\.TRANSFERRED\]\)/);
});
