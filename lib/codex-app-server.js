'use strict';

const { spawn } = require('child_process');
const { randomUUID } = require('crypto');
const { buildCodexProvider } = require('./provider-runtime');
const { prepareCodexProviderConfig } = require('./codex-provider-config');
const { addUsage, normalizeCodexUsage } = require('./token-usage');
const {
  buildCodexMcpArgs,
  buildDisabledGlobalMcpArgs,
  buildDynamicMcpTools,
  parseMcpConfig,
  toDynamicToolResponse,
} = require('./codex-mcp-bridge');
const { buildFileChangeStatus } = require('./file-change');
const { DEFAULT_PERMISSION_MODE, codexPermissionOptions } = require('./permissions');
const { codexMultiAgentArgs, codexReasoningEffort } = require('./multi-agent-mode');
const {
  buildCodexRuntimeArgs,
  codexTreeSpawnOptions,
  killCodexTree,
} = require('./codex-runtime');
const { ENGINE_DEFAULT_TIMEOUT_MS } = require('./engine-timeouts');
const { ensureCodexModelCatalog } = require('./codex-model-catalog');

function textInput(text) {
  return [{ type: 'text', text: String(text || '') }];
}

function buildTurnOverrides({ model, effort, multiAgentMode }) {
  const resolvedEffort = codexReasoningEffort(effort, multiAgentMode);
  return {
    ...(model ? { model } : {}),
    ...(resolvedEffort ? { effort: resolvedEffort } : {}),
  };
}

function isActiveWriterError(error) {
  return /thread\s+\S+\s+already has an active writer/i.test(String(error?.message || error || ''));
}

function responseThreadId(response) {
  return (response?.thread && response.thread.id) || response?.threadId || response?.id || null;
}

async function resumeCodexThread(request, { sessionId, cwd, modelProvider, model }) {
  const overrides = {
    ...(modelProvider ? { modelProvider } : {}),
    ...(model ? { model } : {}),
  };
  try {
    await request('thread/resume', { threadId: sessionId, ...overrides });
    return { sessionId, forked: false };
  } catch (error) {
    if (!isActiveWriterError(error)) throw error;
    const fork = await request('thread/fork', { threadId: sessionId, cwd, ...overrides });
    const forkedSessionId = responseThreadId(fork);
    if (!forkedSessionId) throw new Error('App Server 未返回 fork 后的 threadId');
    return { sessionId: forkedSessionId, forked: true };
  }
}

function itemType(type) {
  return String(type || '').replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`);
}

function codexPlanToTodos(plan) {
  if (!Array.isArray(plan)) return [];
  return plan.map((item) => {
    const rawStatus = String(item?.status || 'pending').replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`);
    const status = ['completed', 'done'].includes(rawStatus)
      ? 'completed'
      : ['in_progress', 'active'].includes(rawStatus) ? 'in_progress' : 'pending';
    return {
      content: String(item?.step || item?.text || item?.content || '').trim(),
      status,
    };
  }).filter((item) => item.content);
}

function normalizeTokenUsage(tokenUsage) {
  if (!tokenUsage || typeof tokenUsage !== 'object') return { usage: null, contextWindow: null };

  const raw = tokenUsage.last || tokenUsage;
  const contextWindow = Number(tokenUsage.modelContextWindow || tokenUsage.model_context_window) || null;
  if (!raw || typeof raw !== 'object') return { usage: null, contextWindow };

  const camelCase = raw.inputTokens != null || raw.cachedInputTokens != null || raw.cacheWriteInputTokens != null;
  const hasUsage = camelCase || raw.input_tokens != null || raw.cached_input_tokens != null || raw.output_tokens != null;
  if (!hasUsage) return { usage: null, contextWindow };

  return {
    usage: normalizeCodexUsage(raw),
    contextWindow,
  };
}

function createCodexUsageTracker() {
  let exactUsage = null;
  let fallbackUsage = null;
  let contextUsage = null;
  const responseIds = new Set();

  return {
    addResponse(params) {
      const { responseId, tokenUsage } = params || {};
      if (!tokenUsage || typeof tokenUsage !== 'object') return false;
      if (responseId && responseIds.has(responseId)) return false;
      if (responseId) responseIds.add(responseId);
      exactUsage = addUsage(exactUsage, normalizeCodexUsage(tokenUsage));
      return true;
    },
    updateThread(tokenUsage) {
      const normalized = normalizeTokenUsage(tokenUsage);
      fallbackUsage = normalized.usage || fallbackUsage;
      contextUsage = normalized.usage || contextUsage;
      return normalized;
    },
    usage() {
      return exactUsage || fallbackUsage;
    },
    contextUsage() {
      return contextUsage || fallbackUsage;
    },
    hasExactUsage() {
      return exactUsage != null;
    },
  };
}

function callCodexAppServer(codexBin, prompt, opts = {}) {
  const {
    cwd = process.cwd(),
    model = null,
    effort = null,
    multiAgentMode = null,
    onEvent = null,
    onSteerReady = null,
    shouldStop = null,
    resumeSessionId = null,
    mcpConfig = null,
    signal = null,
    timeoutMs = ENGINE_DEFAULT_TIMEOUT_MS.CODEX,
    env = process.env,
    permissionMode = DEFAULT_PERMISSION_MODE,
    threadPermissionMode = permissionMode,
    compact = false,
    engine = 'codex',
    engineLabel = 'Codex',
    prepareProvider = prepareCodexProviderConfig,
  } = opts;
  const label = engineLabel;
  const codexPermission = codexPermissionOptions(permissionMode);
  const threadPermission = codexPermissionOptions(threadPermissionMode);
  const providerApiKey = opts.provider && opts.provider.apiKey || '';
  let providerConfig = buildCodexProvider(opts.provider, providerApiKey);
  if (opts.provider) {
    try {
      providerConfig = prepareProvider(opts.provider, providerApiKey).runtime;
    } catch (error) {
      console.warn(`[${engine}-provider] 全局配置同步失败：${error.message}`);
    }
  }

  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('aborted'));

    const modelCatalogPath = ensureCodexModelCatalog(codexBin, { model, inputTokenLimit: opts.inputTokenLimit });
    // 所有 -c 覆盖必须放在 app-server 之前：放到子命令之后会重新套用全局配置，
    // 导致 MCP 白名单和 enabled=false 失效，启动时仍拉起全部全局 MCP。
    const child = spawn(codexBin, buildCodexRuntimeArgs([
      ...buildDisabledGlobalMcpArgs(mcpConfig, { env }),
      ...codexMultiAgentArgs(multiAgentMode),
      ...(modelCatalogPath ? ['-c', `model_catalog_json=${JSON.stringify(modelCatalogPath)}`] : []),
      ...providerConfig.args,
      ...buildCodexMcpArgs(mcpConfig),
      'app-server',
    ]), codexTreeSpawnOptions(codexBin, {
      cwd,
      env: { ...env, ...providerConfig.env },
    }));
    const pending = new Map();
    const agentBuffers = new Map();
    let requestId = 0;
    let stdoutBuffer = '';
    let stderr = '';
    let sessionId = resumeSessionId || null;
    let turnId = null;
    let streamText = '';
    const usageTracker = createCodexUsageTracker();
    let contextWindow = 272000;
    let stopReason = null;
    let dynamicToolMap = new Map();
    let hadToolActivity = false;
    let settled = false;
    let lastActivity = Date.now();
    let lastUiEvent = lastActivity;

    const emit = (event) => {
      if (!event || !onEvent) return;
      lastUiEvent = Date.now();
      try { onEvent(event); } catch (_) {}
      if (!stopReason && shouldStop) {
        try { stopReason = shouldStop(event) || null; } catch (_) {}
        if (stopReason) {
          if (turnId && sessionId) {
            try { send({ method: 'turn/interrupt', params: { threadId: sessionId, turnId } }); } catch (_) {}
          }
          finish(null, resultPayload(stopReason));
        }
      }
    };

    const send = (message) => {
      if (child.stdin.destroyed || child.stdin.writableEnded) throw new Error(`${label} 当前不可接收新消息`);
      child.stdin.write(JSON.stringify(message) + '\n');
    };

    const request = (method, params = {}) => new Promise((requestResolve, requestReject) => {
      const id = ++requestId;
      pending.set(id, { resolve: requestResolve, reject: requestReject });
      send({ id, method, params });
    });

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (typeof onSteerReady === 'function') try { onSteerReady(null); } catch (_) {}
      for (const waiter of pending.values()) waiter.reject(error || new Error(`${label} App Server 已关闭`));
      pending.clear();
      try { child.stdin.end(); } catch (_) {}
      setTimeout(() => killCodexTree(child), 100).unref();
      if (error) {
        if (sessionId && !error.sessionId) error.sessionId = sessionId;
        if (streamText && !error.partialResult) error.partialResult = streamText;
        reject(error);
      }
      else resolve(result);
    };

    const resultPayload = (stopped = null) => ({
      result: streamText,
      raw: '',
      sessionId,
      isError: false,
      ...(stopped ? { stopped } : {}),
      usage: usageTracker.usage(),
      contextUsage: usageTracker.contextUsage(),
      contextWindow,
      hadToolActivity,
    });

    const completeTurn = () => finish(null, resultPayload());

    const emitItem = (method, params) => {
      const item = params.item || {};
      const normalizedType = itemType(item.type);
    if (['command_execution', 'file_change', 'mcp_tool_call', 'dynamic_tool_call', 'web_search', 'collab_agent_tool_call'].includes(normalizedType)) {
        hadToolActivity = true;
      }
      if (method === 'item/agentMessage/delta') {
        const id = params.itemId || item.id || '__agent__';
        agentBuffers.set(id, (agentBuffers.get(id) || '') + String(params.delta || ''));
        return;
      }
      if (method === 'item/started') {
        if (normalizedType === 'command_execution') {
          const command = Array.isArray(item.command) ? item.command.join(' ') : item.command;
          emit({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] } });
        } else if (normalizedType === 'reasoning') {
          emit({ type: 'system', subtype: 'status', engine, kind: 'think', label: `${label} 正在分析代码与方案`, session_id: sessionId });
        } else if (normalizedType === 'file_change') {
          emit({ type: 'system', subtype: 'status', engine, kind: 'tool', label: `${label} 正在修改文件`, session_id: sessionId });
        } else if (normalizedType === 'mcp_tool_call') {
          const tool = [item.server || item.serverName, item.tool || item.toolName].filter(Boolean).join(' / ');
          emit({ type: 'system', subtype: 'status', engine, kind: 'tool', label: `${label} 正在调用工具${tool ? `：${tool}` : ''}`, session_id: sessionId });
        } else if (normalizedType === 'dynamic_tool_call') {
          const target = dynamicToolMap.get(item.tool);
          const tool = target ? `${target.server} / ${target.tool}` : item.tool;
          emit({ type: 'system', subtype: 'status', engine, kind: 'tool', label: `${label} 正在调用 MCP：${tool}`, session_id: sessionId });
      } else if (normalizedType === 'web_search') {
        emit({ type: 'system', subtype: 'status', engine, kind: 'tool', label: `${label} 正在搜索资料`, session_id: sessionId });
      } else if (normalizedType === 'collab_agent_tool_call') {
        emit({ type: 'system', subtype: 'status', engine, kind: 'tool', label: `${label} 正在协调子智能体`, session_id: sessionId });
      }
        return;
      }
      if (method !== 'item/completed') return;
      if (normalizedType === 'agent_message') {
        const text = agentBuffers.get(item.id) || item.text || item.content || '';
        if (text) {
          streamText += (streamText ? '\n\n' : '') + text;
          emit({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'text', text }] } });
        }
        return;
      }
      if (normalizedType === 'file_change') {
        emit({ type: 'system', subtype: 'status', engine, ...buildFileChangeStatus(item), session_id: sessionId });
      }
    };

  const handleNotification = (method, params = {}) => {
      if (method === 'thread/started') {
        sessionId = (params.thread && params.thread.id) || params.threadId || sessionId;
        if (sessionId) emit({ type: 'system', subtype: 'init', engine, session_id: sessionId });
        return;
      }
    if (method === 'turn/started') {
        turnId = (params.turn && params.turn.id) || params.turnId || turnId;
        emit({ type: 'system', subtype: 'status', engine, kind: 'think', label: `${label} 正在分析任务`, session_id: sessionId });
      return;
    }
    if (method === 'turn/plan/updated') {
      const todos = codexPlanToTodos(params.plan);
      if (todos.length) {
        emit({
          type: 'assistant',
          session_id: sessionId,
          message: { content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos } }] },
        });
      }
      return;
    }
      if (method === 'item/started' || method === 'item/completed' || method === 'item/agentMessage/delta') {
        emitItem(method, params);
        return;
      }
      if (method === 'rawResponse/completed') {
        if (params.turnId && turnId && params.turnId !== turnId) return;
        if (usageTracker.addResponse(params)) {
          emit({
            type: 'assistant',
            session_id: sessionId,
            message: {
              id: `codex-turn:${turnId || 'current'}`,
              content: [],
              usage: usageTracker.usage(),
            },
          });
        }
        return;
      }
      if (method === 'thread/tokenUsage/updated') {
        const normalized = usageTracker.updateThread(params.tokenUsage || params.usage);
        contextWindow = normalized.contextWindow || contextWindow;
        if (normalized.usage && !usageTracker.hasExactUsage()) {
          emit({
            type: 'assistant',
            session_id: sessionId,
            message: {
              id: `codex-turn:${turnId || 'current'}`,
              content: [],
              usage: normalized.usage,
            },
          });
        }
        return;
      }
      if (method === 'thread/compacted') {
        finish(null, resultPayload());
        return;
      }
      if (method === 'turn/completed') {
        const status = params.turn && params.turn.status;
        if (status && status !== 'completed') {
          const turnError = params.turn.error || {};
          const error = new Error(turnError.message || `${label} turn ${status}`);
          error.code = turnError.code || null;
          error.status = turnError.status || null;
          error.statusCode = turnError.statusCode || turnError.httpStatus || null;
          error.retryAfterMs = turnError.retryAfterMs || null;
          finish(error);
        }
        else completeTurn();
      }
    };

    const handleServerRequest = async (message) => {
      if (message.method !== 'item/tool/call') {
        send({ id: message.id, error: { code: -32601, message: `不支持的 ${label} 请求：${message.method}` } });
        return;
      }
      hadToolActivity = true;
      const params = message.params || {};
      const target = dynamicToolMap.get(params.tool);
      if (!target) {
        send({ id: message.id, result: { contentItems: [{ type: 'inputText', text: `未知 MCP 工具：${params.tool}` }], success: false } });
        return;
      }
      try {
        const result = await request('mcpServer/tool/call', {
          threadId: params.threadId || sessionId,
          server: target.server,
          tool: target.tool,
          arguments: params.arguments || {},
        });
        send({ id: message.id, result: toDynamicToolResponse(result) });
      } catch (error) {
        send({ id: message.id, result: { contentItems: [{ type: 'inputText', text: error.message }], success: false } });
      }
    };

    const handleLine = (line) => {
      if (!line || line[0] !== '{') return;
      let message;
      try { message = JSON.parse(line); } catch (_) { return; }
      lastActivity = Date.now();
      if (message.id != null && message.method) {
        handleServerRequest(message);
        return;
      }
      if (message.id != null && !message.method) {
        const waiter = pending.get(message.id);
        if (!waiter) return;
        pending.delete(message.id);
        if (message.error) {
          const error = new Error(message.error.message || `${label} App Server 请求失败`);
          error.code = message.error.code || null;
          error.status = message.error.status || null;
          error.statusCode = message.error.statusCode || (message.error.data && message.error.data.httpStatus) || null;
          error.retryAfterMs = message.error.retryAfterMs || (message.error.data && message.error.data.retryAfterMs) || null;
          waiter.reject(error);
        }
        else waiter.resolve(message.result || {});
        return;
      }
      if (message.method && message.id == null) handleNotification(message.method, message.params || {});
    };

    const timer = setInterval(() => {
      const now = Date.now();
      if (now - lastActivity >= timeoutMs) {
        finish(new Error(`${engine} ${Math.round(timeoutMs / 1000)}s 无输出，判定卡死`));
        return;
      }
      if (now - lastUiEvent >= 8000) {
        emit({ type: 'system', subtype: 'status', engine, kind: 'think', label: `${label} 正在处理…`, transient: true, session_id: sessionId });
      }
    }, Math.min(timeoutMs, 5000));
    timer.unref();

    const onAbort = () => {
      if (turnId && sessionId) {
        try { send({ method: 'turn/interrupt', params: { threadId: sessionId, turnId } }); } catch (_) {}
      }
      finish(new Error('aborted'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk.toString();
      let index;
      while ((index = stdoutBuffer.indexOf('\n')) >= 0) {
        const line = stdoutBuffer.slice(0, index).trim();
        stdoutBuffer = stdoutBuffer.slice(index + 1);
        handleLine(line);
      }
    });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); lastActivity = Date.now(); });
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (!settled) finish(new Error(stderr.trim() || `codex app-server 退出码 ${code}`));
    });

    (async () => {
      try {
        await request('initialize', {
          clientInfo: { name: 'msg-agent', title: 'msg-agent', version: '1.0.0' },
          capabilities: { experimentalApi: true },
        });
        send({ method: 'initialized', params: {} });
      const mcpBridge = buildDynamicMcpTools(
        await request('mcpServerStatus/list', {}),
        Object.keys(parseMcpConfig(mcpConfig)),
      );
        dynamicToolMap = mcpBridge.toolMap;
        if (sessionId) {
          const resumed = await resumeCodexThread(request, {
            sessionId,
            cwd,
            modelProvider: providerConfig.name,
            model,
          });
          sessionId = resumed.sessionId;
          if (resumed.forked) {
            emit({ type: 'system', subtype: 'init', engine, session_id: sessionId });
            emit({ type: 'system', subtype: 'status', engine, kind: 'think', label: `原会话正在被 ${label} 使用，已创建上下文副本继续执行`, session_id: sessionId });
          }
        } else {
          const thread = await request('thread/start', {
            cwd,
            approvalPolicy: threadPermission.approvalPolicy,
            sandbox: threadPermission.sandbox,
          ...(mcpBridge.tools.length ? { dynamicTools: mcpBridge.tools } : {}),
        ...(providerConfig.name ? { modelProvider: providerConfig.name } : {}),
        ...(model ? { model } : {}),
        });
          sessionId = (thread.thread && thread.thread.id) || thread.threadId || thread.id;
          if (!sessionId) throw new Error(`${label} App Server 未返回 threadId`);
          emit({ type: 'system', subtype: 'init', engine, session_id: sessionId });
        }
        if (compact) {
          await request('thread/compact/start', { threadId: sessionId });
          return;
        }
        const turn = await request('turn/start', {
          threadId: sessionId,
          clientUserMessageId: randomUUID(),
          input: textInput(prompt),
          cwd,
          approvalPolicy: codexPermission.approvalPolicy,
          sandboxPolicy: codexPermission.sandboxPolicy,
      ...buildTurnOverrides({ model, effort, multiAgentMode }),
    });
        turnId = (turn.turn && turn.turn.id) || turn.turnId || turn.id;
        if (!turnId) throw new Error(`${label} App Server 未返回 turnId`);
        if (typeof onSteerReady === 'function') {
          onSteerReady((text) => request('turn/steer', {
            threadId: sessionId,
            clientUserMessageId: randomUUID(),
            expectedTurnId: turnId,
            input: textInput(text),
          }));
        }
      } catch (error) {
        finish(error);
      }
    })();
  });
}

module.exports = {
  callCodexAppServer,
  createCodexUsageTracker,
  buildTurnOverrides,
  isActiveWriterError,
  resumeCodexThread,
  codexPlanToTodos,
};
