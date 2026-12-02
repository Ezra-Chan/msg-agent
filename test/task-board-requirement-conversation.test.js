'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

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
  const manager = fs.readFileSync('app/renderer/src/components/RequirementCreateModal.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const controller = fs.readFileSync('app/browser/browser-controller.js', 'utf8');
  assert.match(manager, /aria-label="从个人任务看板选择需求"/);
  assert.match(manager, /if \(task\) setTitle\(task\.requirementName\)/);
  assert.match(manager, /window\.agent\.createRequirementFromTask\(projectIds\[0\], boardTask, title\.trim\(\), conversationId, projectIds\)/);
  assert.match(preload, /list: \(\) => ipcRenderer\.invoke\('taskBoard:list'\)/);
  assert.match(preload, /createRequirementFromTask: \(\.\.\.args\) => ipcRenderer\.invoke\('requirements:createFromTask', \.\.\.args\)/);
  assert.match(controller, /'taskBoard:list': \(\) => taskBoard\.load\(\)/);
});

test('看板需求右键创建会话可修改名称并确认关联项目', () => {
  const grid = fs.readFileSync('app/renderer/src/components/TaskBoardGrid.jsx', 'utf8');
  const board = fs.readFileSync('app/renderer/src/components/TaskBoard.jsx', 'utf8');
  const app = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  assert.match(grid, /onContextMenu: \(event\)/);
  assert.match(grid, /label: '创建需求会话'/);
  assert.match(grid, /onCreateConversation\(contextMenu\.task\)/);
  assert.match(board, /onCreateConversation=\{onCreateConversation\}/);
  assert.match(app, /task-board:create-conversation/);
  assert.match(chat, /createRequirementFromTask\(projectId, task, title, undefined, projectIds\)/);
  assert.match(chat, /createConversation\(projectId, undefined, permissionMode, record\.id\)/);
  assert.match(chat, /aria-label="需求会话关联项目"/);
  assert.match(chat, /mode="multiple"[\s\S]*?projectIds[\s\S]*?projectId: projectIds\[0\]/);
  assert.match(chat, /projectIds: primaryProjectId \? \[primaryProjectId\] : \[\]/);
  assert.match(chat, /listRequirementRepositories\(projectIds\)/);
  assert.match(chat, /aria-label="需求会话名称"/);
  assert.match(chat, /aria-label="需求会话权限"/);
  assert.match(chat, /title: task\.requirementName/);
  assert.doesNotMatch(chat, /await createBoardConversation\(task, matches\[0\]\.id\)/);
});

test('看板创建会话可直接讨论或配置多仓库分支后一次进入开发', () => {
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  assert.match(chat, /aria-label="需求会话方式"/);
  assert.match(chat, /讨论需求（不创建分支）/);
  assert.match(chat, /开始开发（配置仓库和分支）/);
  assert.match(chat, /aria-label="目标仓库"/);
  assert.match(chat, /mode="multiple"/);
  assert.match(chat, /repositoryPaths: items\.map\(\(item\) => item\.path\)/);
  assert.match(chat, /boardRepositoryPickerVisible/);
  assert.match(chat, /REQUIREMENT_BRANCH_MODE\.NEW, label: '新分支（基于 origin\/master）'/);
  assert.match(chat, /REQUIREMENT_BRANCH_MODE\.EXISTING, label: '已有本地分支'/);
  const flow = chat.match(/async function createBoardConversation[\s\S]*?\n  \}/)[0];
  assert.match(flow, /if \(mode === BOARD_CONVERSATION_MODE\.DEVELOPMENT\)[\s\S]*?startRequirement\(projectId, record\.id, undefined, undefined, configs\)/);
  assert.equal((flow.match(/createConversation\(/g) || []).length, 1);
  assert.match(flow, /record\.activatedConversationIds\?\.\[0\]/);
  assert.match(flow, /openConv\(conversationId\)/);
  assert.ok(flow.indexOf('startRequirement') < flow.indexOf('createConversation'));
});

test('新建需求始终提供已有会话关联入口并保留聊天上下文', () => {
  const manager = fs.readFileSync('app/renderer/src/components/RequirementCreateModal.jsx', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  assert.match(manager, /aria-label="关联已有会话"/);
  assert.match(manager, /window\.agent\.listConversations\(\)/);
  assert.match(manager, /linkable\.filter\([\s\S]*?\.map/);
  assert.match(manager, /关联会话会保留聊天记录并切换到该需求/);
  assert.match(manager, /createRequirement\(projectIds\[0\], title\.trim\(\), type, conversationId, projectIds\)/);
  assert.match(manager, /reloadCurrent\(\)/);
  assert.match(main, /function bindConversationToRequirement[\s\S]*?conv\.requirementId = record\.id/);
  assert.match(main, /function bindConversationToRequirement[\s\S]*?conv\.initialWorkdir = discussionOnly \? project\.path : verifyWorkspace/);
  assert.match(main, /会话正在执行或等待执行，请结束后再关联需求/);
  const conversation = {
    id: 'conversation-a',
    title: '原会话',
    messages: [{ role: 'user', text: '保留这段讨论' }],
    projectSessions: { 'project-a': { sessionId: 'old-project-session', workdir: '/old-workdir' } },
  };
  const running = new Map();
  const context = {
    store: { getConversation: () => conversation, saveConversation: () => {} },
    running,
    pendingMessageQueue: { load: () => ({}) },
    compactingConversations: new Set(),
    requirementProject: () => ({ id: 'project-a', path: '/projects/project-a' }),
    WORKSPACE_MODE: { AUTO: 'auto' },
    verifyWorkspace: () => ({ cwd: '/worktrees/requirement-a' }),
  };
  vm.runInNewContext(`${main.match(/function assertRequirementLinkableConversation[\s\S]*?\n\}/)[0]}\n${main.match(/function bindConversationToRequirement[\s\S]*?\n\}/)[0]}`, context);
  running.set('task-a', { convId: conversation.id });
  assert.throws(() => context.bindConversationToRequirement(conversation.id, { id: 'requirement-a', projectId: 'project-a' }), /正在执行或等待执行/);
  running.clear();
  context.bindConversationToRequirement(conversation.id, {
    id: 'requirement-a', projectId: 'project-a', title: '新需求', ready: true,
    boardTask: { context: '需求资料' },
  });
  assert.equal(conversation.requirementId, 'requirement-a');
  assert.equal(conversation.initialProjectId, 'project-a');
  assert.equal(conversation.initialWorkdir, '/worktrees/requirement-a');
  assert.equal(conversation.discussionOnly, false);
  assert.equal(conversation.alias, '新需求');
  assert.equal(conversation.requirementContext, '需求资料');
  assert.equal(conversation.messages[0].text, '保留这段讨论');
  assert.equal(conversation.projectSessions['project-a'], undefined);
});

test('开始开发激活已关联讨论会话并优先打开原会话', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const manager = fs.readFileSync('app/renderer/src/components/RequirementDetail.jsx', 'utf8');
  const conversation = {
    id: 'conversation-a', requirementId: 'requirement-a', discussionOnly: true,
    initialProjectId: 'project-a', initialWorkdir: '/projects/project-a',
    initialWorkspace: 'auto', permissionMode: 'acceptEdits', alias: '需求名称',
    messages: [{ role: 'user', text: '保留这段讨论' }],
    projectSessions: { 'project-a': { sessionId: 'old-project-session', workdir: '/projects/project-a' } },
  };
  const otherConversation = { id: 'conversation-b', requirementId: 'requirement-b', discussionOnly: true };
  const saved = [];
  const context = {
    store: {
      listConversations: () => [conversation, otherConversation],
      saveConversation: (item) => saved.push(item.id),
    },
    WORKSPACE_MODE: { AUTO: 'auto' },
  };
  vm.runInNewContext(main.match(/function activateRequirementConversations[\s\S]*?\n\}/)[0], context);
  const ids = context.activateRequirementConversations({ id: 'requirement-a', projectId: 'project-a', cwd: '/worktrees/requirement-a' });
  assert.deepEqual(Array.from(ids), ['conversation-a']);
  assert.equal(conversation.discussionOnly, false);
  assert.equal(conversation.initialWorkdir, '/worktrees/requirement-a');
  assert.equal(conversation.initialWorkspace, 'auto');
  assert.equal(conversation.projectSessions['project-a'], undefined);
  assert.equal(conversation.permissionMode, 'acceptEdits');
  assert.equal(conversation.alias, '需求名称');
  assert.equal(conversation.messages[0].text, '保留这段讨论');
  assert.equal(otherConversation.discussionOnly, true);
  assert.deepEqual(saved, ['conversation-a']);
  assert.match(main, /!previous\.ready && requirementUsage\(previous, false\)\.inUse/);
  assert.match(main, /activateRequirementConversations\(record\)/);
  const start = manager.match(/const item = await window\.agent\.startRequirement[\s\S]*?return item;/)[0];
  assert.match(start, /item\.activatedConversationIds\.includes\(currentConvId\)/);
  assert.match(start, /useStore\.getState\(\)\.openConv\(conversationId\)/);
  assert.match(start, /else await newConversation\(\)/);
});

test('需求讨论会话使用所选权限且允许后续切换', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  assert.doesNotMatch(main, /permissionMode: discussionOnly/);
  assert.doesNotMatch(chat, /disabled=\{fixedFullAccess \|\| conv\?\.discussionOnly \|\| running\}/);
  assert.match(chat, /需求讨论 · \{currentPermission\.label\}/);
  const conversation = { id: 'conversation-a', discussionOnly: true, permissionMode: 'plan' };
  let setPermission;
  vm.runInNewContext(main.match(/ipcMain\.handle\('conv:setPermission'[\s\S]*?\n\}\);/)[0], {
    ipcMain: { handle: (channel, handler) => { if (channel === 'conv:setPermission') setPermission = handler; } },
    store: { getConversation: () => conversation, saveConversation: () => {} },
    PERMISSION_MODE: { READ_ONLY: 'plan', WORKSPACE_WRITE: 'acceptEdits', FULL_ACCESS: 'bypassPermissions' },
  });
  const result = setPermission(null, conversation.id, 'acceptEdits');
  assert.equal(result.ok, true);
  assert.equal(result.permissionMode, 'acceptEdits');
  assert.equal(conversation.permissionMode, 'acceptEdits');
});

test('需求资料随会话持久化、分支继承并注入后续任务', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const store = fs.readFileSync('lib/store.js', 'utf8');
  assert.match(main, /upsertFromBoard\(requirementProject\(projectId\)\.id, normalizeBoardRequirement\(task\), title, requirementProjectIds\(projectId, projectIds\)\)/);
  assert.match(main, /requirementContext: record\.boardTask\?\.context \|\| null/);
  assert.match(main, /conv\.requirementContext \|\| ''/);
  assert.match(main, /persistentContext[\s\S]*?【本次请求】/);
  assert.match(store, /requirementContext: extra\.requirementContext \|\| null/);
  assert.match(store, /requirementContext: source\.requirementContext \|\| null/);
});

test('创建和编辑需求支持多项目关联并读取跨项目仓库', () => {
  const create = fs.readFileSync('app/renderer/src/components/RequirementCreateModal.jsx', 'utf8');
  const detail = fs.readFileSync('app/renderer/src/components/RequirementDetail.jsx', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  assert.match(create, /aria-label="需求关联项目"[\s\S]*?mode="multiple"[\s\S]*?value=\{projectIds\}/);
  assert.match(detail, /aria-label="编辑需求关联项目"[\s\S]*?mode="multiple"[\s\S]*?updateRequirementProjects\(record\.projectId, record\.id, value\)/);
  assert.match(detail, /listRequirementRepositories\(projectKey\.split\(','\)\)/);
  assert.match(main, /function requirementProjectContext[\s\S]*?relatedProjects: projects/);
  assert.match(main, /function requirementProject[\s\S]*?projectsStore\.chineseName\(project\)/);
  assert.match(main, /requirements\.start\(requirementProjectContext\(previous\)/);
  assert.match(preload, /updateRequirementProjects: \(\.\.\.args\) => ipcRenderer\.invoke\('requirements:updateProjects', \.\.\.args\)/);
});
