'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { run } = require('./runtime-command');
const { resolveClaude } = require('./claude');
const { resolveCodex, resolveCodexCandidates } = require('./codex');
const { resolveJoycode, resolveJoycodeCandidates } = require('./joycode');
const { resolveCodebuddy, resolveCodebuddyCandidates } = require('./codebuddy');
const { checkDeepSeekRuntime, installDeepSeekRuntime } = require('./deepseek-runtime');

const RUNTIMES = Object.freeze({
  claude: Object.freeze({ id: 'claude', label: 'Claude Code', resolve: resolveClaude }),
  codex: Object.freeze({ id: 'codex', label: 'Codex CLI', resolve: resolveCodex, resolveCandidates: resolveCodexCandidates, persistResolved: 'CODEX_BIN' }),
  deepseek: Object.freeze({ id: 'deepseek', label: 'DeepSeek Harness', check: checkDeepSeekRuntime, install: installDeepSeekRuntime }),
  joycode: Object.freeze({ id: 'joycode', label: 'JoyCode CLI', resolve: resolveJoycode, resolveCandidates: resolveJoycodeCandidates, persistResolved: 'MSG_AGENT_JOYCODE_BIN' }),
  codebuddy: Object.freeze({
    id: 'codebuddy',
    label: 'CodeBuddy CLI',
    resolve: resolveCodebuddy,
    resolveCandidates: resolveCodebuddyCandidates,
    persistResolved: 'CODEBUDDY_BIN',
    supportsUpdateCheck: false,
    supportsInstall: false,
  }),
});

const CODEX_INSTALL_URL = 'https://chatgpt.com/codex/install';
// joycode-cli 走独立 npm 源发布，没有 curl 安装脚本。
const JOYCODE_NPM_PACKAGE = '@joycode/joycode-cli';
const JOYCODE_NPM_REGISTRY = 'http://registry.m.jd.com';
const CLAUDE_RELEASE_URL = 'https://downloads.claude.ai/claude-code-releases/latest';
const CODEX_RELEASE_URL = 'https://releases.openai.com/codex/channels/latest';
const CODEX_RELEASE_FALLBACK_URL = 'https://api.github.com/repos/openai/codex/releases/latest';
const DEEPSEEK_RELEASE_URL = 'https://pypi.org/pypi/deepseek-harness-sdk/json';
const PROGRESS_STATUS = Object.freeze({
  CHECKING: 'checking',
  INSTALLING: 'installing',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
});

// Volta 的 shim 在 `$VOLTA_HOME/bin`，真实包在 `$VOLTA_HOME/tools/...`。
// 只要启动器由 Volta 托管，npm install -g 只会装进某个 Node 镜像的全局目录，
// 不会更新 shim 指向的包，因此必须改用 `volta install`。
function voltaHome(env = process.env, homeDir = os.homedir(), platform = process.platform) {
  const configured = typeof env.VOLTA_HOME === 'string' ? env.VOLTA_HOME.trim() : '';
  if (configured) return path.resolve(configured);
  if (platform === 'win32') {
    const localAppData = typeof env.LOCALAPPDATA === 'string' && env.LOCALAPPDATA.trim()
      ? env.LOCALAPPDATA.trim()
      : path.join(homeDir, 'AppData', 'Local');
    return path.resolve(localAppData, 'Volta');
  }
  return path.resolve(homeDir, '.volta');
}

function isVoltaManagedLauncher(launcher, options = {}) {
  if (!launcher || !path.isAbsolute(launcher)) return false;
  const platform = options.platform || process.platform;
  let resolved = launcher;
  try { resolved = fs.realpathSync(launcher); } catch (_) {}
  const normalize = (value) => (platform === 'win32' ? value.toLowerCase() : value);
  const home = normalize(voltaHome(options.env || process.env, options.homeDir || os.homedir(), platform));
  const relative = path.relative(home, normalize(resolved));
  if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) return false;
  const [top] = relative.split(path.sep);
  return top === 'bin' || top === 'tools';
}

function voltaShimPath(options = {}) {
  const platform = options.platform || process.platform;
  const home = voltaHome(options.env || process.env, options.homeDir || os.homedir(), platform);
  return path.join(home, 'bin', platform === 'win32' ? 'joycode-cli.cmd' : 'joycode-cli');
}

function joycodeInstallCommand(platform = process.platform, arch = process.arch, version, options = {}) {
  const spec = version ? `${JOYCODE_NPM_PACKAGE}@${version}` : JOYCODE_NPM_PACKAGE;
  const env = options.env || process.env;
  if (isVoltaManagedLauncher(options.launcher, { platform, env, homeDir: options.homeDir })) {
    return {
      command: path.join(voltaHome(env, options.homeDir || os.homedir(), platform), 'bin', platform === 'win32' ? 'volta.exe' : 'volta'),
      args: ['install', spec],
      env: {},
    };
  }
  const cpuArgs = platform === 'darwin' && arch === 'arm64' ? ['--cpu=arm64'] : [];
  const args = ['install', '-g', spec, ...cpuArgs, '--registry', JOYCODE_NPM_REGISTRY];
  return platform === 'win32'
    ? { command: 'npm.cmd', args, env: {} }
    : { command: 'npm', args, env: {} };
}

function codexInstallCommand(platform = process.platform, version) {
  const env = { CODEX_NON_INTERACTIVE: '1', ...(version ? { CODEX_RELEASE: version } : {}) };
  return platform === 'win32'
    ? { command: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `irm ${CODEX_INSTALL_URL}.ps1 | iex`], env }
    : { command: '/bin/bash', args: ['-c', `curl -fsSL ${CODEX_INSTALL_URL}.sh | sh`], env };
}

function versionParts(version) {
  const match = String(version || '').match(/^(\d+(?:\.\d+)+)(?:(?:-([\da-zA-Z.-]+))|((?:a|b|rc|dev)\d+))?(?:\+[\da-zA-Z.-]+)?$/);
  if (!match) throw new Error(`无法识别版本号：${version || '未知'}`);
  return { numbers: match[1].split('.').map(Number), prerelease: match[2] || match[3] || '' };
}

function compareVersions(current, latest) {
  const currentParts = versionParts(current);
  const latestParts = versionParts(latest);
  for (let index = 0; index < Math.max(currentParts.numbers.length, latestParts.numbers.length); index += 1) {
    const difference = (currentParts.numbers[index] || 0) - (latestParts.numbers[index] || 0);
    if (difference) return Math.sign(difference);
  }
  if (!currentParts.prerelease || !latestParts.prerelease) {
    return currentParts.prerelease === latestParts.prerelease ? 0 : currentParts.prerelease ? -1 : 1;
  }
  const currentLabels = currentParts.prerelease.match(/[a-zA-Z]+|\d+/g) || [];
  const latestLabels = latestParts.prerelease.match(/[a-zA-Z]+|\d+/g) || [];
  for (let index = 0; index < Math.max(currentLabels.length, latestLabels.length); index += 1) {
    const currentLabel = currentLabels[index];
    const latestLabel = latestLabels[index];
    if (currentLabel === latestLabel) continue;
    if (currentLabel == null || latestLabel == null) return currentLabel == null ? -1 : 1;
    const currentNumeric = /^\d+$/.test(currentLabel);
    const latestNumeric = /^\d+$/.test(latestLabel);
    if (currentNumeric && latestNumeric) return Math.sign(Number(currentLabel) - Number(latestLabel));
    if (currentNumeric !== latestNumeric) return currentNumeric ? -1 : 1;
    return currentLabel < latestLabel ? -1 : 1;
  }
  return 0;
}

async function latestRuntimeVersion(runtime, options = {}) {
  const request = async (url, text = false) => {
    const response = await (options.fetch || fetch)(url, {
      signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error(`版本查询失败（HTTP ${response.status}）`);
    return text ? response.text() : response.json();
  };
  let version;
  if (runtime.id === 'claude') version = String(await request(CLAUDE_RELEASE_URL, true)).trim();
  else if (runtime.id === 'codex') {
    let release;
    try { release = await request(CODEX_RELEASE_URL); } catch (error) {
      if (options.signal?.aborted) throw error;
      release = await request(CODEX_RELEASE_FALLBACK_URL);
    }
    version = String(release.tag_name || '').replace(/^rust-v/, '').replace(/^v/, '');
  } else if (runtime.id === 'joycode') {
    version = (await request(`${JOYCODE_NPM_REGISTRY}/${encodeURIComponent(JOYCODE_NPM_PACKAGE)}/latest`)).version;
  } else if (runtime.id === 'deepseek') version = (await request(DEEPSEEK_RELEASE_URL)).info?.version;
  else if (runtime.id === 'codebuddy') throw new Error('CodeBuddy CLI 暂不提供版本查询接口，请在终端使用 codebuddy install <版本> 安装指定版本');
  else throw new Error(`暂不支持检测 ${runtime.label} 的最新版本`);
  versionParts(version);
  return version;
}

// CLI 的 --version 输出带名称或后缀（如 "joycode-cli 1.0.10"、"2.1.295 (Claude Code)"），只展示版本号。
function parseVersion(output) {
  const line = String(output || '').trim().split(/\r?\n/).find((item) => item.trim()) || '';
  return (line.match(/\d+(?:\.\d+)+(?:-[\da-zA-Z.-]+|(?:a|b|rc|dev)\d+)?(?:\+[\da-zA-Z.-]+)?/) || [line.trim()])[0];
}

async function checkRuntime(runtime, runCommand = run, options = {}) {
  options.signal?.throwIfAborted();
  if (runtime.check) return { id: runtime.id, label: runtime.label, ...await runtime.check(options) };
  const capabilities = {
    ...(runtime.supportsUpdateCheck === false ? { supportsUpdateCheck: false } : {}),
    ...(runtime.supportsInstall === false ? { supportsInstall: false } : {}),
  };
  const commands = runtime.resolveCandidates?.(options) || [runtime.resolve()];
  for (const command of commands) {
    const result = await runCommand(command, ['--version'], 15000, options.env || process.env, options.signal);
    options.signal?.throwIfAborted();
    if (!result.ok) continue;
    if (runtime.persistResolved) {
      process.env[runtime.persistResolved === true ? 'CODEX_BIN' : runtime.persistResolved] = command;
    }
    return {
      id: runtime.id,
      label: runtime.label,
      ...capabilities,
      installed: true,
      version: parseVersion(result.stdout || result.stderr),
    };
  }
  return { id: runtime.id, label: runtime.label, ...capabilities, installed: false, version: '' };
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
      : checkRuntime(runtime, options.run || run, options);
  }));
  return { ok: true, runtimes, missing: runtimes.filter((runtime) => runtime.supported !== false && !runtime.installed).map((runtime) => runtime.id) };
}

async function checkRuntimeUpdates(runtimeIds = [], options = {}) {
  const runtimeMap = options.runtimes || RUNTIMES;
  const requested = [...new Set(runtimeIds || [])].map((id) => runtimeMap[id]).filter(Boolean);
  const runtimes = await Promise.all(requested.map(async (runtime) => {
    const disabledReason = options.disabledRuntimes?.[runtime.id];
    if (disabledReason) return disabledRuntimeStatus(runtime, disabledReason);
    const status = await checkRuntime(runtime, options.run || run, options);
    if (!status.installed || status.supported === false) {
      return { ...status, latestVersion: '', hasUpdate: false, upToDate: false };
    }
    if (status.supportsUpdateCheck === false) {
      return { ...status, latestVersion: '', hasUpdate: false, upToDate: false, updateUnsupported: true };
    }
    try {
      const latestVersion = await (options.latestVersion || latestRuntimeVersion)(runtime, options);
      versionParts(latestVersion);
      const hasUpdate = compareVersions(status.version, latestVersion) < 0;
      return { ...status, latestVersion, hasUpdate, upToDate: !hasUpdate };
    } catch (error) {
      if (options.signal?.aborted) throw error;
      return {
        ...status,
        latestVersion: '',
        hasUpdate: false,
        upToDate: false,
        updateCheckError: String(error?.message || error || '未知错误'),
      };
    }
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
      report(PROGRESS_STATUS.FAILED, 100, disabledReason);
      continue;
    }

    let existing;
    try {
      options.signal?.throwIfAborted();
      report(PROGRESS_STATUS.CHECKING, 0, `检测 ${runtime.label}…`);
      existing = await checkRuntime(runtime, runCommand, options);
      if (existing.supported === false) throw new Error(existing.error || `${runtime.label} 当前平台不支持`);
      if (existing.installed && !force) {
        results.push(existing);
        report(PROGRESS_STATUS.COMPLETED, 100, `${runtime.label} 已安装`);
        continue;
      }
      if (runtime.supportsInstall === false) {
        const error = force
          ? `${runtime.label} 暂不支持应用内更新，请在终端使用 codebuddy install <版本> 安装指定版本`
          : `${runtime.label} 暂不支持应用内安装，请先在终端安装 codebuddy 后再使用`;
        results.push({ ...existing, error });
        report(PROGRESS_STATUS.FAILED, 100, `${runtime.label} ${actionLabel}失败：${error}`);
        continue;
      }
      let latestVersion;
      if (force) {
        report(PROGRESS_STATUS.CHECKING, 5, `检测 ${runtime.label} 的最新版本…`);
        latestVersion = await (options.latestVersion || latestRuntimeVersion)(runtime, options);
        options.signal?.throwIfAborted();
        versionParts(latestVersion);
        if (existing.installed && compareVersions(existing.version, latestVersion) >= 0) {
          results.push({ ...existing, latestVersion, upToDate: true });
          report(PROGRESS_STATUS.COMPLETED, 100, `${runtime.label} 当前版本 ${existing.version}，暂无更新`);
          continue;
        }
      }

      let installResult;
      let verifyOptions = options;
      if (runtime.install) {
        try {
          await runtime.install(({ step, percent, ...details }) => report(PROGRESS_STATUS.INSTALLING, percent, step, details), {
            signal: options.signal,
            version: latestVersion,
          });
          installResult = { ok: true };
        } catch (error) {
          installResult = { ok: false, error: error.message };
        }
      } else if (runtime.id === 'claude') {
        report(PROGRESS_STATUS.INSTALLING, 15, `下载并${actionLabel} ${runtime.label}${latestVersion ? ` ${latestVersion}` : ''}…`);
        installResult = platform === 'win32'
          ? await runCommand('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `& ([scriptblock]::Create((irm https://claude.ai/install.ps1)))${latestVersion ? ` -Target '${latestVersion}'` : ''}`], 15 * 60 * 1000, env, options.signal)
          : await runCommand('/bin/bash', ['-c', `curl -fsSL https://claude.ai/install.sh | bash${latestVersion ? ` -s -- '${latestVersion}'` : ''}`], 15 * 60 * 1000, env, options.signal);
      } else if (runtime.id === 'codex') {
        report(PROGRESS_STATUS.INSTALLING, 15, `下载并${actionLabel} ${runtime.label}…`);
        const install = codexInstallCommand(platform, latestVersion);
        installResult = await runCommand(install.command, install.args, 15 * 60 * 1000, { ...env, ...install.env }, options.signal);
      } else if (runtime.id === 'joycode') {
        const launcher = runtime.resolveCandidates?.(options)?.[0];
        const viaVolta = isVoltaManagedLauncher(launcher, { platform, env, homeDir: options.homeDir });
        report(PROGRESS_STATUS.INSTALLING, 15, `${viaVolta ? '通过 Volta ' : ''}从 JoyCode npm 源${actionLabel} ${runtime.label}…`);
        const install = joycodeInstallCommand(platform, arch, latestVersion, { launcher, env, homeDir: options.homeDir });
        installResult = await runCommand(install.command, install.args, 15 * 60 * 1000, { ...env, ...install.env }, options.signal);
        if (viaVolta) {
          // 升级后 Volta 会换到新的 image 目录，旧的原生二进制路径会失效；
          // 用稳定的 shim 校验，避免读到旧版本。
          verifyOptions = { ...options, env: { ...env, MSG_AGENT_JOYCODE_BIN: voltaShimPath({ platform, env, homeDir: options.homeDir }) } };
        }
      } else {
        installResult = { ok: false, error: `暂不支持自动${actionLabel} ${runtime.label}` };
      }

      options.signal?.throwIfAborted();
      if (installResult.cancelled) {
        report(PROGRESS_STATUS.CANCELLED, currentItemPercent, `已取消${actionLabel} ${runtime.label}`);
        return { ok: false, cancelled: true, runtimes: results };
      }
      report(PROGRESS_STATUS.INSTALLING, 95, `验证 ${runtime.label}…`);
      const status = await checkRuntime(runtime, runCommand, verifyOptions);
      const succeeded = status.installed && (!force || compareVersions(status.version, latestVersion) >= 0);
      const error = succeeded
        ? null
        : String(installResult.stderr || installResult.error || `${actionLabel}后未检测到目标版本${latestVersion ? ` ${latestVersion}` : ''}`).trim().slice(-1000);
      results.push({ ...status, latestVersion, error });
      report(
        succeeded ? PROGRESS_STATUS.COMPLETED : PROGRESS_STATUS.FAILED,
        100,
        succeeded ? `${runtime.label} 已${actionLabel}` : `${runtime.label} ${actionLabel}失败`,
      );
    } catch (error) {
      if (options.signal?.aborted) {
        report(PROGRESS_STATUS.CANCELLED, currentItemPercent, `已取消${actionLabel} ${runtime.label}`);
        return { ok: false, cancelled: true, runtimes: results };
      }
      results.push({ ...existing, id: runtime.id, label: runtime.label, error: error.message });
      report(PROGRESS_STATUS.FAILED, 100, `${runtime.label} ${actionLabel}失败：${error.message}`);
    }
  }

  const failed = results.filter((runtime) => !runtime.installed || runtime.error);
  return failed.length
    ? { ok: false, error: failed.map((runtime) => `${runtime.label}：${runtime.error || `${actionLabel}失败`}`).join('\n'), runtimes: results }
    : { ok: true, runtimes: results };
}

function updateRuntimes(runtimeIds, onProgress, options = {}) {
  return installRuntimes(runtimeIds, onProgress, { ...options, force: true });
}

module.exports = {
  checkRuntime,
  checkRuntimeUpdates,
  checkRuntimes,
  codexInstallCommand,
  joycodeInstallCommand,
  installRuntimes,
  compareVersions,
  latestRuntimeVersion,
  parseVersion,
  updateRuntimes,
  RUNTIMES,
};
