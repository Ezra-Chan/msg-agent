'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const SETUP_STAGE = Object.freeze({ CREATE: 'create', INSTALL: 'install', VERIFY: 'verify', BUILD: 'build', HOOKS: 'hooks', COMPLETE: 'complete' });
const SETUP_STATUS = Object.freeze({ RUNNING: 'running', SUCCESS: 'success', ERROR: 'error' });
const PACKAGE_MANAGERS = Object.freeze([
  { lock: 'pnpm-lock.yaml', command: 'pnpm', install: ['install', '--frozen-lockfile'], fallbackInstall: ['install'], verify: ['ls', '--depth=0'] },
  { lock: 'yarn.lock', command: 'yarn', install: ['install', '--frozen-lockfile'], fallbackInstall: ['install'], verify: ['check', '--integrity'] },
  { lock: 'package-lock.json', command: 'npm', install: ['ci'], fallbackInstall: ['install'], verify: ['ls', '--depth=0'] },
  { lock: 'npm-shrinkwrap.json', command: 'npm', install: ['ci'], fallbackInstall: ['install'], verify: ['ls', '--depth=0'] },
]);
const MANAGER_BY_COMMAND = new Map(PACKAGE_MANAGERS.map((item) => [item.command, item]));

function runCommand(command, args, { cwd, onOutput, timeout = 20 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let output = '';
    let settled = false;
    const append = (chunk, isStdout = false) => {
      const text = String(chunk);
      if (isStdout) stdout = `${stdout}${text}`.slice(-12000);
      output = `${output}${text}`.slice(-12000);
      const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      if (lines.length) onOutput?.(lines.at(-1).slice(0, 500));
    };
    child.stdout.on('data', (chunk) => append(chunk, true));
    child.stderr.on('data', append);
    const timer = setTimeout(() => {
      if (settled) return;
      child.kill('SIGTERM');
      finish(new Error(`${command} ${args.join(' ')} 执行超时\n${output}`));
    }, timeout);
    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    }
    child.on('error', (error) => finish(new Error(`${command} 无法启动：${error.message}`)));
    child.on('close', (code) => {
      if (code === 0) finish(null, { stdout, output });
      else finish(new Error(`${command} ${args.join(' ')} 执行失败（退出码 ${code}）\n${output.trim()}`));
    });
  });
}

function packageManifest(cwd) {
  const file = path.join(cwd, 'package.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// 有锁文件时按锁定版本安装；没有锁文件时按 package.json 的 packageManager 声明选择包管理器，未声明则用 npm。
function packageManager(cwd, manifest) {
  const locked = PACKAGE_MANAGERS.find((item) => fs.existsSync(path.join(cwd, item.lock)));
  if (locked) return { ...locked, locked: true };
  const declared = String(manifest?.packageManager || '').split('@')[0].trim();
  const manager = MANAGER_BY_COMMAND.get(declared) || MANAGER_BY_COMMAND.get('npm');
  return { ...manager, install: manager.fallbackInstall, locked: false };
}

async function setupWorktree(cwd, { onProgress, execute = runCommand, ...commandOptions } = {}) {
  const emit = (stage, status, progress, message, detail = '') => onProgress?.({ stage, status, progress, message, detail });
  async function run(stage, progress, message, command, args) {
    emit(stage, SETUP_STATUS.RUNNING, progress, message, `${command} ${args.join(' ')}`);
    try {
      const result = await execute(command, args, {
        cwd,
        ...commandOptions,
        onOutput: (detail) => emit(stage, SETUP_STATUS.RUNNING, progress, message, detail),
      });
      emit(stage, SETUP_STATUS.SUCCESS, progress, `${message}完成`);
      return result;
    } catch (error) {
      const reason = `${message}失败：${error.message}`;
      emit(stage, SETUP_STATUS.ERROR, progress, reason, error.message);
      throw new Error(reason);
    }
  }

  let manifest;
  let manager;
  try {
    manifest = packageManifest(cwd);
    if (manifest) manager = packageManager(cwd, manifest);
  } catch (error) {
    const reason = `依赖安装检查失败：${error.message}`;
    emit(SETUP_STAGE.INSTALL, SETUP_STATUS.ERROR, 15, reason, error.message);
    throw new Error(reason);
  }

  if (manifest) {
    const installMessage = manager.locked
      ? `安装依赖（${manager.command}）`
      : `安装依赖（${manager.command}，未找到锁文件，按 package.json 解析）`;
    await run(SETUP_STAGE.INSTALL, 15, installMessage, manager.command, manager.install);
    await run(SETUP_STAGE.VERIFY, 40, '验证依赖', manager.command, manager.verify);
    if (manifest.scripts?.build) await run(SETUP_STAGE.BUILD, 65, '验证构建', manager.command, ['run', 'build']);
    else emit(SETUP_STAGE.BUILD, SETUP_STATUS.SUCCESS, 65, '未配置 build 构建命令，无需构建');
  } else {
    emit(SETUP_STAGE.INSTALL, SETUP_STATUS.SUCCESS, 15, '无 package.json，无需安装依赖');
    emit(SETUP_STAGE.VERIFY, SETUP_STATUS.SUCCESS, 40, '无 Node 依赖，依赖检查完成');
    emit(SETUP_STAGE.BUILD, SETUP_STATUS.SUCCESS, 65, '无 package.json，无需构建');
  }

  emit(SETUP_STAGE.HOOKS, SETUP_STATUS.RUNNING, 90, '验证 Git 提交钩子');
  try {
    const result = await execute('git', ['rev-parse', '--git-path', 'hooks/pre-commit'], { cwd, ...commandOptions });
    const hook = path.resolve(cwd, result.stdout.trim());
    if (fs.existsSync(hook)) {
      await execute('git', ['hook', 'run', 'pre-commit'], {
        cwd,
        ...commandOptions,
        onOutput: (detail) => emit(SETUP_STAGE.HOOKS, SETUP_STATUS.RUNNING, 90, '验证 Git 提交钩子', detail),
      });
      emit(SETUP_STAGE.HOOKS, SETUP_STATUS.SUCCESS, 90, 'Git 提交钩子验证通过');
    } else emit(SETUP_STAGE.HOOKS, SETUP_STATUS.SUCCESS, 90, '未配置 pre-commit 钩子，钩子检查完成');
  } catch (error) {
    const reason = `Git 提交钩子验证失败：${error.message}`;
    emit(SETUP_STAGE.HOOKS, SETUP_STATUS.ERROR, 90, reason, error.message);
    throw new Error(reason);
  }
  emit(SETUP_STAGE.COMPLETE, SETUP_STATUS.SUCCESS, 100, '工作区初始化完成');
  return { ok: true };
}

module.exports = { PACKAGE_MANAGERS, SETUP_STAGE, SETUP_STATUS, runCommand, setupWorktree };
