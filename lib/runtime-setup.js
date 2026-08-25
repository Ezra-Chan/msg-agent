'use strict';

const { spawn } = require('child_process');
const { resolveClaude } = require('./claude');
const { resolveCodex } = require('./codex');
const { checkDeepSeekRuntime, installDeepSeekRuntime } = require('./deepseek-runtime');

const RUNTIMES = Object.freeze({
  claude: Object.freeze({ id: 'claude', label: 'Claude Code', resolve: resolveClaude }),
  codex: Object.freeze({ id: 'codex', label: 'Codex CLI', resolve: resolveCodex }),
  deepseek: Object.freeze({ id: 'deepseek', label: 'DeepSeek Harness', check: checkDeepSeekRuntime, install: installDeepSeekRuntime }),
});
const STARTUP_RUNTIME_IDS = Object.freeze([RUNTIMES.claude.id, RUNTIMES.codex.id]);

const CODEX_INSTALL_URL = 'https://chatgpt.com/codex/install';

function codexInstallCommand(platform = process.platform) {
  return platform === 'win32'
    ? { command: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `irm ${CODEX_INSTALL_URL}.ps1 | iex`], env: { CODEX_NON_INTERACTIVE: '1' } }
    : { command: '/bin/bash', args: ['-c', `curl -fsSL ${CODEX_INSTALL_URL}.sh | sh`], env: { CODEX_NON_INTERACTIVE: '1' } };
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

async function installRuntimes(runtimeIds, onProgress) {
  const requested = [...new Set(runtimeIds || [])].map((id) => RUNTIMES[id]).filter(Boolean);
  if (!requested.length) return checkRuntimes();
  const results = [];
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
    } else if (runtime.id === RUNTIMES.codex.id) {
      report('installing', 15, `下载并安装 ${runtime.label}…`);
      const install = codexInstallCommand();
      result = await run(install.command, install.args, 15 * 60 * 1000, { ...process.env, ...install.env });
    } else {
      result = { ok: false, error: `暂不支持自动安装 ${runtime.label}` };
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
  codexInstallCommand,
  installRuntimes,
  RUNTIMES,
  STARTUP_RUNTIME_IDS,
};
