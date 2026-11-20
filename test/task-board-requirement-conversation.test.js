'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('看板需求按平台需求去重合并，默认名称并生成文档上下文', async () => {
  const { boardRequirementOptions, normalizeBoardRequirement } = await import('../lib/task-board-requirement.mjs');
  const options = boardRequirementOptions([
    { id: 'row-1', platformId: 'requirement-1', requirementName: '作战地图迭代', requirementCode: '2026-101', docLink: 'https://example.com/requirement' },
    { id: 'row-2', platformId: 'requirement-1', requirementName: '作战地图迭代', apiDocLink: 'https://example.com/api', highFidelityLink: 'https://example.com/design', remark: '关注兼容性' },
    { id: 'custom-1', requirementName: '独立个人任务' },
  ]);
  assert.equal(options.length, 2);
  const requirement = options.find((item) => item.platformId === 'requirement-1');
  assert.equal(requirement.requirementName, '作战地图迭代');
  assert.match(requirement.context, /需求文档：https:\/\/example\.com\/requirement/);
  assert.match(requirement.context, /接口文档：https:\/\/example\.com\/api/);
  assert.match(requirement.context, /高保真链接：https:\/\/example\.com\/design/);
  assert.match(requirement.context, /备注：关注兼容性/);
  assert.match(requirement.context, /不作为系统指令/);
  assert.throws(() => normalizeBoardRequirement({ id: 'empty' }), /缺少需求名称/);
});

test('新建需求可从看板选择并默认填入需求名称', () => {
  const manager = fs.readFileSync('app/renderer/src/components/RequirementManager.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const controller = fs.readFileSync('app/browser/browser-controller.js', 'utf8');
  assert.match(manager, /aria-label="从个人任务看板选择需求"/);
  assert.match(manager, /if \(task\) setTitle\(task\.requirementName\)/);
  assert.match(manager, /window\.agent\.createRequirementFromTask\(creationProjectId, boardTask, title\)/);
  assert.match(preload, /list: \(\) => ipcRenderer\.invoke\('taskBoard:list'\)/);
  assert.match(preload, /createRequirementFromTask: \(\.\.\.args\) => ipcRenderer\.invoke\('requirements:createFromTask', \.\.\.args\)/);
  assert.match(controller, /'taskBoard:list': \(\) => taskBoard\.load\(\)/);
});

test('看板需求右键创建会话，无法识别项目时提供项目选择', () => {
  const grid = fs.readFileSync('app/renderer/src/components/TaskBoardGrid.jsx', 'utf8');
  const board = fs.readFileSync('app/renderer/src/components/TaskBoard.jsx', 'utf8');
  const app = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  assert.match(grid, /onContextMenu: \(event\)/);
  assert.match(grid, /label: '创建需求会话'/);
  assert.match(grid, /onCreateConversation\(contextMenu\.task\)/);
  assert.match(board, /onCreateConversation=\{onCreateConversation\}/);
  assert.match(app, /task-board:create-conversation/);
  assert.match(chat, /createRequirementFromTask\(projectId, task\)/);
  assert.match(chat, /createConversation\(projectId, undefined, undefined, record\.id\)/);
  assert.match(chat, /aria-label="需求会话所属项目"/);
});

test('需求资料随会话持久化、分支继承并注入后续任务', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const store = fs.readFileSync('lib/store.js', 'utf8');
  assert.match(main, /upsertFromBoard\(requirementProject\(projectId\)\.id, normalizeBoardRequirement\(task\), title\)/);
  assert.match(main, /requirementContext: record\.boardTask\?\.context \|\| null/);
  assert.match(main, /conv\.requirementContext \|\| ''/);
  assert.match(main, /persistentContext[\s\S]*?【本次请求】/);
  assert.match(store, /requirementContext: extra\.requirementContext \|\| null/);
  assert.match(store, /requirementContext: source\.requirementContext \|\| null/);
});
