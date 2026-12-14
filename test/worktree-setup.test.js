'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { PNPM_OPTIONS, SETUP_STAGE, SETUP_STATUS, runCommand, setupWorktree } = require('../lib/worktree-setup');

const STORE = path.join(os.tmpdir(), 'msg-agent-pnpm-store');
delete process.env.MSG_AGENT_PNPM_STORE;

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
    // pnpm 导入和安装会写出 pnpm-lock.yaml，用来验证安装后不把未跟踪锁文件留在工作树
    const pnpm = command === 'pnpm' || (command === 'npx' && args.some((arg) => /pnpm@\d/.test(arg)));
    const lock = path.join(options.cwd, 'pnpm-lock.yaml');
    if (pnpm && (args.includes('import') || args.includes('install')) && !fs.existsSync(lock)) fs.writeFileSync(lock, 'lockfileVersion: 9.0\n');
    if (overrides.fail?.(command, args)) throw new Error('模拟命令失败');
    if (command === 'node') return { stdout: `${overrides.node || 'v22.0.0'}\n`, output: `${overrides.node || 'v22.0.0'}\n` };
    if (command === 'git' && args[0] === 'rev-parse') return { stdout: '.git/hooks/pre-commit\n', output: '.git/hooks/pre-commit\n' };
    return { stdout: '', output: '' };
  };
}

function withHook(cwd) {
  const hook = path.join(cwd, '.git/hooks/pre-commit');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\n');
}

test('npm 锁项目先导入锁文件，再用 pnpm 共享 store 安装并验证依赖、构建和提交钩子', async (context) => {
  const cwd = fixture(context, { name: 'npm-lock', scripts: { build: 'node build.js' } }, 'package-lock.json');
  withHook(cwd);
  const calls = [];
  const events = [];
  await setupWorktree(cwd, { execute: execution(calls), storeDir: STORE, onProgress: (event) => events.push(event) });
  assert.deepEqual(calls.map(({ command, args }) => [command, ...args]), [
    ['node', '--version'],
    ['pnpm', 'import'],
    ['pnpm', 'install', '--store-dir', STORE, ...PNPM_OPTIONS],
    ['pnpm', 'ls', '--depth=0'],
    ['pnpm', 'run', 'build'],
    ['git', 'rev-parse', '--git-path', 'hooks/pre-commit'],
    ['git', 'hook', 'run', 'pre-commit'],
  ]);
  assert.ok(calls.every(({ options }) => options.cwd === cwd));
  assert.ok(calls.every(({ options }) => !options.onOutput), '安装、构建和钩子阶段不向前端推送原始命令输出');
  assert.equal(fs.existsSync(path.join(cwd, 'pnpm-lock.yaml')), false, '本次生成的 pnpm-lock.yaml 不留在工作树');
  assert.ok(events.some((event) => event.stage === SETUP_STAGE.INSTALL && event.status === SETUP_STATUS.RUNNING));
  assert.ok(events.some((event) => event.stage === SETUP_STAGE.BUILD && event.status === SETUP_STATUS.SUCCESS));
  assert.deepEqual(events.at(-1), { stage: SETUP_STAGE.COMPLETE, status: SETUP_STATUS.SUCCESS, progress: 100, message: '工作区初始化完成', detail: '' });
});

test('已有 pnpm 锁文件时按锁定版本安装，锁文件保持不变', async (context) => {
  const cwd = fixture(context, { name: 'pnpm-lock' }, 'pnpm-lock.yaml');
  const calls = [];
  await setupWorktree(cwd, { execute: execution(calls), storeDir: STORE });
  assert.deepEqual(calls.map(({ command, args }) => [command, ...args]), [
    ['node', '--version'],
    ['pnpm', 'install', '--frozen-lockfile', '--store-dir', STORE, ...PNPM_OPTIONS],
    ['pnpm', 'ls', '--depth=0'],
    ['git', 'rev-parse', '--git-path', 'hooks/pre-commit'],
  ]);
  assert.equal(fs.readFileSync(path.join(cwd, 'pnpm-lock.yaml'), 'utf8'), '{}\n');
});

test('没有锁文件时直接用 pnpm 安装，未指定 store 目录时用 pnpm 自己的 store', async (context) => {
  const cwd = fixture(context, { name: 'missing-lock' }, null);
  const calls = [];
  const events = [];
  await setupWorktree(cwd, { execute: execution(calls), onProgress: (event) => events.push(event) });
  assert.deepEqual(calls.map(({ command, args }) => [command, ...args]), [
    ['node', '--version'],
    ['pnpm', 'install', ...PNPM_OPTIONS],
    ['pnpm', 'ls', '--depth=0'],
    ['git', 'rev-parse', '--git-path', 'hooks/pre-commit'],
  ]);
  assert.equal(fs.existsSync(path.join(cwd, 'pnpm-lock.yaml')), false);
  assert.equal(events.at(-1).status, SETUP_STATUS.SUCCESS);
});

test('设置 MSG_AGENT_PNPM_STORE 时改用指定的 store 目录', async (context) => {
  const cwd = fixture(context, { name: 'env-store' }, null);
  const calls = [];
  process.env.MSG_AGENT_PNPM_STORE = STORE;
  context.after(() => { delete process.env.MSG_AGENT_PNPM_STORE; });
  await setupWorktree(cwd, { execute: execution(calls) });
  assert.deepEqual(calls.map(({ command, args }) => [command, ...args]), [
    ['node', '--version'],
    ['pnpm', 'install', '--store-dir', STORE, ...PNPM_OPTIONS],
    ['pnpm', 'ls', '--depth=0'],
    ['git', 'rev-parse', '--git-path', 'hooks/pre-commit'],
  ]);
});

for (const item of [
  { name: 'node14 项目使用 pnpm 7', manifest: { name: 'node14', engines: { node: '>=14.19.0' } }, expected: 'pnpm@7' },
  { name: 'node16 项目使用 pnpm 8', manifest: { name: 'node16', volta: { node: '16.20.2' } }, expected: 'pnpm@8' },
  { name: '声明 pnpm 9 时使用 pnpm 9', manifest: { name: 'declared', packageManager: 'pnpm@9.12.0' }, expected: 'pnpm@9' },
  { name: 'node14 项目声明 pnpm 9 时降到 pnpm 7', manifest: { name: 'declared-node14', packageManager: 'pnpm@9.12.0', engines: { node: '^14.19.0' } }, expected: 'pnpm@7' },
]) {
  test(item.name, async (context) => {
    const cwd = fixture(context, item.manifest, null);
    const calls = [];
    await setupWorktree(cwd, { execute: execution(calls), storeDir: STORE });
    const install = calls.find(({ command }) => command === 'npx');
    assert.deepEqual(install.args, ['--yes', `--package=${item.expected}`, 'pnpm', 'install', '--store-dir', STORE, ...PNPM_OPTIONS]);
  });
}

test('项目未声明 node 版本但实际运行环境是 node 14 时使用 pnpm 7', async (context) => {
  const cwd = fixture(context, { name: 'runtime-node14' }, null);
  const calls = [];
  await setupWorktree(cwd, { execute: execution(calls, { node: 'v14.19.0' }), storeDir: STORE });
  const install = calls.find(({ command }) => command === 'npx');
  assert.deepEqual(install.args, ['--yes', '--package=pnpm@7', 'pnpm', 'install', '--store-dir', STORE, ...PNPM_OPTIONS]);
});

test('声明的 node 版本高于实际运行环境时按实际环境降档', async (context) => {
  const cwd = fixture(context, { name: 'declared-node20', engines: { node: '>=20.0.0' } }, null);
  const calls = [];
  await setupWorktree(cwd, { execute: execution(calls, { node: 'v14.19.0' }), storeDir: STORE });
  const install = calls.find(({ command }) => command === 'npx');
  assert.deepEqual(install.args, ['--yes', '--package=pnpm@7', 'pnpm', 'install', '--store-dir', STORE, ...PNPM_OPTIONS]);
});

test('探测不到实际 node 版本时按项目声明选择，不影响安装', async (context) => {
  const cwd = fixture(context, { name: 'no-node' }, null);
  const calls = [];
  await setupWorktree(cwd, { execute: execution(calls, { fail: (command) => command === 'node' }), storeDir: STORE });
  assert.deepEqual(calls.map(({ command, args }) => [command, ...args]), [
    ['node', '--version'],
    ['pnpm', 'install', '--store-dir', STORE, ...PNPM_OPTIONS],
    ['pnpm', 'ls', '--depth=0'],
    ['git', 'rev-parse', '--git-path', 'hooks/pre-commit'],
  ]);
});

test('pnpm 安装失败时回退原包管理器并继续验证', async (context) => {
  const cwd = fixture(context, { name: 'fallback', scripts: { build: 'node build.js' } }, 'package-lock.json');
  withHook(cwd);
  const calls = [];
  const events = [];
  const execute = execution(calls, { fail: (command, args) => command === 'pnpm' && args[0] === 'install' });
  await setupWorktree(cwd, { execute, storeDir: STORE, onProgress: (event) => events.push(event) });
  assert.deepEqual(calls.map(({ command, args }) => [command, ...args]), [
    ['node', '--version'],
    ['pnpm', 'import'],
    ['pnpm', 'install', '--store-dir', STORE, ...PNPM_OPTIONS],
    ['npm', 'ci'],
    ['npm', 'ls', '--depth=0'],
    ['npm', 'run', 'build'],
    ['git', 'rev-parse', '--git-path', 'hooks/pre-commit'],
    ['git', 'hook', 'run', 'pre-commit'],
  ]);
  assert.ok(events.some((event) => event.stage === SETUP_STAGE.INSTALL && /pnpm 安装失败，回退 npm/.test(event.message)));
  assert.equal(fs.existsSync(path.join(cwd, 'pnpm-lock.yaml')), false);
  assert.equal(events.at(-1).status, SETUP_STATUS.SUCCESS);
});

test('pnpm 和回退安装都失败时立即报告并停止后续检查', async (context) => {
  const cwd = fixture(context);
  const calls = [];
  const events = [];
  const execute = execution(calls, { fail: (command, args) => args.includes('install') || (command === 'npm' && args[0] === 'ci') });
  await assert.rejects(setupWorktree(cwd, { execute, storeDir: STORE, onProgress: (event) => events.push(event) }), /安装依赖（npm）失败：模拟命令失败/);
  assert.equal(calls.length, 4);
  assert.equal(events.at(-1).stage, SETUP_STAGE.INSTALL);
  assert.equal(events.at(-1).status, SETUP_STATUS.ERROR);
});

test('构建和提交钩子失败均直接报告', async (context) => {
  const cwd = fixture(context, { name: 'checks', scripts: { build: 'node build.js' } }, null);
  withHook(cwd);
  const buildCalls = [];
  await assert.rejects(setupWorktree(cwd, {
    execute: execution(buildCalls, { fail: (command, args) => command === 'pnpm' && args[0] === 'run' }), storeDir: STORE,
  }), /验证构建失败：模拟命令失败/);
  assert.deepEqual(buildCalls.at(-1).args, ['run', 'build']);
  const hookCalls = [];
  await assert.rejects(setupWorktree(cwd, {
    execute: execution(hookCalls, { fail: (command, args) => command === 'git' && args[0] === 'hook' }), storeDir: STORE,
  }), /Git 提交钩子验证失败：模拟命令失败/);
  assert.deepEqual(hookCalls.at(-1).args, ['hook', 'run', 'pre-commit']);
});

test('命令结果分离标准输出和错误输出，避免污染钩子路径', async () => {
  const result = await runCommand(process.execPath, ['-e', "process.stdout.write('hook-path\\n'); process.stderr.write('warning\\n')"]);
  assert.equal(result.stdout, 'hook-path\n');
  assert.match(result.output, /warning/);
  assert.doesNotMatch(result.stdout, /warning/);
});

test('真实 pnpm 工作区可完成依赖、构建和 pre-commit 完整检查', { timeout: 180000 }, async (context) => {
  const cwd = fixture(context, {
    name: 'real-worktree-setup', version: '1.0.0', private: true, scripts: { build: 'node build.js' },
  }, null);
  const storeDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-pnpm-store-')));
  context.after(() => fs.rmSync(storeDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, 'package-lock.json'), JSON.stringify({
    name: 'real-worktree-setup', version: '1.0.0', lockfileVersion: 3, requires: true,
    packages: { '': { name: 'real-worktree-setup', version: '1.0.0' } },
  }));
  fs.writeFileSync(path.join(cwd, 'build.js'), "require('fs').writeFileSync('build-output.txt', 'ok');\n");
  execFileSync('git', ['init'], { cwd, stdio: 'ignore' });
  fs.writeFileSync(path.join(cwd, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const events = [];
  await setupWorktree(cwd, { storeDir, onProgress: (event) => events.push(event) });
  assert.equal(fs.readFileSync(path.join(cwd, 'build-output.txt'), 'utf8'), 'ok');
  assert.equal(fs.existsSync(path.join(cwd, 'pnpm-lock.yaml')), false);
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
