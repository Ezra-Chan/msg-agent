'use strict';
const { spawn } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { callCodexAppServer, codexPlanToTodos } = require('./codex-app-server');
const { buildCodexMcpArgs } = require('./codex-mcp-bridge');
const { buildCodexProvider } = require('./provider-runtime');
const { prepareCodexProviderConfig } = require('./codex-provider-config');
const { normalizeCodexUsage } = require('./token-usage');
const { buildFileChangeStatus } = require('./file-change');
const { PERMISSION_MODE, DEFAULT_PERMISSION_MODE, codexPermissionOptions } = require('./permissions');
const { codexMultiAgentArgs, codexReasoningEffort } = require('./multi-agent-mode');
const { buildCodexRuntimeArgs, codexSpawnOptions } = require('./codex-runtime');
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

// codex usage(input/cached_input/output) → claude 风格 usage(input_tokens/cache_read_input_tokens/output_tokens)。
// 让上层 usageToContextTokens / usageTotal / usageBreakdown 能直接复用(它们读的是 claude 字段名)。
function mapUsage(u) {
  return normalizeCodexUsage(u);
}

// codex 一行事件 → claude 同构事件(供 onEvent/describeEvent 消费)。返回 null 表示这行不产生 claude 事件。
// itemState：记录 command_execution item 的 id，避免 started/completed 重复上报同一条工具动作。
function codexToClaudeEvent(evt, sessionId) {
  if (!evt || !evt.type) return null;
  switch (evt.type) {
    case 'thread.started':
      return evt.thread_id ? { type: 'system', subtype: 'init', engine: 'codex', session_id: evt.thread_id } : null;
    case 'turn.started':
      return { type: 'system', subtype: 'status', engine: 'codex', kind: 'think', label: 'Codex 正在分析任务', session_id: sessionId };
    case 'item.started':
    case 'item.completed': {
      const item = evt.item || {};
      if (item.type === 'agent_message' && item.text) {
        // agent 说话 → assistant text block(只在 completed 出，started 时 codex 不带 text)
        if (evt.type !== 'item.completed') return null;
        return { type: 'assistant', session_id: sessionId, message: { content: [{ type: 'text', text: item.text }] } };
      }
      if (item.type === 'command_execution' && item.command) {
        // 执行命令 → assistant tool_use(Bash)，只在 started 时上报一次(避免 completed 重复)
        if (evt.type !== 'item.started') return null;
        return {
          type: 'assistant',
          session_id: sessionId,
          message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: item.command } }] },
        };
      }
      if (item.type === 'todo_list') {
        const todos = codexPlanToTodos(item.items || item.todos);
        if (!todos.length) return null;
        return {
          type: 'assistant',
          session_id: sessionId,
          message: { content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos } }] },
        };
      }
      if (evt.type !== 'item.started') {
        if (item.type === 'file_change') return { type: 'system', subtype: 'status', engine: 'codex', ...buildFileChangeStatus(item), session_id: sessionId };
        return null;
      }
      if (item.type === 'reasoning') return { type: 'system', subtype: 'status', engine: 'codex', kind: 'think', label: 'Codex 正在分析代码与方案', session_id: sessionId };
      if (item.type === 'file_change') return null;
      if (item.type === 'mcp_tool_call') {
      const tool = [item.server || item.server_name, item.tool || item.tool_name].filter(Boolean).join(' / ');
      return { type: 'system', subtype: 'status', engine: 'codex', kind: 'tool', label: `Codex 正在调用工具${tool ? `：${tool}` : ''}`, session_id: sessionId };
    }
    if (item.type === 'collab_agent_tool_call') {
      return { type: 'system', subtype: 'status', engine: 'codex', kind: 'tool', label: 'Codex 正在协调子智能体', session_id: sessionId };
    }
      if (item.type === 'web_search') return { type: 'system', subtype: 'status', engine: 'codex', kind: 'tool', label: 'Codex 正在搜索资料', session_id: sessionId };
      return null;
    }
    default:
      return null;
  }
}

// 调用 codex exec headless。返回 Promise<{ result, raw, sessionId, isError, usage, contextUsage, contextWindow, stopped? }>，
// 与 callClaude 同构，供 dispatcher 无差别处理。
// opts(与 callClaude 对齐的子集)：
//   cwd, onEvent, shouldStop, timeoutMs, resumeSessionId, signal, model
//   permissionMode - plan | acceptEdits | bypassPermissions
//   addDirs[] - 额外可写目录(--add-dir)
// allowedTools/disallowedTools 是 Claude 专属；mcpConfig 同时支持 CLI 与 App Server。
function callCodex(prompt, opts = {}) {
  const {
    cwd = process.cwd(),
    onEvent = null,
    shouldStop = null,
    timeoutMs = ENGINE_DEFAULT_TIMEOUT_MS.CODEX,
    resumeSessionId = null,
    signal = null,
    model = null,
    effort = null,
    multiAgentMode = null,
    permissionMode = DEFAULT_PERMISSION_MODE,
    addDirs = [],
  } = opts;

  // 组装参数。两种形态参数集不同(实测 codex v0.139)：
  // 新会话与 resume 都显式声明权限；最高权限使用专用绕过开关。
  const codexPermission = codexPermissionOptions(permissionMode);
  const providerApiKey = opts.provider && opts.provider.apiKey || '';
  let providerConfig = buildCodexProvider(opts.provider, providerApiKey);
  if (opts.provider) {
    try {
      providerConfig = prepareCodexProviderConfig(opts.provider, providerApiKey).runtime;
    } catch (error) {
      console.warn(`[codex-provider] 全局配置同步失败：${error.message}`);
    }
  }
  const cliEffort = codexReasoningEffort(effort, multiAgentMode);
  let args;
  if (resumeSessionId) {
    args = buildCodexCliRuntimeArgs(opts.mcpConfig);
    if (permissionMode !== PERMISSION_MODE.FULL_ACCESS) {
      args.push('--ask-for-approval', codexPermission.approvalPolicy, '--sandbox', codexPermission.sandbox);
    }
    args.push('exec', 'resume', '--json', '--skip-git-repo-check', ...providerConfig.args);
    if (permissionMode === PERMISSION_MODE.FULL_ACCESS) {
      args.push('--dangerously-bypass-approvals-and-sandbox');
    }
    if (model) args.push('-m', model);
    if (cliEffort) args.push('-c', `model_reasoning_effort=${JSON.stringify(cliEffort)}`);
    args.push(...codexMultiAgentArgs(multiAgentMode));
    args.push(resumeSessionId, prompt);
  } else {
    args = buildCodexCliRuntimeArgs(opts.mcpConfig);
    if (permissionMode !== PERMISSION_MODE.FULL_ACCESS) {
      args.push('--ask-for-approval', codexPermission.approvalPolicy, '--sandbox', codexPermission.sandbox);
    }
    args.push('exec', '--json', '--skip-git-repo-check', ...providerConfig.args);
    if (permissionMode === PERMISSION_MODE.FULL_ACCESS) args.push('--dangerously-bypass-approvals-and-sandbox');
    if (model) args.push('-m', model);
    if (cliEffort) args.push('-c', `model_reasoning_effort=${JSON.stringify(cliEffort)}`);
    args.push(...codexMultiAgentArgs(multiAgentMode));
    for (const d of addDirs) args.push('--add-dir', d);
    args.push('-C', cwd, prompt);
  }

  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('aborted'));

    const codexBin = resolveCodex();
    const child = spawn(codexBin, args, codexSpawnOptions(codexBin, {
      cwd,
      env: { ...buildCodexEnv(process.env, codexBin), ...providerConfig.env },
    }));
    try { child.stdin.end(); } catch (_) {}

    let stdout = '';
    let stderr = '';
    let aborted = false;
    let streamBuf = '';
    let sessionId = resumeSessionId || null;
    let finalUsage = null;
    let stopReason = null;
    let streamText = '';        // 累积 agent_message 文本，作为最终 result
    let sawTurnCompleted = false;
    let hadToolActivity = false;

    // 空闲看门狗：与 callClaude 一致，多久【无任何输出】判定卡死(不是墙钟上限)。
    const startedAt = Date.now();
    let lastActivity = startedAt;
    let lastUiEvent = startedAt;
    const emitEvent = (evt) => {
      if (!evt || !onEvent) return;
      lastUiEvent = Date.now();
      try { onEvent(evt); } catch (_) {}
    };
    const timer = setInterval(() => {
      const now = Date.now();
      if (now - lastActivity >= timeoutMs) {
        clearInterval(timer);
        try { child.kill('SIGKILL'); } catch (_) {}
        reject(new Error(`codex ${Math.round(timeoutMs / 1000)}s 无输出，判定卡死`));
        return;
      }
      if (!aborted && now - lastUiEvent >= 8000) {
        emitEvent({
          type: 'system', subtype: 'status', engine: 'codex', kind: 'think', session_id: sessionId,
          label: 'Codex 正在处理…', transient: true,
        });
      }
    }, Math.min(timeoutMs, 5000));
    timer.unref && timer.unref();

    const onAbort = () => {
      aborted = true;
      clearInterval(timer);
      try { child.kill('SIGKILL'); } catch (e) {}
      reject(new Error('aborted'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => { if (signal) signal.removeEventListener('abort', onAbort); };

    function consumeStream(chunk) {
      streamBuf += chunk;
      let idx;
      while ((idx = streamBuf.indexOf('\n')) >= 0) {
        const line = streamBuf.slice(0, idx).trim();
        streamBuf = streamBuf.slice(idx + 1);
        if (!line || line[0] !== '{') continue;   // 跳过非 JSON 行(如 "Shell cwd was reset..." 提示)
        let evt;
        try { evt = JSON.parse(line); } catch (e) { continue; }

        if (evt.type === 'thread.started' && evt.thread_id) sessionId = evt.thread_id;
        if (evt.type === 'turn.completed') { finalUsage = evt.usage || null; sawTurnCompleted = true; }
        if ((evt.type === 'item.started' || evt.type === 'item.completed') && evt.item
          && ['command_execution', 'file_change', 'mcp_tool_call', 'dynamic_tool_call', 'web_search', 'collab_agent_tool_call'].includes(evt.item.type)) {
          hadToolActivity = true;
        }
        // 累积 agent 文本作为最终结果。多段 agent_message 用空行(\n\n)分隔——
        // 每段自身是完整 markdown，单个 \n 拼接会让上段末尾(如列表项)与下段开头(如标题)
        // 粘成同一块，导致 mdBlock 渲染错乱(标题/列表分不出)。空行才能正确分块。
        if (evt.type === 'item.completed' && evt.item && evt.item.type === 'agent_message' && evt.item.text) {
          streamText += (streamText ? '\n\n' : '') + evt.item.text;
        }

        // 映射成 claude 事件后上抛给现有 onEvent(进度/todos/describeEvent 全复用)
        const mapped = codexToClaudeEvent(evt, sessionId);
        emitEvent(mapped);
        // 主动停止探测(shouldStop 读的是 claude 风格 assistant 事件，用 mapped)
        if (!stopReason && shouldStop && mapped) {
          let r = null;
          try { r = shouldStop(mapped); } catch (e) {}
          if (r) { stopReason = r; try { child.kill('SIGKILL'); } catch (e) {} }
        }
      }
    }

    child.stdout.on('data', (d) => { lastActivity = Date.now(); stdout += d; consumeStream(d.toString()); });
    child.stderr.on('data', (d) => { lastActivity = Date.now(); stderr += d; });
    child.on('error', (e) => {
      clearInterval(timer);
      cleanup();
      if (!aborted) {
        if (sessionId && !e.sessionId) e.sessionId = sessionId;
        if (streamText && !e.partialResult) e.partialResult = streamText;
        reject(e);
      }
    });
    child.on('close', (code) => {
      clearInterval(timer);
      cleanup();
      if (aborted) return;
      if (streamBuf.trim()) consumeStream('\n');

      // 优雅停止(shouldStop 触发)：SIGKILL 已发，用已捕获的文本/session 收尾，resolve 带 stopped
      if (stopReason) {
        return resolve({
          result: streamText,
          raw: stdout,
          sessionId,
          isError: false,
          stopped: stopReason,
          usage: mapUsage(finalUsage),
          contextUsage: mapUsage(finalUsage),
          contextWindow: 272000,
          modelUsage: null,
          hadToolActivity,
        });
      }

      // 完全无输出 + 非 0 退出 → 报错(带 stderr 便于定位；codex 未登录/参数错会打到 stderr)
      if (!sawTurnCompleted && !streamText.trim()) {
        const errText = (stderr || '').trim();
        if (code !== 0 || errText) {
          const error = new Error(`codex 退出码 ${code}: ${errText.slice(0, 300) || '(无输出)'}`);
          if (sessionId) error.sessionId = sessionId;
          if (streamText) error.partialResult = streamText;
          return reject(error);
        }
      }

      resolve({
        result: streamText,
        raw: stdout,
        sessionId,
        isError: code !== 0,
        usage: mapUsage(finalUsage),
        contextUsage: mapUsage(finalUsage),
        contextWindow: 272000,
        modelUsage: null,
        hadToolActivity,
      });
    });
  });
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
  return new Promise((resolve) => {
    const codexBin = resolveCodex();
    const child = spawn(codexBin, ['--version'], codexSpawnOptions(codexBin, { env: buildCodexEnv(process.env, codexBin) }));
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0 && /codex/i.test(out)));
  });
}

module.exports = { callCodex, callCodexSteerable, compactCodex, checkReady, CODEX, resolveCodex, resolveCodexCandidates, buildCodexEnv, buildCodexCliRuntimeArgs, FULL_ACCESS_SANDBOX, CODEX_MCP_BRIDGE_VERSION };
