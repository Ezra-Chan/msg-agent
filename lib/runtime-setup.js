'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { resolveClaude } = require('./claude');
const { resolveCodex } = require('./codex');
const { checkDeepSeekRuntime, installDeepSeekRuntime } = require('./deepseek-runtime');

const RUNTIMES = Object.freeze({
  claude: Object.freeze({ id: 'claude', label: 'Claude Code', resolve: resolveClaude }),
  codex: Object.freeze({ id: 'codex', label: 'Codex CLI', packageName: '@openai/codex', resolve: resolveCodex }),
  deepseek: Object.freeze({ id: 'deepseek', label: 'DeepSeek Harness', check: checkDeepSeekRuntime, install: installDeepSeekRuntime }),
});
const STARTUP_RUNTIME_IDS = Object.freeze([RUNTIMES.claude.id, RUNTIMES.codex.id]);

const NPM_PLATFORM_CONFIG_KEYS = new Set([
  'npm_config_arch',
  'npm_config_cpu',
  'npm_config_libc',
  'npm_config_os',
  'npm_config_platform',
  'npm_config_target',
  'npm_config_target_arch',
  'npm_config_target_platform',
]);

function npmInstallEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !NPM_PLATFORM_CONFIG_KEYS.has(key.toLowerCase())));
}

function npmInstallArgs(packageName, platform = process.platform, home = os.homedir()) {
  const args = ['install', '--global'];
  if (platform !== 'win32') args.push('--prefix', path.join(home, '.local'));
  return [...args, packageName];
}

function run(command, args, timeoutMs = 15000, env = process.env) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
    const child = spawn(command, args, {
      env,
      windowsHide: true,
      shell: useShell,
    });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout?.on('data', (chunk) => { stdout += chunk; });
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, error: error.message, stdout, stderr });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code, stdout, stderr });
    });
  });
}

async function checkRuntime(runtime) {
  if (runtime.check) return { id: runtime.id, label: runtime.label, ...await runtime.check() };
  const command = runtime.resolve();
  const result = await run(command, ['--version']);
  return {
    id: runtime.id,
    label: runtime.label,
    installed: result.ok,
    version: result.ok ? String(result.stdout || result.stderr).trim().split(/\r?\n/)[0] : '',
  };
}

async function checkRuntimes(runtimeIds = STARTUP_RUNTIME_IDS) {
  const requested = [...new Set(runtimeIds || [])].map((id) => RUNTIMES[id]).filter(Boolean);
  const runtimes = await Promise.all(requested.map(checkRuntime));
  return { ok: true, runtimes, missing: runtimes.filter((runtime) => runtime.supported !== false && !runtime.installed).map((runtime) => runtime.id) };
}

function npmCandidates() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    return [
      process.env.NPM_BIN,
      path.join(home, '.volta', 'bin', 'npm.cmd'),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'nodejs', 'npm.cmd'),
      process.env.APPDATA && path.join(process.env.APPDATA, 'npm', 'npm.cmd'),
      'npm.cmd',
      'npm',
    ];
  }
  return [
    process.env.NPM_BIN,
    path.join(home, '.volta', 'bin', 'npm'),
    '/opt/homebrew/bin/npm',
    '/usr/local/bin/npm',
    path.join(home, '.local', 'bin', 'npm'),
    'npm',
  ];
}

async function resolveNpm() {
  for (const candidate of npmCandidates()) {
    if (!candidate) continue;
    if (path.isAbsolute(candidate)) {
      try {
        fs.accessSync(candidate, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
      } catch (_) {
        continue;
      }
    }
    if ((await run(candidate, ['--version'])).ok) return candidate;
  }
  return null;
}

async function installRuntimes(runtimeIds, onProgress) {
  const requested = [...new Set(runtimeIds || [])].map((id) => RUNTIMES[id]).filter(Boolean);
  if (!requested.length) return checkRuntimes();
  const results = [];
  let npm;
  for (const [index, runtime] of requested.entries()) {
    let currentItemPercent = 0;
    const report = (status, itemPercent, step, details) => {
      currentItemPercent = Math.max(currentItemPercent, Math.max(0, Math.min(100, Math.round(itemPercent))));
      onProgress?.({
        id: runtime.id,
        label: runtime.label,
        status,
        step: step || `正在安装 ${runtime.label}…`,
        itemPercent: currentItemPercent,
        percent: Math.max(0, Math.min(100, Math.round(((index + currentItemPercent / 100) / requested.length) * 100))),
        current: index + 1,
        total: requested.length,
        ...details,
      });
    };
    report('installing', 0, `准备安装 ${runtime.label}…`);
    let result;
    if (runtime.install) {
      try {
        await runtime.install(({ step, percent, ...details }) => report('installing', percent, step, details));
        result = { ok: true };
      } catch (error) {
        result = { ok: false, error: error.message };
      }
    } else if (runtime.id === RUNTIMES.claude.id) {
      report('installing', 15, `下载并安装 ${runtime.label}…`);
      result = process.platform === 'win32'
        ? await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'], 15 * 60 * 1000)
        : await run('/bin/bash', ['-c', 'curl -fsSL https://claude.ai/install.sh | bash'], 15 * 60 * 1000);
    } else {
      report('installing', 10, '检查 npm 环境…');
      npm ||= await resolveNpm();
      report('installing', 20, `下载并安装 ${runtime.label}…`);
      result = npm
        ? await run(npm, npmInstallArgs(runtime.packageName), 15 * 60 * 1000, npmInstallEnv())
        : { ok: false, error: '未检测到 npm，请先安装 Node.js 后重试。' };
    }
    report('installing', 95, `验证 ${runtime.label}…`);
    const status = await checkRuntime(runtime);
    results.push({ ...status, error: status.installed ? '' : String(result.stderr || result.error || '安装失败').trim().slice(-1000) });
    report(status.installed ? 'installed' : 'failed', 100, status.installed ? `${runtime.label} 安装完成` : `${runtime.label} 安装失败`);
  }
  const failed = results.filter((runtime) => !runtime.installed);
  return failed.length
    ? { ok: false, error: failed.map((runtime) => `${runtime.label}：${runtime.error || '安装失败'}`).join('\n'), runtimes: results }
    : { ok: true, runtimes: results };
}

module.exports = {
  checkRuntimes,
  installRuntimes,
  npmInstallArgs,
  npmInstallEnv,
  RUNTIMES,
  STARTUP_RUNTIME_IDS,
};
