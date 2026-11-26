'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-bulk-delete-'));
process.env.MSG_AGENT_DATA = dataDirectory;
const store = require('../lib/store');

test.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));

test('批量删除会话一次更新索引并保留未选会话', () => {
  const first = store.createConversation('待删除一');
  const second = store.createConversation('待删除二');
  const retained = store.createConversation('保留');

  store.deleteConversations([first.id, second.id, first.id]);

  assert.equal(store.getConversation(first.id), null);
  assert.equal(store.getConversation(second.id), null);
  assert.ok(store.getConversation(retained.id));
  assert.deepEqual(store.listConversations().map((conversation) => conversation.id), [retained.id]);
});

test('批量删除链路暴露 IPC 并在列表提供选择和确认交互', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const rendererStore = fs.readFileSync('app/renderer/src/store.js', 'utf8');
  const list = fs.readFileSync('app/renderer/src/components/ConvList.jsx', 'utf8');

  assert.match(main, /ipcMain\.handle\('conv:deleteMany'/);
  assert.match(main, /运行中的会话不能删除/);
  assert.match(main, /ipcMain\.handle\('conv:delete'[\s\S]*?assertConversationDeletable\(id\)/);
  assert.match(main, /function requirementUsage\(record, includeWorkspace = true\)/);
  assert.match(main, /includeWorkspace && workspaceIpc\.inUse\(ids\)/);
  assert.match(preload, /deleteConversations: \(ids\) => ipcRenderer\.invoke\('conv:deleteMany', ids\)/);
  assert.match(rendererStore, /deleteConvs: async \(ids\)/);
  assert.match(list, /\{ key: 'batch', label: '批量管理', icon: <CheckSquareOutlined \/> \}/);
  assert.match(list, /key === 'batch'[\s\S]*?setBatchMode\(true\)/);
  assert.doesNotMatch(list, />批量管理<\/Button>/);
  assert.match(list, /batchMode \|\| showCount \? <div className="conversation-list__toolbar">/);
  assert.match(list, /删除选中的 \$\{targets\.length\} 个会话/);
  assert.match(list, /disabled=\{selectionDisabled\}/);
  assert.match(list, /onOk: async \(\) => \{[\s\S]*?await deleteConv\(conversation\.id\)[\s\S]*?message\.error\(error\?\.message \|\| '删除会话失败'\)/);
  assert.match(list, /await deleteConvs\(targets\)[\s\S]*?message\.error\(error\?\.message \|\| '批量删除会话失败'\)/);
});

test('需求目录已手动删除且编辑器占用未清理时仍允许删除会话', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const source = main.slice(main.indexOf('function requirementUsage('), main.indexOf('function requirementProject('))
    + main.slice(main.indexOf('function assertRequirementConversationIdle('), main.indexOf("ipcMain.handle('requirements:list'"));
  const record = { id: 'requirement-a', cwd: '/deleted/worktree' };
  const context = {
    store: {
      listConversations: () => [{ id: 'conv-a', requirementId: record.id }],
      getConversation: () => ({ id: 'conv-a', requirementId: record.id, initialProjectId: 'project-a' }),
    },
    requirements: { list: () => [record] },
    running: new Map(),
    pendingMessageQueue: { load: () => ({}) },
    scheduler: { status: () => ({ busyDirs: [] }) },
    compactingConversations: new Set(),
    workspaceIpc: { inUse: () => true },
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  assert.throws(() => vm.runInContext('assertRequirementConversationIdle("conv-a")', context), /需求仍在使用/);
  assert.doesNotThrow(() => vm.runInContext('assertRequirementConversationIdle("conv-a", true)', context));
  context.store.getConversation = () => ({ id: 'orphan', requirementId: 'missing', initialProjectId: 'project-a' });
  assert.doesNotThrow(() => vm.runInContext('assertRequirementConversationIdle("orphan")', context));
});

test('删除会话只检查目标会话自身，不被同一需求的其他排队会话误拦', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const start = main.indexOf('function assertConversationDeletable(');
  const source = main.slice(start, main.indexOf('\nipcMain.handle(', start));
  const context = {
    running: new Map([['task-a', { convId: 'conv-running' }]]),
    pendingMessageQueue: { load: () => ({ 'conv-queued': [{ id: 'queued' }], other: [{ id: 'other' }] }) },
    compactingConversations: new Set(['conv-compacting']),
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  assert.doesNotThrow(() => vm.runInContext('assertConversationDeletable("conv-idle")', context));
  assert.throws(() => vm.runInContext('assertConversationDeletable("conv-running")', context), /会话仍在使用/);
  assert.throws(() => vm.runInContext('assertConversationDeletable("conv-queued")', context), /会话仍在使用/);
  assert.throws(() => vm.runInContext('assertConversationDeletable("conv-compacting")', context), /会话仍在使用/);
});

test('排队消息算需求占用，但不阻塞需求分支切换', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const source = main.slice(main.indexOf('function requirementUsage('), main.indexOf('function requirementProject('));
  const context = {
    store: { listConversations: () => [{ id: 'conv-a', requirementId: 'requirement-a' }] },
    running: new Map(),
    pendingMessageQueue: { load: () => ({ 'conv-a': [{ id: 'queued' }] }) },
    scheduler: { status: () => ({ busyDirs: [] }) },
    compactingConversations: new Set(),
    workspaceIpc: { inUse: () => false },
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  const usage = vm.runInContext('requirementUsage({ id: "requirement-a", cwd: "/worktree" })', context);
  assert.equal(usage.waiting, true);
  assert.equal(usage.inUse, true);
  assert.equal(usage.active, false);
  assert.equal(usage.taskBusy, false);
});
