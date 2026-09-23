'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');
const { callCodexAppServer } = require('./codex-app-server');
const { buildCodexMcpArgs } = require('./codex-mcp-bridge');
const { buildCodexProvider } = require('./provider-runtime');
const { prepareJoycodeProviderConfig, joycodeHome } = require('./joycode-provider-config');
const { buildCodexRuntimeArgs } = require('./codex-runtime');
const { checkExecReady, runCodexExec } = require('./codex-exec');
const { ENGINE_DEFAULT_TIMEOUT_MS } = require('./engine-timeouts');

// joycode-cli 封装：joycode-cli 是 codex 的 fork，`exec --json` 事件流与 codex 完全同构
// (thread.started / turn.started / item.* / turn.completed)，因此事件映射、参数组装、
// 空闲看门狗等逻辑全部复用 lib/codex-exec.js，这里只声明二者的差异：
//   - 可执行文件叫 joycode-cli(别名 jc)，常见装在 volta / npm global / PATH
//   - 配置目录是 ~/.joycode(不是 ~/.codex)
//   - exec 没有 --add-dir，额外可写目录要写进 sandbox_workspace_write.writable_roots
//   - stderr/stdout 可能夹带 OSC 终端转义，已在 codex-exec 的行解析里剥掉

const JOYCODE_CONTEXT_WINDOW = 272000;

function usableExecutable(candidate, platform = process.platform) {
  if (!candidate) return null;
  try {
    fs.accessSync(candidate, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    return candidate;
  } catch (_) {
    return null;
  }
}

// joycode-cli 通过 npm 安装，windows 上是 .cmd/.ps1 包装器，需按 PATHEXT 枚举
function joycodeExecutableNames(platform, env) {
  const bases = ['joycode-cli', 'jc'];
  if (platform !== 'win32') return bases;
  const extensions = String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((extension) => extension.trim().toLowerCase())
    .filter(Boolean)
    .map((extension) => extension.startsWith('.') ? extension : `.${extension}`);
  return [...new Set(bases.flatMap((base) => extensions.map((extension) => `${base}${extension}`)))];
}

function joycodePathCandidates(platform, env) {
  const delimiter = platform === 'win32' ? ';' : path.delimiter;
  const executableNames = joycodeExecutableNames(platform, env);
  return String(env.PATH || '')
    .split(delimiter)
    .filter(Boolean)
    .flatMap((directory) => executableNames.map((name) => path.join(directory, name)));
}

function knownJoycodeCandidates(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const names = joycodeExecutableNames(platform, env);
  if (platform === 'win32') {
    const appData = env.APPDATA || '';
    const localAppData = env.LOCALAPPDATA || '';
    const pnpmHome = env.PNPM_HOME || '';
    return [
      ...names.map((name) => path.join(home, '.volta', 'bin', name)),
      ...names.map((name) => path.join(home, '.local', 'bin', name)),
      ...names.map((name) => appData && path.join(appData, 'npm', name)),
      ...names.map((name) => pnpmHome && path.join(pnpmHome, name)),
      ...names.map((name) => localAppData && path.join(localAppData, 'pnpm', name)),
    ];
  }
  return [
    ...names.map((name) => path.join(home, '.volta', 'bin', name)),
    ...names.map((name) => path.join(home, '.local', 'bin', name)),
    ...names.map((name) => path.join(home, '.nvm', 'versions', 'node', 'current', 'bin', name)),
    ...names.map((name) => `/opt/homebrew/bin/${name}`),
    ...names.map((name) => `/usr/local/bin/${name}`),
  ];
}

function resolveArm64JoycodeBinary(launcher, platform, env) {
  if (platform !== 'darwin' || env.MSG_AGENT_JOYCODE_ARCH !== 'arm64' || !path.isAbsolute(launcher)) return null;
  try {
    const resolvedLauncher = fs.realpathSync(launcher);
    if (resolvedLauncher.includes(`${path.sep}joycode-cli-darwin-arm64${path.sep}`)) return resolvedLauncher;
    let current = path.dirname(resolvedLauncher);
    while (current !== path.dirname(current)) {
      if (path.basename(current) === 'joycode-cli' && path.basename(path.dirname(current)) === '@joycode') {
        const packageRoots = [
          path.join(current, 'node_modules', '@joycode', 'joycode-cli-darwin-arm64'),
          path.join(path.dirname(current), 'joycode-cli-darwin-arm64'),
        ];
        for (const packageRoot of packageRoots) {
          const binary = usableExecutable(path.join(
            packageRoot,
            'vendor',
            'aarch64-apple-darwin',
            'joycode-cli',
            'joycode-cli',
          ), platform);
          if (binary) return binary;
        }
        return null;
      }
      current = path.dirname(current);
    }
  } catch (_) {}
  return null;
}

function isJoycodeNpmLauncher(launcher) {
  try {
    let current = path.dirname(fs.realpathSync(launcher));
    while (current !== path.dirname(current)) {
      if (path.basename(current) === 'joycode-cli' && path.basename(path.dirname(current)) === '@joycode') return true;
      current = path.dirname(current);
    }
  } catch (_) {}
  return false;
}

function resolveJoycodeCandidates(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const launchers = [
    env.MSG_AGENT_JOYCODE_BIN,
    ...joycodePathCandidates(platform, env),
    ...knownJoycodeCandidates(options),
  ].map((candidate) => usableExecutable(candidate, platform)).filter(Boolean);
  if (platform === 'darwin' && env.MSG_AGENT_JOYCODE_ARCH === 'arm64') {
    const explicitLauncher = usableExecutable(env.MSG_AGENT_JOYCODE_BIN, platform);
    const explicitCandidates = [];
    const nativeBinaries = [];
    const trustedLaunchers = [];
    for (const launcher of launchers) {
      const nativeBinary = launcher.includes(`${path.sep}joycode-cli-darwin-arm64${path.sep}`)
        ? launcher
        : resolveArm64JoycodeBinary(launcher, platform, env);
      if (launcher === explicitLauncher) explicitCandidates.push(nativeBinary || launcher);
      else if (nativeBinary) nativeBinaries.push(nativeBinary);
      else if (!isJoycodeNpmLauncher(launcher)) trustedLaunchers.push(launcher);
    }
    return [...new Set([...explicitCandidates, ...nativeBinaries, ...trustedLaunchers])];
  }
  return [...new Set(launchers)];
}

function resolveJoycode(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const fallback = platform === 'win32'
    ? 'joycode-cli.cmd'
    : (platform === 'darwin' && env.MSG_AGENT_JOYCODE_ARCH === 'arm64' ? 'joycode-cli-darwin-arm64' : 'joycode-cli');
  return resolveJoycodeCandidates(options)[0] || fallback;
}
const JOYCODE = resolveJoycode();

function buildJoycodeEnv(baseEnv = process.env, joycodeBin = JOYCODE) {
  const env = { ...baseEnv };
  if (!path.isAbsolute(joycodeBin)) return env;
  const binDir = path.dirname(joycodeBin);
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
  const pathEntries = String(env[pathKey] || '').split(path.delimiter).filter(Boolean);
  if (!pathEntries.includes(binDir)) env[pathKey] = [binDir, ...pathEntries].join(path.delimiter);
  return env;
}

// joycode-cli exec 没有 --add-dir，只能通过 TOML 覆盖声明额外可写目录
function joycodeAddDirArgs(dirs = []) {
  const roots = dirs.filter(Boolean);
  if (!roots.length) return [];
  return ['-c', `sandbox_workspace_write.writable_roots=${JSON.stringify(roots)}`];
}

function buildJoycodeRuntimeArgs(mcpConfig) {
  return buildCodexRuntimeArgs(buildCodexMcpArgs(mcpConfig));
}

const JOYCODE_PROFILE = {
  id: 'joycode',
  label: 'JoyCode',
  contextWindow: JOYCODE_CONTEXT_WINDOW,
  defaultTimeoutMs: ENGINE_DEFAULT_TIMEOUT_MS.JOYCODE,
  versionPattern: /joycode/i,
  resolveBin: () => resolveJoycode(),
  buildEnv: (env, bin) => buildJoycodeEnv(env, bin),
  runtimeArgs: (mcpConfig) => buildJoycodeRuntimeArgs(mcpConfig),
  addDirArgs: joycodeAddDirArgs,
  buildProvider: (provider, apiKey) => buildCodexProvider(provider, apiKey),
  prepareProvider: (provider, apiKey) => prepareJoycodeProviderConfig(provider, apiKey),
};

function callJoycode(prompt, opts = {}) {
  return runCodexExec(JOYCODE_PROFILE, prompt, opts);
}

// 可转向/MCP 路径：joycode-cli 同样提供 app-server 子命令，JSON-RPC 协议与 codex 一致
function callJoycodeSteerable(prompt, opts = {}) {
  const joycodeBin = resolveJoycode();
  return callCodexAppServer(joycodeBin, prompt, {
    ...opts,
    engine: 'joycode',
    engineLabel: 'JoyCode',
    prepareProvider: prepareJoycodeProviderConfig,
    env: buildJoycodeEnv(opts.env, joycodeBin),
  });
}

function compactJoycode(resumeSessionId, opts = {}) {
  const joycodeBin = resolveJoycode();
  return callCodexAppServer(joycodeBin, '', {
    ...opts,
    engine: 'joycode',
    engineLabel: 'JoyCode',
    prepareProvider: prepareJoycodeProviderConfig,
    resumeSessionId,
    compact: true,
    env: buildJoycodeEnv(opts.env, joycodeBin),
  });
}

function checkReady() {
  return checkExecReady(JOYCODE_PROFILE);
}

module.exports = {
  JOYCODE,
  callJoycode,
  callJoycodeSteerable,
  checkReady,
  compactJoycode,
  buildJoycodeEnv,
  buildJoycodeRuntimeArgs,
  joycodeAddDirArgs,
  joycodeHome,
  resolveJoycode,
  resolveJoycodeCandidates,
};
