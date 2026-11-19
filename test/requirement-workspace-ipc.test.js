'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { registerWorkspaceIpc } = require('../app/workspace-ipc');
const { createScheduler } = require('../lib/scheduler');

function setup(context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-requirement-ipc-'));
  const handlers = new Map();
  const ipcMain = new EventEmitter();
  ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
  const scheduler = createScheduler({ maxConcurrent: 2 });
  let valid = true;
  const resolveConvWorkdir = () => {
    if (!valid) throw new Error('需求目录或分支已变化');
    return { cwd: directory, requirementId: 'requirement-a' };
  };
  const workspace = registerWorkspaceIpc({ ipcMain, shell: {}, resolveConvWorkdir, getScheduler: () => scheduler });
  context.after(() => { workspace.destroy(); fs.rmSync(directory, { recursive: true, force: true }); });
  return { directory, handlers, scheduler, workspace, ipcMain, invalidate: () => { valid = false; } };
}

test('需求编辑器写入等待 Agent 目录锁，等待期间仍标记资源占用', { timeout: 5000 }, async (context) => {
  const { directory, handlers, scheduler, workspace } = setup(context);
  const lease = await scheduler.acquire({ path: directory, requirement: { id: 'requirement-a' } });
  context.after(lease.release);
  const target = path.join(directory, 'sample.txt');
  fs.writeFileSync(target, 'initial');
  const pending = handlers.get('workspace:writeFile')({}, 'conv-a', 'sample.txt', 'saved');
  assert.equal(workspace.inUse(new Set(['conv-a'])), true);
  assert.equal(fs.readFileSync(target, 'utf8'), 'initial');
  lease.release();
  assert.equal((await pending).ok, true);
  assert.equal(fs.readFileSync(target, 'utf8'), 'saved');
  assert.equal(workspace.inUse(new Set(['conv-a'])), false);
  assert.equal(scheduler.status().running, 0);
});

test('拿到目录锁后再次校验分支，拒绝过期写入并释放资源', { timeout: 5000 }, async (context) => {
  const { directory, handlers, scheduler, workspace, invalidate } = setup(context);
  const lease = await scheduler.acquire({ path: directory, requirement: { id: 'requirement-a' } });
  context.after(lease.release);
  const pending = handlers.get('workspace:writeFile')({}, 'conv-a', 'sample.txt', 'invalid');
  const rejected = assert.rejects(pending, /分支已变化/);
  invalidate();
  lease.release();
  await rejected;
  assert.equal(fs.existsSync(path.join(directory, 'sample.txt')), false);
  assert.equal(workspace.inUse(new Set(['conv-a'])), false);
  assert.equal(scheduler.status().running, 0);
});

test('需求分支不可从源码面板切换，编辑器关闭或窗口销毁后释放占用', async (context) => {
  const { handlers, workspace, ipcMain } = setup(context);
  assert.equal((await handlers.get('workspace:switchBranch')({}, 'conv-a', 'master')).ok, false);
  const sender = new EventEmitter();
  const ids = new Set(['conv-a']);
  ipcMain.emit('workspace:editorOpen', { sender }, 'conv-a', true);
  assert.equal(workspace.inUse(ids), true);
  ipcMain.emit('workspace:editorOpen', { sender }, 'conv-a', false);
  assert.equal(workspace.inUse(ids), false);
  ipcMain.emit('workspace:editorOpen', { sender }, 'conv-a', true);
  sender.emit('destroyed');
  assert.equal(workspace.inUse(ids), false);
});
