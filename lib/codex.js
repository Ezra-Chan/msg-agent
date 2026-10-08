'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');
const { callCodexAppServer } = require('./codex-app-server');
const { buildCodexMcpArgs } = require('./codex-mcp-bridge');
const { buildCodexProvider } = require('./provider-runtime');
const { prepareCodexProviderConfig } = require('./codex-provider-config');
const { buildCodexRuntimeArgs } = require('./codex-runtime');
const { checkExecReady, runCodexExec } = require('./codex-exec');
const { ENGINE_DEFAULT_TIMEOUT_MS } = require('./engine-timeouts');

const FULL_ACCESS_SANDBOX = 'danger-full-access';
const CODEX_MCP_BRIDGE_VERSION = 2;

function buildCodexCliRuntimeArgs(mcpConfig) {
  return buildCodexRuntimeArgs(buildCodexMcpArgs(mcpConfig));
}

// codex CLI 封装：对标 lib/claude.js，把 `codex exec --json` 的事件流映射成与 claude
// stream-json 同构的事件，喂给 dispatcher 现有的 onEvent/describeEvent/makeStopProbe/todos。
// 这样上层(dispatcher/pipeline)无需为 codex 单写一套进度/续接/超时逻辑。
//
// codex 事件流(实测 v0.139)：
//   {"type":"thread.started","thread_id":"..."}                          ← 对应 claude session_id
//   {"type":"turn.started"}
//   {"type":"item.completed","item":{"type":"agent_message","text":"..."}}   ← agent 说话
//   {"type":"item.started"/"item.completed","item":{"type":"command_execution","command":"...","exit_code":0,"status":"..."}}  ← 执行命令
//   {"type":"turn.completed","usage":{"input_tokens":0,"cached_input_tokens":0,"output_tokens":0,"reasoning_output_tokens":0}}
//
// 权限：新线程固定跳过审批和沙箱；resume 继承创建线程时的最高权限。

// codex 可执行文件解析：GUI(Electron) 启动时 process.env.PATH 往往很精简，
// 且终端里的 `codex` 常只是 shell alias(如指向 ChatGPT.app 内置 codex)——alias 不在 PATH、
// spawn 也不走 shell，所以裸 `codex` 经常 ENOENT。这里按优先级探测绝对路径，最后才回退 PATH。
// 顺序：环境变量覆盖 → PATH/PATHEXT 命中顺序 → 常见安装位置(含 npm/pnpm 与 ChatGPT.app 内置)。
function usableExecutable(candidate, platform = process.platform) {
  if (!candidate) return null;
  try {
    fs.accessSync(candidate, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    return candidate;
  } catch (_) {
    return null;
  }
}

function vscodeCodexCandidates(home, platform = process.platform) {
  if (platform !== 'win32') return [];
  const extensionRoots = [
    path.join(home, '.vscode', 'extensions'),
    path.join(home, '.vscode-insiders', 'extensions'),
  ];
  const candidates = [];
  for (const root of extensionRoots) {
    let extensions = [];
    try {
      extensions = fs.readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^openai\.(chatgpt|codex)-/i.test(entry.name))
        .map((entry) => entry.name)
        .sort()
        .reverse();
    } catch (_) {
      continue;
    }
    for (const extension of extensions) {
      const extensionPath = path.join(root, extension);
      candidates.push(
        path.join(extensionPath, 'bin', 'windows-x86_64', 'codex.exe'),
        path.join(extensionPath, 'bin', 'win32-x64', 'codex.exe'),
        path.join(extensionPath, 'bin', 'x86_64-pc-windows-msvc', 'codex.exe'),
        path.join(extensionPath, 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'),
      );
    }
  }
  return candidates;
}

function codexExecutableNames(platform, env) {
  if (platform !== 'win32') return ['codex'];
  const extensions = String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((extension) => extension.trim().toLowerCase())
    .filter(Boolean)
    .map((extension) => extension.startsWith('.') ? extension : `.${extension}`);
  return [...new Set(extensions.map((extension) => `codex${extension}`))];
}

function codexPathCandidates(platform, env) {
  const delimiter = platform === 'win32' ? ';' : path.delimiter;
  const executableNames = codexExecutableNames(platform, env);
  return String(env.PATH || '')
    .split(delimiter)
    .filter(Boolean)
    .flatMap((directory) => executableNames.map((name) => path.join(directory, name)));
}

function knownCodexCandidates(options = {}) {
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const winArch = arch === 'arm64' ? 'arm64' : 'x64';
  const winTarget = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const appData = env.APPDATA || '';
  const localAppData = env.LOCALAPPDATA || '';
  const programFiles = env.ProgramFiles || '';
  const pnpmHome = env.PNPM_HOME || '';
  const windowsNames = codexExecutableNames(platform, env);
  return platform === 'win32'
    ? [
        ...windowsNames.map((name) => path.join(home, '.local', 'bin', name)),
        ...windowsNames.map((name) => path.join(home, '.volta', 'bin', name)),
        ...windowsNames.map((name) => appData && path.join(appData, 'npm', name)),
        ...windowsNames.map((name) => pnpmHome && path.join(pnpmHome, name)),
        ...windowsNames.map((name) => localAppData && path.join(localAppData, 'pnpm', name)),
        localAppData && path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'),
        appData && path.join(appData, 'npm', 'node_modules', '@openai', `codex-win32-${winArch}`, 'vendor', winTarget, 'bin', 'codex.exe'),
        appData && path.join(appData, 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai', `codex-win32-${winArch}`, 'vendor', winTarget, 'bin', 'codex.exe'),
        localAppData && path.join(localAppData, 'Programs', 'ChatGPT', 'resources', 'codex.exe'),
        programFiles && path.join(programFiles, 'ChatGPT', 'resources', 'codex.exe'),
        ...vscodeCodexCandidates(home, platform),
      ]
    : [
      path.join(home, '.local', 'bin', 'codex'),
      path.join(home, '.volta', 'bin', 'codex'),
      '/opt/homebrew/bin/codex',
      '/usr/local/bin/codex',
        path.join(home, '.cargo', 'bin', 'codex'),
        '/Applications/ChatGPT.app/Contents/Resources/codex',
        '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
      ];
}

function resolveCodexCandidates(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  return [...new Set([
    env.CODEX_BIN,
    ...codexPathCandidates(platform, env),
    ...knownCodexCandidates(options),
  ].map((candidate) => usableExecutable(candidate, platform)).filter(Boolean))];
}

function resolveCodex(options = {}) {
  const platform = options.platform || process.platform;
  return resolveCodexCandidates(options)[0] || (platform === 'win32' ? 'codex.exe' : 'codex');
}
const CODEX = resolveCodex();

function buildCodexEnv(baseEnv = process.env, codexBin = CODEX) {
  const env = { ...baseEnv };
  if (!path.isAbsolute(codexBin)) return env;
  const binDir = path.dirname(codexBin);
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
  const pathEntries = String(env[pathKey] || '').split(path.delimiter).filter(Boolean);
  if (!pathEntries.includes(binDir)) env[pathKey] = [binDir, ...pathEntries].join(path.delimiter);
  env.CODEX_BIN = codexBin;
  return env;
}

const CODEX_PROFILE = {
  id: 'codex',
  label: 'Codex',
  contextWindow: 272000,
  defaultTimeoutMs: ENGINE_DEFAULT_TIMEOUT_MS.CODEX,
  versionPattern: /codex/i,
  resolveBin: () => resolveCodex(),
  buildEnv: (env, bin) => buildCodexEnv(env, bin),
  runtimeArgs: (mcpConfig) => buildCodexCliRuntimeArgs(mcpConfig),
  addDirArgs: (dirs) => dirs.flatMap((dir) => ['--add-dir', dir]),
  buildProvider: (provider, apiKey) => buildCodexProvider(provider, apiKey),
  prepareProvider: (provider, apiKey) => prepareCodexProviderConfig(provider, apiKey),
};

// 调用 codex exec headless；事件流映射与参数组装复用 lib/codex-exec.js(joycode 同源)。
function callCodex(prompt, opts = {}) {
  return runCodexExec(CODEX_PROFILE, prompt, opts);
}

function callCodexSteerable(prompt, opts = {}) {
  const codexBin = resolveCodex();
  return callCodexAppServer(codexBin, prompt, { ...opts, env: buildCodexEnv(opts.env, codexBin) });
}

function compactCodex(resumeSessionId, opts = {}) {
  const codexBin = resolveCodex();
  return callCodexAppServer(codexBin, '', {
    ...opts,
    resumeSessionId,
    compact: true,
    env: buildCodexEnv(opts.env, codexBin),
  });
}

// 探测 codex 是否可用(登录态/安装)。dispatcher 可选调用给出友好报错。
function checkReady() {
  return checkExecReady(CODEX_PROFILE);
}

module.exports = { callCodex, callCodexSteerable, compactCodex, checkReady, CODEX, resolveCodex, resolveCodexCandidates, buildCodexEnv, buildCodexCliRuntimeArgs, FULL_ACCESS_SANDBOX, CODEX_MCP_BRIDGE_VERSION };
