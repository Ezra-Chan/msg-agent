'use strict';

const fs = require('fs');
const { randomUUID } = require('crypto');
const { spawn } = require('child_process');
const { dataPath } = require('./paths');
const { deepseekSandboxMode } = require('./permissions');
const { runtimePythonPath } = require('./deepseek-runtime');
const { ENGINE_DEFAULT_TIMEOUT_MS } = require('./engine-timeouts');

const DEFAULT_DEEPSEEK_MODEL = 'deepseek-v4-flash';
const DEFAULT_CONTEXT_WINDOW = 128000;
const ERROR_FINISH_REASON = 'error';

const BRIDGE_SCRIPT = String.raw`
import json
import inspect
import os
import re
import sys
import tempfile
import threading
from importlib.metadata import version

from deepseek_harness import DeepSeekHarness, DeepSeekHarnessConfig

CHAT_PROVIDER = "msg-agent-chat"
MESSAGES_SDK_SERIES = (0, 2)
MODEL_REQUEST_MAX_RETRIES = 3

# 应用层摘要只需要模型输出文本，不需要任何工具。DSH 没有“禁用工具”的启动参数，
# 但可以在 profile patch 里逐个禁用工具插件；未知 id 会被 DSH 忽略，兼容旧版本。
DISABLED_TOOL_IDS = (
    "tool-working-directory",
    "tool-bash",
    "tool-pwsh",
    "tool-jobs",
    "tool-fs",
    "tool-fs-search",
    "tool-skill",
    "tool-subagent-control",
    "tool-subagent-list-agents",
    "tool-subagent",
    "tool-subagent-fork",
    "tool-workflow",
    "tool-todo",
    "tool-goal",
    "tool-web",
    "workspace-dependencies",
)

emit_lock = threading.Lock()

def sdk_uses_messages_api():
    sdk_version = re.match(r"^(\d+)\.(\d+)", version("deepseek-harness-sdk"))
    return bool(sdk_version and tuple(map(int, sdk_version.groups())) >= MESSAGES_SDK_SERIES)

def emit(value):
    with emit_lock:
        print(json.dumps(value, ensure_ascii=False, separators=(",", ":")), flush=True)

def is_inbox_receipt(notification, session_id, message_id):
    if notification.method != "session.event" or notification.payload.get("sessionId") != session_id:
        return False
    event = notification.payload.get("event")
    if not isinstance(event, dict) or event.get("type") != "agent/inbox/spliced":
        return False
    data = event.get("data")
    inserted = data.get("inserted") if isinstance(data, dict) else None
    return isinstance(inserted, list) and any(
        isinstance(message, dict) and message.get("id") == message_id for message in inserted
    )

def listen_for_commands(harness, session_id):
    for line in sys.stdin:
        command_id = None
        try:
            command = json.loads(line)
            if command.get("type") != "steer":
                continue
            command_id = command.get("id")
            with harness.client.subscribe_session_notifications(session_id) as subscription:
                message_id = harness.client.session_prompt(
                    session_id,
                    [{"type": "text", "text": str(command.get("prompt") or "")}],
                    notification_subscription=subscription,
                )
                while not is_inbox_receipt(subscription.next(), session_id, message_id):
                    pass
            emit({"type": "steer_result", "id": command_id})
        except BaseException as error:
            emit({"type": "steer_result", "id": command_id, "error": str(error)})

config = json.loads(os.environ.pop("MSG_AGENT_DEEPSEEK_CONFIG"))
try:
    with tempfile.TemporaryDirectory(prefix="msg-agent-dsh-config-") as patch_dir:
        harness_options = dict(
            provider="deepseek-official",
            model=config["model"],
            cwd=config["cwd"],
            runtime_cwd=config["cwd"],
            base_url=config.get("baseUrl"),
            api_key=config.get("apiKey"),
        )
        if "dsh_home" in inspect.signature(DeepSeekHarnessConfig).parameters:
            patches = [{"id": "session-persistence-jsonl", "config": {"root": config["sessionRoot"]}}]
            if config.get("baseUrl") and sdk_uses_messages_api():
                harness_options["provider"] = CHAT_PROVIDER
                patches.append({"id": "llm-pi-ai", "config": {"providers": {CHAT_PROVIDER: {
                    "api": "openai-completions",
                    "baseURL": config["baseUrl"],
                    "apiKeyEnv": "DEEPSEEK_API_KEY",
                    "models": [{"id": config["model"]}],
                    "compat": {"supportsStore": False, "supportsDeveloperRole": False, "maxTokensField": "max_tokens"},
                    "retryPolicy": {"mode": "normal", "maxRetries": MODEL_REQUEST_MAX_RETRIES},
                }}}})
            patch_path = os.path.join(patch_dir, "sessions.patch.yml")
            if config.get("disableTools"):
                patches.extend({"id": tool_id, "disabled": True} for tool_id in DISABLED_TOOL_IDS)
            with open(patch_path, "w", encoding="utf-8") as patch_file:
                json.dump(patches, patch_file)
            harness_options.update(dsh_home=config["harnessHome"], patches=(patch_path,))
        else:
            harness_options["session_root"] = config["sessionRoot"]
        with DeepSeekHarness(DeepSeekHarnessConfig(**harness_options)) as harness:
            if config.get("resumeSessionId"):
                if not hasattr(harness, "resume_session"):
                    raise RuntimeError("DeepSeek Harness 当前 SDK 无法恢复旧会话，请升级运行时")
                try:
                    harness.resume_session(config["resumeSessionId"])
                except BaseException as error:
                    if re.search(r"not found|missing|incompatible|unreadable", str(error), re.I):
                        raise RuntimeError(f"DeepSeek Harness 旧会话无法恢复：{error}") from error
                    raise
            ready = threading.Event()

            def notify(item):
                if not ready.is_set():
                    ready.set()
                    emit({"type": "ready"})
                emit({"type": "notification", "method": item.method, "params": item.payload})

            threading.Thread(
                target=listen_for_commands,
                args=(harness, config["sessionId"]),
                name="msg-agent-dsh-commands",
                daemon=True,
            ).start()
            result = harness.run(
                config["prompt"],
                session_id=config["sessionId"],
                on_notification=notify,
            )
            emit({
                "type": "result",
                "sessionId": result.session_id,
                "result": result.final_response,
                "finishReason": result.finish_reason,
            })
except BaseException as error:
    emit({"type": "error", "error": str(error)})
    sys.exit(1)
`;

function parseArguments(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch (_) { return { input: String(value) }; }
}

function normalizeToolName(name) {
  const raw = String(name || 'Tool');
  const lower = raw.toLowerCase();
  if (lower.includes('todo')) return 'TodoWrite';
  if (lower.includes('str_replace') || lower === 'edit' || lower.includes('edit_file')) return 'Edit';
  if (lower === 'write' || lower.includes('write_file')) return 'Write';
  if (lower === 'read' || lower.includes('read_file')) return 'Read';
  if (lower.includes('grep') || lower.includes('search')) return 'Grep';
  if (lower.includes('bash') || lower.includes('shell') || lower.includes('pwsh')) return 'Bash';
  return raw;
}

function mapUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  return {
    input_tokens: Number(usage.inputTokens || 0),
    output_tokens: Number(usage.outputTokens || 0),
    cache_creation_input_tokens: Number(usage.cacheWriteTokens || 0),
    cache_read_input_tokens: Number(usage.cacheReadTokens || 0),
  };
}

function deepseekToClaudeEvent(notification, rootSessionId) {
  if (!notification || typeof notification !== 'object') return null;
  const method = notification.method;
  const params = notification.params || {};
  const sessionId = params.sessionId || rootSessionId;
  if (method === 'session.status') {
    if (params.status === 'running') {
      return { type: 'system', subtype: 'status', engine: 'deepseek', kind: 'think', label: 'DeepSeek 正在执行任务', session_id: sessionId };
    }
    return null;
  }
  if (method === 'subagent.started') {
    return { type: 'system', subtype: 'status', engine: 'deepseek', kind: 'tool', label: 'DeepSeek 已启动子 Agent', session_id: rootSessionId };
  }
  if (method !== 'session.event') return null;
  if (sessionId !== rootSessionId) return null;

  const event = params.event || {};
  const data = event.data || {};
  if (event.type === 'turn/start') {
    return { type: 'system', subtype: 'status', engine: 'deepseek', kind: 'think', label: 'DeepSeek 正在分析任务', session_id: sessionId };
  }
  if (event.type === 'todo/write') {
    return {
      type: 'assistant',
      session_id: sessionId,
      message: { content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos: data.todos || [] } }] },
    };
  }
  if (event.type === 'tool/call') {
    return {
      type: 'assistant',
      session_id: sessionId,
      message: {
        content: [{
          type: 'tool_use',
          id: data.callId || null,
          name: normalizeToolName(data.name),
          input: parseArguments(data.arguments),
        }],
      },
    };
  }
  if (event.type === 'tool/result') {
    const block = data.message?.content?.[0] || {};
    const text = Array.isArray(block.content)
      ? block.content.filter((item) => item?.type === 'text').map((item) => item.text || '').join('\n')
      : '';
    return {
      type: 'user',
      session_id: sessionId,
      message: { content: [{ type: 'tool_result', tool_use_id: block.toolCallId || data.message?.source?.callId, content: text, is_error: !!block.isError }] },
    };
  }
  if (event.type === 'assistant/message') {
    // DSH 每个 step 结束时整条返回 content，思考过程在 reasoning 块里。
    // 只保留 text 会让「模型正在想」这段完全没有事件，前端只能显示静态的「正在分析任务」，
    // 看起来就像卡住了；这里把 reasoning 也转成统一事件流的 thinking 块。
    const content = Array.isArray(data.message?.content)
      ? data.message.content.flatMap((block) => {
        if (block?.type === 'text' && block.text) return [{ type: 'text', text: block.text }];
        if (block?.type === 'reasoning' && block.text) return [{ type: 'thinking', thinking: block.text }];
        return [];
      })
      : [];
    const usage = mapUsage(data.usage);
    if (!content.length && !usage) return null;
    return {
      type: 'assistant',
      session_id: sessionId,
      message: { id: data.message?.id || `${sessionId}:${event.seq || randomUUID()}`, content, ...(usage ? { usage } : {}) },
    };
  }
  return null;
}

function addUsage(total, usage) {
  if (!usage) return total;
  const next = total || { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  for (const key of Object.keys(next)) next[key] += Number(usage[key] || 0);
  return next;
}

function killProcessTree(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
    else child.kill('SIGKILL');
  } catch (_) {
    try { child.kill('SIGKILL'); } catch (_) {}
  }
}

function callDeepSeek(prompt, opts = {}) {
  const cwd = opts.cwd || process.cwd();
  const sessionId = opts.resumeSessionId || `msg-agent-${randomUUID()}`;
  const sessionRoot = opts.sessionRoot || dataPath('deepseek-harness', 'sessions');
  fs.mkdirSync(sessionRoot, { recursive: true });
  if (opts.provider && opts.provider.protocol !== 'openai-chat') {
    throw new Error('DeepSeek Harness 当前仅支持 OpenAI Chat Completions Provider');
  }

  const config = {
    prompt: String(prompt || ''),
    cwd,
    sessionId,
    resumeSessionId: opts.resumeSessionId || null,
    sessionRoot,
    harnessHome: opts.harnessHome || dataPath('deepseek-harness'),
    model: opts.model || DEFAULT_DEEPSEEK_MODEL,
    baseUrl: opts.provider?.baseUrl || null,
    apiKey: opts.provider?.apiKey || null,
    disableTools: opts.disableTools === true,
  };
  // DSH 的文件沙箱只能通过启动环境决定：SDK 的 DeepSeekHarnessConfig 没有权限字段，
  // 但 harness 自己读 DSH_PERMISSION_MODE，而 SDK 会把父进程环境透传给 dsh 运行时。
  // 不显式传就固定是 workspace-write，会话选“完全访问”也不会放开项目目录。
  const env = {
    ...process.env,
    MSG_AGENT_DEEPSEEK_CONFIG: JSON.stringify(config),
    DSH_PERMISSION_MODE: deepseekSandboxMode(opts.permissionMode),
  };
  const python = opts.python || runtimePythonPath();
  const spawnProcess = opts.spawn || spawn;

  return new Promise((resolve, reject) => {
    const child = spawnProcess(python, ['-u', '-c', BRIDGE_SCRIPT], {
      cwd,
      env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let buffer = '';
    let finalResult = null;
    let turnError = null;
    let streamText = '';
    let totalUsage = null;
    // 一轮任务会发多次模型请求，每次都带完整上下文。contextUsage 要取最后一次请求，
    // 取整轮累加会把环形占用算成实际值的几倍。
    let lastUsage = null;
    let stopped = null;
    let aborted = false;
    let steerReady = false;
    let hadToolActivity = false;
    const pendingSteers = new Map();
    let lastActivity = Date.now();
    const timeoutMs = opts.timeoutMs || ENGINE_DEFAULT_TIMEOUT_MS.DEEPSEEK;

    opts.onEvent?.({ type: 'system', subtype: 'init', engine: 'deepseek', session_id: sessionId });

    const timer = setInterval(() => {
      if (Date.now() - lastActivity < timeoutMs) return;
      cleanup();
      killProcessTree(child);
      reject(new Error(`DeepSeek Harness ${Math.round(timeoutMs / 1000)}s 无输出，判定卡死`));
    }, Math.min(timeoutMs, 15000));
    timer.unref?.();

    const cleanup = () => {
      clearInterval(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      steerReady = false;
      opts.onSteerReady?.(null);
      const error = new Error('DeepSeek Harness 当前不可接收新消息');
      for (const pending of pendingSteers.values()) pending.reject(error);
      pendingSteers.clear();
    };
    // 打断：立即 reject，不等 close。harness 的工具子进程可能继续持有继承来的 stdio 管道
    // (或自己 setsid 脱离进程组)，close 事件未必会到，干等会卡到 60 分钟无输出看门狗才解除。
    const onAbort = () => {
      aborted = true;
      cleanup();
      killProcessTree(child);
      reject(new Error('aborted'));
    };
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener('abort', onAbort, { once: true });

    const sendSteer = (text) => new Promise((resolveSteer, rejectSteer) => {
      if (!steerReady || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
        rejectSteer(new Error('DeepSeek Harness 当前不可接收新消息'));
        return;
      }
      const id = randomUUID();
      pendingSteers.set(id, { resolve: resolveSteer, reject: rejectSteer });
      child.stdin.write(`${JSON.stringify({ type: 'steer', id, prompt: String(text || '') })}\n`, (error) => {
        if (!error) return;
        const pending = pendingSteers.get(id);
        if (!pending) return;
        pendingSteers.delete(id);
        pending.reject(error);
      });
    });

    function consume(chunk) {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line.startsWith('{')) continue;
        let payload;
        try { payload = JSON.parse(line); } catch (_) { continue; }
        if (payload.type === 'ready') {
          if (!steerReady) {
            steerReady = true;
            opts.onSteerReady?.(sendSteer);
          }
          continue;
        }
        if (payload.type === 'steer_result') {
          const pending = pendingSteers.get(payload.id);
          if (!pending) continue;
          pendingSteers.delete(payload.id);
          if (payload.error) pending.reject(new Error(payload.error));
          else pending.resolve();
          continue;
        }
        if (payload.type === 'result') {
          finalResult = payload;
          continue;
        }
        if (payload.type === 'error') {
          stderr += `${payload.error || 'DeepSeek Harness 执行失败'}\n`;
          continue;
        }
        if (payload.type !== 'notification') continue;
        if (payload.params?.sessionId === sessionId && payload.params?.event?.type === 'turn/end') {
          const reason = payload.params.event.data?.reason;
          turnError = reason?.kind === ERROR_FINISH_REASON ? reason.error : null;
        }
        const mapped = deepseekToClaudeEvent(payload, sessionId);
        if (payload.params?.event?.type === 'tool/call') hadToolActivity = true;
        if (mapped?.type === 'assistant') {
          const text = (mapped.message?.content || []).filter((item) => item.type === 'text').map((item) => item.text || '').join('');
          if (payload.params?.sessionId === sessionId && text) streamText = text;
          const usage = mapped.message?.usage;
          if (usage) {
            totalUsage = addUsage(totalUsage, usage);
            lastUsage = usage;
          }
        }
        if (mapped) opts.onEvent?.(mapped);
        if (!stopped && opts.shouldStop && mapped) {
          try { stopped = opts.shouldStop(mapped); } catch (_) {}
          if (stopped) killProcessTree(child);
        }
      }
    }

    child.stdout.on('data', (chunk) => { lastActivity = Date.now(); stdout += chunk; consume(chunk.toString()); });
    child.stderr.on('data', (chunk) => { lastActivity = Date.now(); stderr += chunk; });
    child.on('error', (error) => { cleanup(); if (!aborted) reject(error); });
    child.on('close', (code) => {
      cleanup();
      if (aborted) return reject(new Error('aborted'));
      if (buffer.trim()) consume('\n');
      if (stopped) {
        return resolve({ result: streamText, raw: stdout, sessionId, isError: false, stopped, usage: totalUsage, contextUsage: lastUsage || totalUsage, contextWindow: DEFAULT_CONTEXT_WINDOW, modelUsage: null });
      }
      if (code !== 0 || !finalResult) {
        const error = new Error(`DeepSeek Harness 退出码 ${code}: ${(stderr || '未返回结果').trim().slice(-1000)}`);
        error.sessionId = sessionId;
        error.partialResult = streamText;
        error.hadToolActivity = hadToolActivity;
        return reject(error);
      }
      if (finalResult.finishReason === ERROR_FINISH_REASON) {
        const reason = turnError
          ? (typeof turnError === 'string' ? turnError : JSON.stringify(turnError))
          : stderr.trim() || '模型服务未返回错误详情';
        const error = new Error(`DeepSeek Harness 执行失败：${reason}`);
        error.sessionId = finalResult.sessionId || sessionId;
        error.partialResult = streamText;
        error.details = turnError;
        error.hadToolActivity = hadToolActivity;
        return reject(error);
      }
      resolve({
        result: finalResult.result || streamText,
        raw: stdout,
        sessionId: finalResult.sessionId || sessionId,
        isError: false,
        usage: totalUsage,
        contextUsage: lastUsage || totalUsage,
        contextWindow: DEFAULT_CONTEXT_WINDOW,
        modelUsage: null,
      });
    });
  });
}

module.exports = {
  BRIDGE_SCRIPT,
  DEFAULT_DEEPSEEK_MODEL,
  callDeepSeek,
  deepseekToClaudeEvent,
  mapUsage,
};
