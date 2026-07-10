'use strict';
const { spawn } = require('child_process');

// 从 claude json 输出的 modelUsage 里取上下文窗口大小(取最大的一个模型窗口)。
// 结构形如 { "claude-...": { contextWindow: 200000, ... } }。取不到时回落 200000。
function extractContextWindow(parsed) {
  try {
    const mu = parsed && parsed.modelUsage;
    if (mu && typeof mu === 'object') {
      let max = 0;
      for (const k of Object.keys(mu)) {
        const cw = mu[k] && mu[k].contextWindow;
        if (typeof cw === 'number' && cw > max) max = cw;
      }
      if (max > 0) return max;
    }
  } catch (e) { /* 忽略，回落默认 */ }
  return 200000;
}

// 由 usage 计算本轮实际占用的上下文 token 数：
// 未缓存输入 + 命中缓存 + 新建缓存 之和 ≈ 模型这轮"看到"的整个上下文大小。
// 与 Claude Code 底部百分比算法一致。取不到返回 0。
function usageToContextTokens(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  const a = Number(usage.input_tokens) || 0;
  const b = Number(usage.cache_read_input_tokens) || 0;
  const c = Number(usage.cache_creation_input_tokens) || 0;
  return a + b + c;
}

// 调用 claude headless。返回 Promise<{ result, raw, sessionId, isError, usage, contextWindow }>
// opts: { cwd, jsonOutput, streamJson, onEvent, permissionMode, addDirs[], allowedTools[], disallowedTools[], timeoutMs, resumeSessionId, signal }
//   streamJson - true 时用 --output-format stream-json --verbose，逐行解析事件并通过 onEvent 实时上抛，
//                最后从 result 事件取 result/usage/session_id。用于实时进度展示。
//   onEvent    - (evt) => void，stream 模式下每解析到一行事件就回调(evt 为解析后的 JSON 对象)
//   resumeSessionId - 有则 --resume <id> 续接上次 subAgent 会话（智能续接）
//   signal          - AbortSignal，abort 时 SIGKILL 子进程并 reject（打断当前对话）
function callClaude(prompt, opts = {}) {
  const {
    cwd = process.cwd(),
    jsonOutput = false,
    streamJson = false,
    onEvent = null,
    permissionMode,           // 'plan' | 'acceptEdits' | 'bypassPermissions' | 'default'
    addDirs = [],
    allowedTools = [],
    disallowedTools = [],
    timeoutMs = 300000,
    resumeSessionId = null,
    signal = null,
    model = null,             // 指定模型(如 'opus'|'sonnet'|'haiku' 或完整模型名)，不传用 CLI 默认
    mcpConfig = null,         // 内联 MCP 配置 JSON 串(如给 subAgent 配 chrome-devtools 截图)
  } = opts;

  const args = ['-p', prompt];
  if (streamJson) args.push('--output-format', 'stream-json', '--verbose');
  else if (jsonOutput) args.push('--output-format', 'json');
  if (permissionMode) args.push('--permission-mode', permissionMode);
  if (resumeSessionId) args.push('--resume', resumeSessionId);
  if (model) args.push('--model', model);
  if (mcpConfig) { args.push('--mcp-config', mcpConfig); args.push('--strict-mcp-config'); }
  for (const d of addDirs) args.push('--add-dir', d);
  if (allowedTools.length) args.push('--allowedTools', ...allowedTools);
  if (disallowedTools.length) args.push('--disallowedTools', ...disallowedTools);

  return new Promise((resolve, reject) => {
    // 进入时若已被打断，直接抛
    if (signal && signal.aborted) {
      return reject(new Error('aborted'));
    }
    const child = spawn('claude', args, { cwd, env: process.env });
    let stdout = '';
    let stderr = '';
    let aborted = false;
    let streamBuf = '';         // stream 模式下按行切分的残余缓冲
    let finalEvent = null;      // stream 模式下的 result 事件
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`claude 调用超时 (${timeoutMs}ms)`));
    }, timeoutMs);

    // 打断：杀子进程并 reject（工作区锁由上层 finally 释放）
    const onAbort = () => {
      aborted = true;
      clearTimeout(timer);
      try { child.kill('SIGKILL'); } catch (e) {}
      reject(new Error('aborted'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => { if (signal) signal.removeEventListener('abort', onAbort); };

    // stream 模式：按行解析 JSONL，逐个事件上抛
    function consumeStream(chunk) {
      streamBuf += chunk;
      let idx;
      while ((idx = streamBuf.indexOf('\n')) >= 0) {
        const line = streamBuf.slice(0, idx).trim();
        streamBuf = streamBuf.slice(idx + 1);
        if (!line) continue;
        let evt;
        try { evt = JSON.parse(line); } catch (e) { continue; }
        if (evt.type === 'result') finalEvent = evt;
        if (onEvent) { try { onEvent(evt); } catch (e) {} }
      }
    }

    child.stdout.on('data', (d) => {
      stdout += d;
      if (streamJson) consumeStream(d.toString());
    });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); cleanup(); if (!aborted) reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      cleanup();
      if (aborted) return;
      if (code !== 0 && !stdout) {
        return reject(new Error(`claude 退出码 ${code}: ${stderr || '(无输出)'}`));
      }
      if (streamJson) {
        // 收尾残余缓冲
        if (streamBuf.trim()) consumeStream('\n');
        const f = finalEvent || {};
        return resolve({
          result: f.result,
          raw: stdout,
          sessionId: f.session_id,
          isError: !!f.is_error,
          usage: f.usage || null,
          contextWindow: extractContextWindow(f),
        });
      }
      if (jsonOutput) {
        try {
          const parsed = JSON.parse(stdout);
          resolve({
            result: parsed.result,
            raw: stdout,
            sessionId: parsed.session_id,
            isError: parsed.is_error,
            usage: parsed.usage || null,
            contextWindow: extractContextWindow(parsed),
          });
        } catch (e) {
          reject(new Error(`解析 claude JSON 输出失败: ${e.message}\n原始输出: ${stdout.slice(0, 500)}`));
        }
      } else {
        resolve({ result: stdout.trim(), raw: stdout, isError: code !== 0 });
      }
    });
  });
}

module.exports = { callClaude, usageToContextTokens };
