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
