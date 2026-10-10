'use strict';

const { spawn } = require('child_process');
const { resolveClaude } = require('./claude');
const { resolveCodex, resolveCodexCandidates } = require('./codex');
const { resolveJoycode, resolveJoycodeCandidates } = require('./joycode');
const { checkDeepSeekRuntime, installDeepSeekRuntime } = require('./deepseek-runtime');

const RUNTIMES = Object.freeze({
  claude: Object.freeze({ id: 'claude', label: 'Claude Code', resolve: resolveClaude }),
  codex: Object.freeze({ id: 'codex', label: 'Codex CLI', resolve: resolveCodex, resolveCandidates: resolveCodexCandidates, persistResolved: 'CODEX_BIN' }),
  deepseek: Object.freeze({ id: 'deepseek', label: 'DeepSeek Harness', check: checkDeepSeekRuntime, install: installDeepSeekRuntime }),
  joycode: Object.freeze({ id: 'joycode', label: 'JoyCode CLI', resolve: resolveJoycode, resolveCandidates: resolveJoycodeCandidates, persistResolved: 'MSG_AGENT_JOYCODE_BIN' }),
});

const CODEX_INSTALL_URL = 'https://chatgpt.com/codex/install';
// joycode-cli 走京东内网 npm 源发布，没有 curl 安装脚本。
const JOYCODE_NPM_PACKAGE = '@joycode/joycode-cli';
const JOYCODE_NPM_REGISTRY = 'http://registry.m.jd.com';

function joycodeInstallCommand(platform = process.platform, arch = process.arch) {
  const cpuArgs = platform === 'darwin' && arch === 'arm64' ? ['--cpu=arm64'] : [];
  const args = ['install', '-g', JOYCODE_NPM_PACKAGE, ...cpuArgs, '--registry', JOYCODE_NPM_REGISTRY];
  return platform === 'win32'
    ? { command: 'npm.cmd', args, env: {} }
    : { command: 'npm', args, env: {} };
}

function codexInstallCommand(platform = process.platform) {
  return platform === 'win32'
    ? { command: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `irm ${CODEX_INSTALL_URL}.ps1 | iex`], env: { CODEX_NON_INTERACTIVE: '1' } }
    : { command: '/bin/bash', args: ['-c', `curl -fsSL ${CODEX_INSTALL_URL}.sh | sh`], env: { CODEX_NON_INTERACTIVE: '1' } };
}

function run(command, args, timeoutMs = 15000, env = process.env) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = spawn(command, args, { env, windowsHide: true, shell: useShell });
    const timer = setTimeout(() => {
      child.kill();
      finish({ ok: false, stdout, stderr, error: '运行超时' });
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => { stdout += chunk; });
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => finish({ ok: false, stdout, stderr, error: error.message }));
    child.on('close', (code) => finish({ ok: code === 0, stdout, stderr, error: code === 0 ? null : `退出码 ${code}` }));
  });
}

// CLI 的 --version 输出带名称或后缀（如 "joycode-cli 1.0.10"、"2.1.295 (Claude Code)"），只展示版本号。
function parseVersion(output) {
  const line = String(output || '').trim().split(/\r?\n/).find((item) => item.trim()) || '';
  return (line.match(/\d+(?:\.\d+)+/) || [line.trim()])[0];
}

async function checkRuntime(runtime, runCommand = run) {
  if (runtime.check) return { id: runtime.id, label: runtime.label, ...await runtime.check() };
  const commands = runtime.resolveCandidates?.() || [runtime.resolve()];
  for (const command of commands) {
    const result = await runCommand(command, ['--version']);
    if (!result.ok) continue;
    if (runtime.persistResolved) {
      process.env[runtime.persistResolved === true ? 'CODEX_BIN' : runtime.persistResolved] = command;
    }
    return {
      id: runtime.id,
      label: runtime.label,
      installed: true,
      version: parseVersion(result.stdout || result.stderr),
    };
  }
  return { id: runtime.id, label: runtime.label, installed: false, version: '' };
}

function disabledRuntimeStatus(runtime, error) {
  return {
    id: runtime.id,
    label: runtime.label,
    installed: false,
    supported: false,
    error,
    version: '',
  };
}

async function checkRuntimes(runtimeIds = [], options = {}) {
  const runtimeMap = options.runtimes || RUNTIMES;
  const requested = [...new Set(runtimeIds || [])].map((id) => runtimeMap[id]).filter(Boolean);
  const runtimes = await Promise.all(requested.map((runtime) => {
    const disabledReason = options.disabledRuntimes?.[runtime.id];
    return disabledReason
      ? disabledRuntimeStatus(runtime, disabledReason)
      : checkRuntime(runtime, options.run || run);
  }));
  return { ok: true, runtimes, missing: runtimes.filter((runtime) => runtime.supported !== false && !runtime.installed).map((runtime) => runtime.id) };
}

async function installRuntimes(runtimeIds, onProgress, options = {}) {
  const force = options.force === true;
  const actionLabel = force ? '更新' : '安装';
  const runtimeMap = options.runtimes || RUNTIMES;
  const runCommand = options.run || run;
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const env = options.env || process.env;
  const requested = [...new Set(runtimeIds || [])].map((id) => runtimeMap[id]).filter(Boolean);
  if (!requested.length) return checkRuntimes([], options);
  const results = [];

  for (const [index, runtime] of requested.entries()) {
    let currentItemPercent = 0;
    const report = (status, itemPercent, step, details = {}) => {
      currentItemPercent = Math.max(currentItemPercent, Math.max(0, Math.min(100, Math.round(itemPercent))));
      onProgress?.({
        id: runtime.id,
        label: runtime.label,
        status,
        step: step || `正在${actionLabel} ${runtime.label}…`,
        itemPercent: currentItemPercent,
        percent: Math.max(0, Math.min(100, Math.round(((index + currentItemPercent / 100) / requested.length) * 100))),
        current: index + 1,
        total: requested.length,
        ...details,
      });
    };

    const disabledReason = options.disabledRuntimes?.[runtime.id];
    if (disabledReason) {
      const status = disabledRuntimeStatus(runtime, disabledReason);
      results.push(status);
      report('failed', 100, disabledReason);
      continue;
    }

    report('installing', 0, `检测 ${runtime.label}…`);
    const existing = await checkRuntime(runtime, runCommand);
    // 更新时即使已安装也要重新执行安装命令，拉取最新版本。
    if (existing.installed && !force) {
      results.push(existing);
      report('completed', 100, `${runtime.label} 已安装`);
      continue;
    }

    let installResult;
    if (runtime.install) {
      try {
        await runtime.install(({ step, percent, ...details }) => report('installing', percent, step, details));
        installResult = { ok: true };
      } catch (error) {
        installResult = { ok: false, error: error.message };
      }
    } else if (runtime.id === 'claude') {
      report('installing', 15, `下载并${actionLabel} ${runtime.label}…`);
      installResult = platform === 'win32'
        ? await runCommand('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'], 15 * 60 * 1000, env)
        : await runCommand('/bin/bash', ['-c', 'curl -fsSL https://claude.ai/install.sh | bash'], 15 * 60 * 1000, env);
    } else if (runtime.id === 'codex') {
      report('installing', 15, `下载并${actionLabel} ${runtime.label}…`);
      const install = codexInstallCommand(platform);
      installResult = await runCommand(install.command, install.args, 15 * 60 * 1000, { ...env, ...install.env });
    } else if (runtime.id === 'joycode') {
      report('installing', 15, `从京东 npm 源${actionLabel} ${runtime.label}…`);
      const install = joycodeInstallCommand(platform, arch);
      installResult = await runCommand(install.command, install.args, 15 * 60 * 1000, { ...env, ...install.env });
    } else {
      installResult = { ok: false, error: `暂不支持自动${actionLabel} ${runtime.label}` };
    }

    report('installing', 95, `验证 ${runtime.label}…`);
    const status = await checkRuntime(runtime, runCommand);
    const error = status.installed
      ? null
      : String(installResult.stderr || installResult.error || `${actionLabel}失败`).trim().slice(-1000);
    results.push({ ...status, error });
    report(
      status.installed ? 'completed' : 'failed',
      100,
      status.installed ? `${runtime.label} 已${actionLabel}` : `${runtime.label} ${actionLabel}失败`,
    );
  }

  const failed = results.filter((runtime) => !runtime.installed);
  return failed.length
    ? { ok: false, error: failed.map((runtime) => `${runtime.label}：${runtime.error || `${actionLabel}失败`}`).join('\n'), runtimes: results }
    : { ok: true, runtimes: results };
}

function updateRuntimes(runtimeIds, onProgress, options = {}) {
  return installRuntimes(runtimeIds, onProgress, { ...options, force: true });
}

module.exports = {
  checkRuntime,
  checkRuntimes,
  codexInstallCommand,
  joycodeInstallCommand,
  installRuntimes,
  parseVersion,
  updateRuntimes,
  RUNTIMES,
};
