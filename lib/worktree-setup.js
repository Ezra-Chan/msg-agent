'use strict';

const fs = require('fs');
const os = require('os');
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
const PNPM_LOCK = 'pnpm-lock.yaml';
const IMPORTABLE_LOCKS = Object.freeze(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock']);
// 统一用 pnpm 安装：共享 store 省空间；hoisted 链接结构兼容 umi/webpack/postinstall 等老项目；放开依赖构建脚本（pnpm 10 默认拦截）。
const PNPM_OPTIONS = Object.freeze(['--config.node-linker=hoisted', '--config.dangerously-allow-all-builds=true']);

function defaultStoreDir() {
  return process.env.MSG_AGENT_PNPM_STORE || path.join(os.homedir(), '.msg-agent', 'pnpm-store');
}

// pnpm 版本受项目 node 版本约束：pnpm 10 要求 node ≥18.12，pnpm 8 要求 ≥16.14，pnpm 7 要求 ≥14.19。
function pnpmMajorForNode(major) {
  if (major == null || major >= 18) return null;
  if (major >= 16) return 8;
  if (major >= 14) return 7;
  return 6;
}

function nodeMajor(cwd, manifest) {
  const read = (name) => { try { return fs.readFileSync(path.join(cwd, name), 'utf8'); } catch (_) { return ''; } };
  for (const source of [manifest?.volta?.node, read('.nvmrc'), read('.node-version'), manifest?.engines?.node]) {
    const matched = String(source || '').match(/(\d+)/);
    if (matched) return Number(matched[1]);
  }
  return null;
}

// 实际运行环境里的 node 主版本：项目没声明 node 版本、或声明与实际环境不一致时，也能选到能运行的 pnpm。
async function runtimeNodeMajor(cwd, execute, commandOptions) {
  try {
    const result = await execute('node', ['--version'], { cwd, ...commandOptions, timeout: 15000 });
    const matched = String(result?.stdout || result?.output || '').match(/(\d+)/);
    return matched ? Number(matched[1]) : null;
  } catch (_) { return null; }
}

function pnpmLauncher(cwd, manifest, runtimeMajor = null) {
  const declared = Number(String(manifest?.packageManager || '').match(/^pnpm@(\d+)/)?.[1]) || null;
  const projectMajor = nodeMajor(cwd, manifest);
  // 声明的 node 版本与实际运行环境取较低者：选出的 pnpm 必须能在当前 node 上运行
  const supported = pnpmMajorForNode(projectMajor && runtimeMajor ? Math.min(projectMajor, runtimeMajor) : projectMajor || runtimeMajor);
  const major = declared && supported ? Math.min(declared, supported) : declared || supported;
  return major
    // 用 --package 显式指定包，避免 npx 把 import 之类的子命令当成同名 npm 包执行
    ? { command: 'npx', prefix: ['--yes', `--package=pnpm@${major}`, 'pnpm'], label: `pnpm ${major}` }
    : { command: 'pnpm', prefix: [], label: 'pnpm' };
}

// pnpm 安装失败时的回退：按原有锁文件或 package.json 的 packageManager 选择原包管理器，忽略本次导入生成的 pnpm 锁文件。
function fallbackManager(cwd, manifest, generated = false) {
  const locked = PACKAGE_MANAGERS.find((item) => fs.existsSync(path.join(cwd, item.lock)) && !(generated && item.lock === PNPM_LOCK));
  const declared = String(manifest?.packageManager || '').split('@')[0].trim();
  const manager = locked || MANAGER_BY_COMMAND.get(declared) || MANAGER_BY_COMMAND.get('npm');
  return { command: manager.command, prefix: [], label: manager.command, install: locked ? manager.install : manager.fallbackInstall, verify: manager.verify };
}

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

async function setupWorktree(cwd, { onProgress, execute = runCommand, storeDir = defaultStoreDir(), ...commandOptions } = {}) {
  const emit = (stage, status, progress, message, detail = '') => onProgress?.({ stage, status, progress, message, detail });
  async function run(stage, progress, message, launcher, args) {
    const commandArgs = [...(launcher.prefix || []), ...args];
    emit(stage, SETUP_STATUS.RUNNING, progress, message, `${launcher.command} ${commandArgs.join(' ')}`);
    try {
      const result = await execute(launcher.command, commandArgs, { cwd, ...commandOptions });
      emit(stage, SETUP_STATUS.SUCCESS, progress, `${message}完成`);
      return result;
    } catch (error) {
      const reason = `${message}失败：${error.message}`;
      emit(stage, SETUP_STATUS.ERROR, progress, reason, error.message);
      throw new Error(reason);
    }
  }

  let manifest;
  try {
    manifest = packageManifest(cwd);
  } catch (error) {
    const reason = `依赖安装检查失败：${error.message}`;
    emit(SETUP_STAGE.INSTALL, SETUP_STATUS.ERROR, 15, reason, error.message);
    throw new Error(reason);
  }

  if (manifest) {
    const lock = path.join(cwd, PNPM_LOCK);
    const generated = !fs.existsSync(lock);
    let manager;
    try {
      const pnpm = pnpmLauncher(cwd, manifest, await runtimeNodeMajor(cwd, execute, commandOptions));
      if (generated && IMPORTABLE_LOCKS.some((name) => fs.existsSync(path.join(cwd, name)))) {
        await run(SETUP_STAGE.INSTALL, 10, `导入锁文件（${pnpm.label}）`, pnpm, ['import']);
      }
      await run(SETUP_STAGE.INSTALL, 15, `安装依赖（${pnpm.label}，共享 store）`, pnpm,
        ['install', ...(generated ? [] : ['--frozen-lockfile']), '--store-dir', storeDir, ...PNPM_OPTIONS]);
      manager = { ...pnpm, verify: ['ls', '--depth=0'] };
    } catch (error) {
      const fallback = fallbackManager(cwd, manifest, generated);
      emit(SETUP_STAGE.INSTALL, SETUP_STATUS.RUNNING, 20, `pnpm 安装失败，回退 ${fallback.label}`, error.message);
      await run(SETUP_STAGE.INSTALL, 25, `安装依赖（${fallback.label}）`, fallback, fallback.install);
      manager = fallback;
    } finally {
      // 本次生成的 pnpm-lock.yaml 不留在工作树，避免未跟踪文件阻塞归档
      if (generated) fs.rmSync(lock, { force: true });
    }
    await run(SETUP_STAGE.VERIFY, 40, '验证依赖', manager, manager.verify);
    if (manifest.scripts?.build) await run(SETUP_STAGE.BUILD, 65, '验证构建', manager, ['run', 'build']);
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
      await execute('git', ['hook', 'run', 'pre-commit'], { cwd, ...commandOptions });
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

module.exports = { PACKAGE_MANAGERS, PNPM_OPTIONS, SETUP_STAGE, SETUP_STATUS, defaultStoreDir, pnpmLauncher, runCommand, setupWorktree };
