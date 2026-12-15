'use strict';
const { spawn } = require('child_process');
const { codexPlanToTodos } = require('./codex-app-server');
const { normalizeCodexUsage } = require('./token-usage');
const { buildFileChangeStatus } = require('./file-change');
const { PERMISSION_MODE, DEFAULT_PERMISSION_MODE, codexPermissionOptions } = require('./permissions');
const { codexMultiAgentArgs, codexReasoningEffort } = require('./multi-agent-mode');
const { codexSpawnOptions, codexTreeSpawnOptions, killCodexTree } = require('./codex-runtime');
const { ensureCodexModelCatalog } = require('./codex-model-catalog');

// codex 协议 exec 运行器：codex 与 joycode-cli(codex fork)共用同一套事件流与参数形态，
// 差异(可执行文件、环境变量、额外可写目录写法、事件里的引擎名)由 profile 注入。
// profile: { id, label, contextWindow, resolveBin, buildEnv, runtimeArgs, addDirArgs, prepareProvider, defaultTimeoutMs }

// codex usage(input/cached_input/output) → claude 风格 usage(input_tokens/cache_read_input_tokens/output_tokens)。
// 让上层 usageToContextTokens / usageTotal / usageBreakdown 能直接复用(它们读的是 claude 字段名)。
function mapUsage(u) {
  return normalizeCodexUsage(u);
}

// codex 一行事件 → claude 同构事件(供 onEvent/describeEvent 消费)。返回 null 表示这行不产生 claude 事件。
function codexToClaudeEvent(evt, sessionId, profile) {
  if (!evt || !evt.type) return null;
  const engine = profile?.id || 'codex';
  const label = profile?.label || 'Codex';
  switch (evt.type) {
    case 'thread.started':
      return evt.thread_id ? { type: 'system', subtype: 'init', engine, session_id: evt.thread_id } : null;
    case 'turn.started':
      return { type: 'system', subtype: 'status', engine, kind: 'think', label: `${label} 正在分析任务`, session_id: sessionId };
    case 'item.started':
    case 'item.completed': {
      const item = evt.item || {};
      if (item.type === 'agent_message' && item.text) {
        // agent 说话 → assistant text block(只在 completed 出，started 时不带 text)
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
        if (item.type === 'file_change') return { type: 'system', subtype: 'status', engine, ...buildFileChangeStatus(item), session_id: sessionId };
        return null;
      }
      if (item.type === 'reasoning') return { type: 'system', subtype: 'status', engine, kind: 'think', label: `${label} 正在分析代码与方案`, session_id: sessionId };
      if (item.type === 'file_change') return null;
      if (item.type === 'mcp_tool_call') {
        const tool = [item.server || item.server_name, item.tool || item.tool_name].filter(Boolean).join(' / ');
        return { type: 'system', subtype: 'status', engine, kind: 'tool', label: `${label} 正在调用工具${tool ? `：${tool}` : ''}`, session_id: sessionId };
      }
      if (item.type === 'collab_agent_tool_call') {
        return { type: 'system', subtype: 'status', engine, kind: 'tool', label: `${label} 正在协调子智能体`, session_id: sessionId };
      }
      if (item.type === 'web_search') return { type: 'system', subtype: 'status', engine, kind: 'tool', label: `${label} 正在搜索资料`, session_id: sessionId };
      return null;
    }
    default:
      return null;
  }
}

// 组装 exec / exec resume 参数。两种形态参数集不同：新会话与 resume 都显式声明权限，
// 最高权限使用专用绕过开关。
function buildExecArgs(profile, prompt, opts, providerConfig, modelCatalogPath) {
  const {
    cwd = process.cwd(),
    resumeSessionId = null,
    model = null,
    effort = null,
    multiAgentMode = null,
    permissionMode = DEFAULT_PERMISSION_MODE,
    addDirs = [],
  } = opts;
  const permission = codexPermissionOptions(permissionMode);
  const cliEffort = codexReasoningEffort(effort, multiAgentMode);
  const args = profile.runtimeArgs(opts.mcpConfig);
  if (modelCatalogPath) args.push('-c', `model_catalog_json=${JSON.stringify(modelCatalogPath)}`);
  if (permissionMode !== PERMISSION_MODE.FULL_ACCESS) {
    args.push('--ask-for-approval', permission.approvalPolicy, '--sandbox', permission.sandbox);
  }
  args.push('exec', ...(resumeSessionId ? ['resume'] : []), '--json', '--skip-git-repo-check', ...providerConfig.args);
  if (permissionMode === PERMISSION_MODE.FULL_ACCESS) args.push('--dangerously-bypass-approvals-and-sandbox');
  if (model) args.push('-m', model);
  if (cliEffort) args.push('-c', `model_reasoning_effort=${JSON.stringify(cliEffort)}`);
  args.push(...codexMultiAgentArgs(multiAgentMode));
  if (resumeSessionId) {
    args.push(resumeSessionId, prompt);
    return args;
  }
  args.push(...profile.addDirArgs(addDirs));
  args.push('-C', cwd, prompt);
  return args;
}

// 调用 `<bin> exec` headless。返回 Promise<{ result, raw, sessionId, isError, usage, contextUsage, contextWindow, stopped? }>，
// 与 callClaude 同构，供 dispatcher 无差别处理。
// opts(与 callClaude 对齐的子集)：
//   cwd, onEvent, shouldStop, timeoutMs, resumeSessionId, signal, model
//   permissionMode - plan | acceptEdits | bypassPermissions
//   addDirs[] - 额外可写目录
// allowedTools/disallowedTools 是 Claude 专属；mcpConfig 同时支持 CLI 与 App Server。
function runCodexExec(profile, prompt, opts = {}) {
  const {
    cwd = process.cwd(),
    onEvent = null,
    shouldStop = null,
    timeoutMs = profile.defaultTimeoutMs,
    resumeSessionId = null,
    signal = null,
  } = opts;

  const providerApiKey = opts.provider && opts.provider.apiKey || '';
  let providerConfig = profile.buildProvider(opts.provider, providerApiKey);
  if (opts.provider) {
    try {
      providerConfig = profile.prepareProvider(opts.provider, providerApiKey).runtime;
    } catch (error) {
      console.warn(`[${profile.id}-provider] 全局配置同步失败：${error.message}`);
    }
  }
  const bin = profile.resolveBin();
  const modelCatalogPath = ensureCodexModelCatalog(bin, { model: opts.model, inputTokenLimit: opts.inputTokenLimit });
  const args = buildExecArgs(profile, prompt, opts, providerConfig, modelCatalogPath);

  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('aborted'));

    const child = spawn(bin, args, codexTreeSpawnOptions(bin, {
      cwd,
      env: { ...profile.buildEnv(process.env, bin), ...providerConfig.env },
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
    let streamError = null;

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
        killCodexTree(child);
        reject(new Error(`${profile.id} ${Math.round(timeoutMs / 1000)}s 无输出，判定卡死`));
        return;
      }
      if (!aborted && now - lastUiEvent >= 8000) {
        emitEvent({
          type: 'system', subtype: 'status', engine: profile.id, kind: 'think', session_id: sessionId,
          label: `${profile.label} 正在处理…`, transient: true,
        });
      }
    }, Math.min(timeoutMs, 5000));
    timer.unref && timer.unref();

    const onAbort = () => {
      aborted = true;
      clearInterval(timer);
      killCodexTree(child);
      reject(new Error('aborted'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => { if (signal) signal.removeEventListener('abort', onAbort); };

    function consumeStream(chunk) {
      streamBuf += chunk;
      let idx;
      while ((idx = streamBuf.indexOf('\n')) >= 0) {
        // joycode-cli 会在行首夹带 OSC 终端转义(如 \u001b]9;...\u0007)，先剥掉再判 JSON
        const line = streamBuf.slice(0, idx).replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '').trim();
        streamBuf = streamBuf.slice(idx + 1);
        if (!line || line[0] !== '{') continue;   // 跳过非 JSON 行(如 "Shell cwd was reset..." 提示)
        let evt;
        try { evt = JSON.parse(line); } catch (e) { continue; }

        if (evt.type === 'thread.started' && evt.thread_id) sessionId = evt.thread_id;
        if (evt.type === 'turn.completed') { finalUsage = evt.usage || null; sawTurnCompleted = true; }
        if (evt.type === 'turn.failed' || evt.type === 'error') {
          const details = evt.error || evt;
          streamError = Object.assign(new Error(details.message || (typeof details === 'string' ? details : `${profile.label} turn failed`)), {
            code: details.code,
            status: details.status,
            statusCode: details.statusCode || details.httpStatus,
            retryAfterMs: details.retryAfterMs,
            retryAfter: details.retryAfter,
          });
        }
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
        const mapped = codexToClaudeEvent(evt, sessionId, profile);
        emitEvent(mapped);
        // 主动停止探测(shouldStop 读的是 claude 风格 assistant 事件，用 mapped)
        if (!stopReason && shouldStop && mapped) {
          let r = null;
          try { r = shouldStop(mapped); } catch (e) {}
          if (r) { stopReason = r; killCodexTree(child); }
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
          contextWindow: profile.contextWindow,
          modelUsage: null,
          hadToolActivity,
        });
      }

      if (!sawTurnCompleted) {
        const errText = (stderr || '').trim();
        if (streamError || code !== 0 || errText) {
          const error = streamError || new Error(`${profile.id} 退出码 ${code}: ${errText.slice(-1000) || '(无输出)'}`);
          if (sessionId) error.sessionId = sessionId;
          error.partialResult = streamText;
          error.hadToolActivity = hadToolActivity;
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
        contextWindow: profile.contextWindow,
        modelUsage: null,
        hadToolActivity,
      });
    });
  });
}

// 探测 CLI 是否可用(登录态/安装)。dispatcher 可选调用给出友好报错。
function checkExecReady(profile) {
  return new Promise((resolve) => {
    const bin = profile.resolveBin();
    const child = spawn(bin, ['--version'], codexSpawnOptions(bin, { env: profile.buildEnv(process.env, bin) }));
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0 && profile.versionPattern.test(out)));
  });
}

module.exports = { buildExecArgs, checkExecReady, codexToClaudeEvent, mapUsage, runCodexExec };
