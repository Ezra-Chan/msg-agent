'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { registerWorkspaceIpc } = require('../app/workspace-ipc');
const { createScheduler } = require('../lib/scheduler');

function setup(context, repositories = []) {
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
  const workspace = registerWorkspaceIpc({ ipcMain, shell: {}, resolveConvWorkdir, resolveConvRepositories: () => repositories, getScheduler: () => scheduler });
  context.after(() => { workspace.destroy(); fs.rmSync(directory, { recursive: true, force: true }); });
  return { directory, handlers, scheduler, workspace, ipcMain, invalidate: () => { valid = false; } };
}

test('多仓库需求分别展示真实分支和改动，并按仓库读取 diff', async (context) => {
  const repositories = [];
  const { directory, handlers } = setup(context, repositories);
  for (const [name, branch] of [['系统 A', 'feature/system-a'], ['系统 B', 'feature/system-b']]) {
    const cwd = path.join(directory, name);
    fs.mkdirSync(cwd);
    execFileSync('git', ['init', '--quiet'], { cwd });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd });
    execFileSync('git', ['checkout', '--quiet', '-b', branch], { cwd });
    fs.writeFileSync(path.join(cwd, 'index.txt'), 'initial\n');
    execFileSync('git', ['add', 'index.txt'], { cwd });
    execFileSync('git', ['commit', '--quiet', '-m', 'initial'], { cwd });
    repositories.push({ cwd, name, branch });
  }
  fs.writeFileSync(path.join(repositories[0].cwd, 'index.txt'), 'changed\n');
  const info = await handlers.get('workspace:info')({}, 'conv-a');
  assert.equal(info.isRepo, false);
  assert.equal(info.repositories.length, 2);
  assert.deepEqual(info.repositories.map((item) => item.name), ['系统 A', '系统 B']);
  assert.deepEqual(info.repositories.map((item) => item.branch), ['feature/system-a', 'feature/system-b']);
  assert.deepEqual(info.repositories.map((item) => item.files.length), [1, 0]);
  const diff = await handlers.get('workspace:fileDiff')({}, 'conv-a', 'index.txt', '', repositories[0].cwd);
  assert.match(diff, /-initial/);
  assert.match(diff, /\+changed/);
  const contents = await handlers.get('workspace:fileContents')({}, 'conv-a', 'index.txt', '', repositories[0].cwd);
  assert.equal(contents.ok, true);
  assert.equal(contents.modified, 'changed\n');
  assert.equal((await handlers.get('workspace:gitStage')({}, 'conv-a', 'stage-file', 'index.txt', '', repositories[0].cwd)).ok, true);
  const stagedInfo = await handlers.get('workspace:info')({}, 'conv-a');
  assert.equal(stagedInfo.repositories[0].stagedFiles.length, 1);
  assert.equal(stagedInfo.repositories[1].stagedFiles.length, 0);
  assert.equal((await handlers.get('workspace:gitHistory')({}, 'conv-a', 50, repositories[0].cwd)).length, 1);
  assert.equal((await handlers.get('workspace:gitAction')({}, 'conv-a', 'commit', { message: 'change' }, repositories[0].cwd)).ok, true);
  const history = await handlers.get('workspace:gitHistory')({}, 'conv-a', 50, repositories[0].cwd);
  assert.equal(history.length, 2);
  assert.equal(history[0].subject, 'change');
  assert.equal((await handlers.get('workspace:info')({}, 'conv-a')).repositories[0].files.length, 0);
  fs.writeFileSync(path.join(repositories[1].cwd, 'index.txt'), 'discard me\n');
  assert.equal((await handlers.get('workspace:gitAction')({}, 'conv-a', 'discardAll', undefined, repositories[1].cwd)).ok, true);
  assert.equal(fs.readFileSync(path.join(repositories[1].cwd, 'index.txt'), 'utf8'), 'initial\n');
  assert.equal((await handlers.get('workspace:info')({}, 'conv-a')).repositories.every((item) => item.files.length === 0), true);
  const rejected = await handlers.get('workspace:fileDiff')({}, 'conv-a', 'index.txt', '', directory);
  assert.match(rejected, /仓库不属于当前需求/);
  await assert.rejects(handlers.get('workspace:gitHistory')({}, 'conv-a', 50, directory), /仓库不属于当前需求/);
});

test('需求编辑器写入等待 Agent 目录锁，等待期间仍标记资源占用', { timeout: 5000 }, async (context) => {
  const { directory, handlers, scheduler, workspace } = setup(context);
  const lease = await scheduler.acquire({ path: directory, requirement: { id: 'requirement-a' } }, { engine: 'codex' });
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
  const lease = await scheduler.acquire({ path: directory, requirement: { id: 'requirement-a' } }, { engine: 'codex' });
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
