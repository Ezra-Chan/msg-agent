'use strict';

const fs = require('fs');
const { randomUUID } = require('crypto');
const { spawn } = require('child_process');
const { dataPath } = require('./paths');
const { runtimePythonPath } = require('./deepseek-runtime');

const DEFAULT_DEEPSEEK_MODEL = 'deepseek-v4-flash';
const DEFAULT_CONTEXT_WINDOW = 128000;

const BRIDGE_SCRIPT = String.raw`
import json
import os
import sys

from deepseek_harness import DeepSeekHarness, DeepSeekHarnessConfig

def emit(value):
    print(json.dumps(value, ensure_ascii=False, separators=(",", ":")), flush=True)

config = json.loads(os.environ.pop("MSG_AGENT_DEEPSEEK_CONFIG"))
try:
    harness_config = DeepSeekHarnessConfig(
        provider="deepseek-official",
        model=config["model"],
        cwd=config["cwd"],
        runtime_cwd=config["cwd"],
        session_root=config["sessionRoot"],
        base_url=config.get("baseUrl"),
        api_key=config.get("apiKey"),
    )
    with DeepSeekHarness(harness_config) as harness:
        result = harness.run(
            config["prompt"],
            session_id=config["sessionId"],
            on_notification=lambda item: emit({"type": "notification", "method": item.method, "params": item.payload}),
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
    const content = Array.isArray(data.message?.content)
      ? data.message.content.filter((block) => block?.type === 'text').map((block) => ({ type: 'text', text: block.text || '' }))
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
  const sessionRoot = dataPath('deepseek-harness', 'sessions');
  fs.mkdirSync(sessionRoot, { recursive: true });
  if (opts.provider && opts.provider.protocol !== 'openai-chat') {
    throw new Error('DeepSeek Harness 当前仅支持 OpenAI Chat Completions Provider');
  }

  const config = {
    prompt: String(prompt || ''),
    cwd,
    sessionId,
    sessionRoot,
    model: opts.model || DEFAULT_DEEPSEEK_MODEL,
    baseUrl: opts.provider?.baseUrl || null,
    apiKey: opts.provider?.apiKey || null,
  };
  const env = { ...process.env, MSG_AGENT_DEEPSEEK_CONFIG: JSON.stringify(config) };
  const python = runtimePythonPath();

  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-u', '-c', BRIDGE_SCRIPT], {
      cwd,
      env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let buffer = '';
    let finalResult = null;
    let streamText = '';
    let totalUsage = null;
    let stopped = null;
    let aborted = false;
    let lastActivity = Date.now();
    const timeoutMs = opts.timeoutMs || 30 * 60 * 1000;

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
      opts.onSteerReady?.(null);
    };
    const onAbort = () => {
      aborted = true;
      killProcessTree(child);
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    opts.onSteerReady?.(null);

    function consume(chunk) {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line.startsWith('{')) continue;
        let payload;
        try { payload = JSON.parse(line); } catch (_) { continue; }
        if (payload.type === 'result') {
          finalResult = payload;
          continue;
        }
        if (payload.type === 'error') {
          stderr += `${payload.error || 'DeepSeek Harness 执行失败'}\n`;
          continue;
        }
        if (payload.type !== 'notification') continue;
        const mapped = deepseekToClaudeEvent(payload, sessionId);
        if (mapped?.type === 'assistant') {
          const text = (mapped.message?.content || []).filter((item) => item.type === 'text').map((item) => item.text || '').join('');
          if (payload.params?.sessionId === sessionId && text) streamText = text;
          totalUsage = addUsage(totalUsage, mapped.message?.usage);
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
        return resolve({ result: streamText, raw: stdout, sessionId, isError: false, stopped, usage: totalUsage, contextUsage: totalUsage, contextWindow: DEFAULT_CONTEXT_WINDOW, modelUsage: null });
      }
      if (code !== 0 || !finalResult) {
        const error = new Error(`DeepSeek Harness 退出码 ${code}: ${(stderr || '未返回结果').trim().slice(-1000)}`);
        error.sessionId = sessionId;
        error.partialResult = streamText;
        return reject(error);
      }
      resolve({
        result: finalResult.result || streamText,
        raw: stdout,
        sessionId: finalResult.sessionId || sessionId,
        isError: finalResult.finishReason === 'error',
        usage: totalUsage,
        contextUsage: totalUsage,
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
