'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { SETUP_STAGE, SETUP_STATUS, runCommand, setupWorktree } = require('../lib/worktree-setup');

function fixture(context, manifest = { name: 'worktree-setup-test' }, lock = 'package-lock.json') {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-worktree-setup-')));
  context.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  if (manifest) fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify(manifest));
  if (lock) fs.writeFileSync(path.join(cwd, lock), '{}\n');
  return cwd;
}

function execution(calls, overrides = {}) {
  return async (command, args, options) => {
    calls.push({ command, args, options });
    if (overrides.fail?.(command, args)) throw new Error('模拟命令失败');
    if (command === 'git' && args[0] === 'rev-parse') return { stdout: '.git/hooks/pre-commit\n', output: '.git/hooks/pre-commit\n' };
    return { stdout: '', output: '' };
  };
}

for (const item of [
  { name: 'npm', lock: 'package-lock.json', install: ['ci'], verify: ['ls', '--depth=0'] },
  { name: 'pnpm', lock: 'pnpm-lock.yaml', install: ['install', '--frozen-lockfile'], verify: ['ls', '--depth=0'] },
  { name: 'yarn', lock: 'yarn.lock', install: ['install', '--frozen-lockfile'], verify: ['check', '--integrity'] },
]) {
  test(`${item.name} 按锁文件安装、验证依赖、构建和提交钩子并上报进度`, async (context) => {
    const cwd = fixture(context, { name: item.name, scripts: { build: 'node build.js' } }, item.lock);
    const hook = path.join(cwd, '.git/hooks/pre-commit');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\n');
    const calls = [];
    const events = [];
    await setupWorktree(cwd, { execute: execution(calls), onProgress: (event) => events.push(event) });
    assert.deepEqual(calls.map(({ command, args }) => [command, ...args]), [
      [item.name, ...item.install],
      [item.name, ...item.verify],
      [item.name, 'run', 'build'],
      ['git', 'rev-parse', '--git-path', 'hooks/pre-commit'],
      ['git', 'hook', 'run', 'pre-commit'],
    ]);
    assert.ok(calls.every(({ options }) => options.cwd === cwd));
    assert.ok(calls.every(({ options }) => !options.onOutput), '安装、构建和钩子阶段不向前端推送原始命令输出');
    assert.ok(events.some((event) => event.stage === SETUP_STAGE.INSTALL && event.status === SETUP_STATUS.RUNNING));
    assert.ok(events.some((event) => event.stage === SETUP_STAGE.BUILD && event.status === SETUP_STATUS.SUCCESS));
    assert.deepEqual(events.at(-1), { stage: SETUP_STAGE.COMPLETE, status: SETUP_STATUS.SUCCESS, progress: 100, message: '工作区初始化完成', detail: '' });
  });
}

test('有 package.json 但缺少锁文件时默认用 npm install 安装依赖', async (context) => {
  const cwd = fixture(context, { name: 'missing-lock' }, null);
  const calls = [];
  const events = [];
  await setupWorktree(cwd, { execute: execution(calls), onProgress: (event) => events.push(event) });
  assert.deepEqual(calls.map(({ command, args }) => [command, ...args]), [
    ['npm', 'install'],
    ['npm', 'ls', '--depth=0'],
    ['git', 'rev-parse', '--git-path', 'hooks/pre-commit'],
  ]);
  const installEvent = events.find((event) => event.stage === SETUP_STAGE.INSTALL && event.status === SETUP_STATUS.RUNNING);
  assert.match(installEvent.message, /未找到锁文件/);
  assert.equal(events.at(-1).status, SETUP_STATUS.SUCCESS);
});

for (const item of [
  { name: 'pnpm', declared: 'pnpm@9.12.0', install: ['install'] },
  { name: 'yarn', declared: 'yarn@4.5.0', install: ['install'] },
]) {
  test(`缺少锁文件时按 package.json 的 packageManager 使用 ${item.name} 安装依赖`, async (context) => {
    const cwd = fixture(context, { name: `${item.name}-fallback`, packageManager: item.declared }, null);
    const calls = [];
    await setupWorktree(cwd, { execute: execution(calls) });
    assert.deepEqual(calls[0].args, item.install);
    assert.equal(calls[0].command, item.name);
  });
}

test('安装失败立即报告并停止后续依赖、构建和钩子检查', async (context) => {
  const cwd = fixture(context);
  const calls = [];
  const events = [];
  const execute = execution(calls, { fail: (command, args) => command === 'npm' && args[0] === 'ci' });
  await assert.rejects(setupWorktree(cwd, { execute, onProgress: (event) => events.push(event) }), /安装依赖（npm）失败：模拟命令失败/);
  assert.equal(calls.length, 1);
  assert.equal(events.at(-1).stage, SETUP_STAGE.INSTALL);
  assert.equal(events.at(-1).status, SETUP_STATUS.ERROR);
});

test('构建和提交钩子失败均直接报告', async (context) => {
  const cwd = fixture(context, { name: 'checks', scripts: { build: 'node build.js' } });
  const hook = path.join(cwd, '.git/hooks/pre-commit');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\n');
  const buildCalls = [];
  await assert.rejects(setupWorktree(cwd, {
    execute: execution(buildCalls, { fail: (command, args) => command === 'npm' && args[0] === 'run' }),
  }), /验证构建失败：模拟命令失败/);
  assert.equal(buildCalls.at(-1).args[0], 'run');
  const hookCalls = [];
  await assert.rejects(setupWorktree(cwd, {
    execute: execution(hookCalls, { fail: (command, args) => command === 'git' && args[0] === 'hook' }),
  }), /Git 提交钩子验证失败：模拟命令失败/);
  assert.deepEqual(hookCalls.at(-1).args, ['hook', 'run', 'pre-commit']);
});

test('命令结果分离标准输出和错误输出，避免污染钩子路径', async () => {
  const result = await runCommand(process.execPath, ['-e', "process.stdout.write('hook-path\\n'); process.stderr.write('warning\\n')"]);
  assert.equal(result.stdout, 'hook-path\n');
  assert.match(result.output, /warning/);
  assert.doesNotMatch(result.stdout, /warning/);
});

test('真实 npm 工作区可完成依赖、构建和 pre-commit 完整检查', { timeout: 120000 }, async (context) => {
  const cwd = fixture(context, {
    name: 'real-worktree-setup', version: '1.0.0', private: true, scripts: { build: 'node build.js' },
  });
  fs.writeFileSync(path.join(cwd, 'package-lock.json'), JSON.stringify({
    name: 'real-worktree-setup', version: '1.0.0', lockfileVersion: 3, requires: true,
    packages: { '': { name: 'real-worktree-setup', version: '1.0.0' } },
  }));
  fs.writeFileSync(path.join(cwd, 'build.js'), "require('fs').writeFileSync('build-output.txt', 'ok');\n");
  execFileSync('git', ['init'], { cwd, stdio: 'ignore' });
  const hook = path.join(cwd, '.git/hooks/pre-commit');
  fs.writeFileSync(hook, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const events = [];
  await setupWorktree(cwd, { onProgress: (event) => events.push(event) });
  assert.equal(fs.readFileSync(path.join(cwd, 'build-output.txt'), 'utf8'), 'ok');
  assert.equal(events.at(-1).stage, SETUP_STAGE.COMPLETE);
  assert.equal(events.at(-1).status, SETUP_STATUS.SUCCESS);
});

test('需求管理和看板开工均展示初始化阶段、进度与详细原因', () => {
  const component = fs.readFileSync(path.join(__dirname, '../app/renderer/src/components/RequirementSetupProgress.jsx'), 'utf8');
  const manager = fs.readFileSync(path.join(__dirname, '../app/renderer/src/components/RequirementDetail.jsx'), 'utf8');
  const chat = fs.readFileSync(path.join(__dirname, '../app/renderer/src/components/Chat.jsx'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '../app/preload.js'), 'utf8');
  assert.match(component, /<Progress percent=\{progress\.progress\} status=\{status\}/);
  assert.match(component, /progress\.repositoryName/);
  assert.match(component, /progress\.detail/);
  assert.match(manager, /onRequirementSetupProgress/);
  assert.match(manager, /<RequirementSetupProgress progress=\{currentSetupProgress\}/);
  assert.match(chat, /onRequirementSetupProgress/);
  assert.match(chat, /<RequirementSetupProgress progress=\{boardSetupProgress/);
  assert.match(preload, /onRequirementSetupProgress:[\s\S]*?requirements:setupProgress/);
});
