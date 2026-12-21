'use strict';
const { spawn } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { applyClaudeProviderEnv } = require('./provider-runtime');
const { DEFAULT_PERMISSION_MODE } = require('./permissions');
const { ENGINE_DEFAULT_TIMEOUT_MS } = require('./engine-timeouts');

function resolveClaude() {
  const home = os.homedir();
  const executable = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const candidates = [
    process.env.CLAUDE_BIN,
    path.join(home, '.local', 'bin', executable),
    path.join(home, '.volta', 'bin', executable),
    process.platform === 'win32' ? null : '/opt/homebrew/bin/claude',
    process.platform === 'win32' ? null : '/usr/local/bin/claude',
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      fs.accessSync(candidate, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
      return candidate;
    } catch (_) {}
  }
  return executable;
}

const CLAUDE = resolveClaude();

function buildClaudeEnv(baseEnv = process.env, claudeBin = CLAUDE) {
  const env = { ...baseEnv };
  env.CLAUDE_NOTIFIER_DISABLE = '1';
  if (!path.isAbsolute(claudeBin)) return env;
  const binDir = path.dirname(claudeBin);
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
  const pathEntries = String(env[pathKey] || '').split(path.delimiter).filter(Boolean);
  if (!pathEntries.includes(binDir)) env[pathKey] = [binDir, ...pathEntries].join(path.delimiter);
  env.CLAUDE_BIN = claudeBin;
  return env;
}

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

// 从 modelUsage 兜底算上下文 token：/compact 等命令顶层 usage 全 0，真实用量在 modelUsage[模型] 里
// (字段名是驼峰:inputTokens/cacheReadInputTokens/cacheCreationInputTokens)。取各模型之和的最大项。
function modelUsageToContextTokens(modelUsage) {
  if (!modelUsage || typeof modelUsage !== 'object') return 0;
  let max = 0;
  for (const k of Object.keys(modelUsage)) {
    const m = modelUsage[k] || {};
    const t = (Number(m.inputTokens) || 0) + (Number(m.cacheReadInputTokens) || 0) + (Number(m.cacheCreationInputTokens) || 0);
    if (t > max) max = t;
  }
  return max;
}

// 调用 Claude 风格的 headless CLI。CodeBuddy 与 Claude Code 的事件格式和参数基本一致，
// 通过 profile 注入可执行文件、环境变量、默认超时、推理强度映射和 JSON 输出解析。
// 返回 Promise<{ result, raw, sessionId, isError, usage, contextWindow, stopped? }>
// opts: { cwd, jsonOutput, streamJson, onEvent, shouldStop, permissionMode, addDirs[], allowedTools[], disallowedTools[], timeoutMs, resumeSessionId, signal }
//   streamJson - true 时用 --output-format stream-json --verbose，逐行解析事件并通过 onEvent 实时上抛，
//                最后从 result 事件取 result/usage/session_id。用于实时进度展示。
//   onEvent    - (evt) => void，stream 模式下每解析到一行事件就回调(evt 为解析后的 JSON 对象)
//   shouldStop - (evt) => reason|null，stream 模式下每个事件后调用；返回非空原因则主动 SIGKILL 当前轮，
//                但按"优雅停止"收尾——resolve 出 { stopped: 原因, sessionId, usage, ... }(用被杀前捕获的最新值)，
//                供上层压缩后 --resume 续跑。区别于外部 signal 的 reject(那是用户主动打断，直接抛错)。
//   resumeSessionId - 有则 --resume <id> 续接上次 subAgent 会话（智能续接）
//   signal          - AbortSignal，abort 时 SIGKILL 子进程并 reject（打断当前对话）
function callClaudeLike(prompt, opts = {}, profile = {}) {
  const {
    cwd = process.cwd(),
    jsonOutput = false,
    streamJson = false,
    onEvent = null,
    shouldStop = null,        // (evt) => reason|null，stream 模式下每个事件后调用；返回非空原因则主动中止当前轮，
                              //          但按"优雅停止"收尾(resolve 带 stopped=原因)，供上层压缩后续跑，区别于外部 signal 的 reject
    permissionMode = DEFAULT_PERMISSION_MODE, // 'plan' | 'acceptEdits' | 'bypassPermissions'
    addDirs = [],
    allowedTools = [],
    disallowedTools = [],
    timeoutMs = null,
    resumeSessionId = null,
    forkSession = false,      // 配合 resume：--fork-session 续接时创建新 session_id，不覆写原会话(压缩分叉用)
    signal = null,
    model = null,             // 指定模型(如 'opus'|'sonnet'|'haiku' 或完整模型名)，不传用 CLI 默认
    effort = null,            // 推理强度(low/medium/high/xhigh/max)，不传用 CLI 默认
    mcpConfig = null,         // 内联 MCP 配置 JSON 串(如给 subAgent 配 chrome-devtools 截图)
    onSteerReady = null,
    subscribeUpstreamError = null,
  } = opts;

  const engineLabel = profile.label || 'claude';
  const effectiveTimeoutMs = timeoutMs || profile.defaultTimeoutMs || ENGINE_DEFAULT_TIMEOUT_MS.CLAUDE;
  const resolveBin = profile.resolveBin || resolveClaude;
  const formatEffort = profile.formatEffort || ((value) => value);
  const parseJsonOutput = profile.parseJsonOutput || ((value) => value);

  const steerable = streamJson && typeof onSteerReady === 'function';
  const args = steerable ? ['-p'] : ['-p', prompt];
  if (streamJson) {
    if (steerable) args.push('--input-format', 'stream-json');
    args.push('--output-format', 'stream-json', '--verbose');
  }
  else if (jsonOutput) args.push('--output-format', 'json');
  args.push('--setting-sources', '');
  if (permissionMode === 'bypassPermissions') args.push('--dangerously-skip-permissions');
  else if (permissionMode) args.push('--permission-mode', permissionMode);
  if (resumeSessionId) args.push('--resume', resumeSessionId);
  if (forkSession) args.push('--fork-session');
  if (model) args.push('--model', model);
  const formattedEffort = effort ? formatEffort(effort) : null;
  if (formattedEffort) args.push('--effort', formattedEffort);
  if (mcpConfig) { args.push('--mcp-config', mcpConfig); }
  // 始终隔离用户全局 MCP：subAgent 只用 mcpConfig 里显式声明的 server(没传就一个都不挂)。
  // 否则全局 6 个 server 的工具定义全量注入，白吃约 19k 起点 token。
  args.push('--strict-mcp-config');
  for (const d of addDirs) args.push('--add-dir', d);
  if (allowedTools.length) args.push('--allowedTools', ...allowedTools);
  if (disallowedTools.length) args.push('--disallowedTools', ...disallowedTools);

  return new Promise((resolve, reject) => {
    // 进入时若已被打断，直接抛
    if (signal && signal.aborted) {
      return reject(new Error('aborted'));
    }
    const engineBin = resolveBin();
    const env = profile.buildEnv
      ? profile.buildEnv(process.env, engineBin, opts)
      : applyClaudeProviderEnv(buildClaudeEnv(process.env, engineBin), opts.provider, opts.provider && opts.provider.apiKey);
    const child = spawn(engineBin, args, {
      cwd,
      env,
    });
    const writeUserMessage = (text) => {
      if (!steerable || child.stdin.destroyed || child.stdin.writableEnded) throw new Error(`${engineLabel} 当前不可接收新消息`);
      child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: String(text || '') } }) + '\n');
    };
    if (steerable) {
      writeUserMessage(prompt);
      onSteerReady(writeUserMessage);
    } else {
      // headless 不喂 stdin：立刻关闭，免得 claude 等 3s stdin 才继续(并可能以非 0 退出)
      try { child.stdin.end(); } catch (_) {}
    }
    let stdout = '';
    let stderr = '';
    let aborted = false;
    let streamBuf = '';         // stream 模式下按行切分的残余缓冲
    let finalEvent = null;      // stream 模式下的 result 事件
    let stopReason = null;      // shouldStop 触发的原因：非 null 时 close 走"优雅停止"分支
    let lastSessionId = null;   // 流式过程中捕获的最新 session_id（早停时没有 result 事件，靠它续接）
    let lastUsage = null;       // 最新 assistant 轮的 usage（早停时用它估上下文占用）
    let streamText = '';        // 累积 assistant 文本块（早停时作为 result 返回，供上层拼接/检测截断尾巴）
    // 空闲看门狗：timeoutMs 不再是"墙钟上限"，而是"多久【无任何输出】判定卡死"。
    // 只要子进程还在产出(stdout 有数据→刷新 lastActivity)，正常执行的长任务就不会被中断；
    // 只有长时间彻底静默(真卡死)才 SIGKILL。巡检间隔取 timeoutMs 与 15s 的较小值，兼顾短任务粒度。
    let lastActivity = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - lastActivity < effectiveTimeoutMs) return;
      clearInterval(timer);
      child.kill('SIGKILL');
      reject(new Error(`${engineLabel} ${Math.round(effectiveTimeoutMs / 1000)}s 无输出，判定卡死`));
    }, Math.min(effectiveTimeoutMs, 15000));
    timer.unref && timer.unref();

    // 打断：杀子进程并 reject（工作区锁由上层 finally 释放）
    const onAbort = () => {
      aborted = true;
      clearInterval(timer);
      try { child.kill('SIGKILL'); } catch (e) {}
      reject(new Error('aborted'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const unsubscribeUpstreamError = subscribeUpstreamError?.((error) => {
      if (aborted) return;
      clearInterval(timer);
      try { child.kill('SIGKILL'); } catch (_) {}
      reject(error);
    });
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
      unsubscribeUpstreamError?.();
      if (steerable) try { onSteerReady(null); } catch (_) {}
    };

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
        if (evt.type === 'result') {
          finalEvent = evt;
          if (steerable) {
            try { child.stdin.end(); } catch (_) {}
            try { onSteerReady(null); } catch (_) {}
          }
        }
        // 早停兜底：持续捕获最新 session_id / usage / assistant 文本，被 shouldStop 杀掉时(无 result 事件)靠这些收尾
        if (evt.session_id) lastSessionId = evt.session_id;
        if (evt.type === 'assistant' && evt.message) {
          if (evt.message.usage) lastUsage = evt.message.usage;
          const blocks = Array.isArray(evt.message.content) ? evt.message.content : [];
          for (const b of blocks) if (b && b.type === 'text' && b.text) streamText += b.text;
        }
        if (onEvent) { try { onEvent(evt); } catch (e) {} }
        // 主动停止探测：返回非空原因即刻 SIGKILL，close 走"优雅停止"分支(resolve 而非 reject)
        if (!stopReason && shouldStop) {
          let r = null;
          try { r = shouldStop(evt); } catch (e) {}
          if (r) {
            stopReason = r;
            try { child.kill('SIGKILL'); } catch (e) {}
          }
        }
      }
    }

    child.stdout.on('data', (d) => {
      lastActivity = Date.now();   // 有输出即刷新心跳，正常执行的长任务不会被空闲看门狗中断
      stdout += d;
      if (streamJson) consumeStream(d.toString());
    });
    child.stderr.on('data', (d) => { lastActivity = Date.now(); stderr += d; });
    child.on('error', (e) => { clearInterval(timer); cleanup(); if (!aborted) reject(e); });
    child.on('close', (code) => {
      clearInterval(timer);
      cleanup();
      if (aborted) return;
      // 主动优雅停止(shouldStop 触发)：子进程已被 SIGKILL，没有 result 事件，用流式过程中捕获的最新值收尾。
      // resolve 而非 reject，让上层拿到 stopped 原因 + 已积累的 session/文本/usage，据此压缩后续跑。
      if (stopReason) {
        if (streamJson && streamBuf.trim()) consumeStream('\n');
        return resolve({
          result: streamText,
          raw: stdout,
          sessionId: (finalEvent && finalEvent.session_id) || lastSessionId,
          isError: false,
          stopped: stopReason,
          usage: (finalEvent && finalEvent.usage) || lastUsage || null,
          contextUsage: lastUsage || (finalEvent && finalEvent.usage) || null,
          modelUsage: (finalEvent && finalEvent.modelUsage) || null,
          contextWindow: extractContextWindow(finalEvent || {}),
        });
      }
      const errText0 = (stderr || '').trim();
      // resume 到不存在/跨目录的 session：claude 打印 "No conversation found" 到 stderr，
      // 退出码可能是 0 也可能非 0——统一给友好提示(不被下面的通用退出码分支吞掉)。
      if (!stdout.trim() && /no conversation found/i.test(errText0)) {
        return reject(new Error('找不到可续接的会话(可能已过期，或该会话在别的目录建立)'));
      }
      if (code !== 0 && !stdout) {
        return reject(new Error(`${engineLabel} 退出码 ${code}: ${stderr || '(无输出)'}`));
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
          // 上下文占用快照:取最后一条 assistant 事件的 usage(模型最后一次看到的上下文大小),
          // 而非 result 事件的 usage(那是全程累计,多次工具往返把 cache_read 叠加到几十上百万)。
          contextUsage: lastUsage || f.usage || null,
          modelUsage: f.modelUsage || null,
          contextWindow: extractContextWindow(f),
        });
      }
      if (jsonOutput) {
        // 走到这里若 stdout 仍为空，多半是 stderr 里另有错误(No conversation found 已在上面拦截)
        const errText = (stderr || '').trim();
        if (!stdout.trim()) {
          return reject(new Error(errText || `${engineLabel} 无输出`));
        }
        try {
          const parsed = parseJsonOutput(JSON.parse(stdout));
          resolve({
            result: parsed.result,
            raw: stdout,
            sessionId: parsed.session_id,
            isError: parsed.is_error,
            usage: parsed.usage || null,
            contextUsage: parsed.usage || null,
            modelUsage: parsed.modelUsage || null,
            contextWindow: extractContextWindow(parsed),
          });
        } catch (e) {
          reject(new Error(`解析 ${engineLabel} JSON 输出失败: ${e.message}\n${errText ? 'stderr: ' + errText.slice(0, 200) + '\n' : ''}原始输出: ${stdout.slice(0, 300)}`));
        }
      } else {
        resolve({ result: stdout.trim(), raw: stdout, isError: code !== 0 });
      }
    });
  });
}

function callClaude(prompt, opts = {}) {
  return callClaudeLike(prompt, opts, {
    label: 'claude',
    defaultTimeoutMs: ENGINE_DEFAULT_TIMEOUT_MS.CLAUDE,
    resolveBin: resolveClaude,
    buildEnv: (env, bin, callOpts) => applyClaudeProviderEnv(
      buildClaudeEnv(env, bin),
      callOpts.provider,
      callOpts.provider && callOpts.provider.apiKey,
    ),
  });
}

module.exports = {
  callClaude,
  callClaudeLike,
  usageToContextTokens,
  modelUsageToContextTokens,
  CLAUDE,
  resolveClaude,
  buildClaudeEnv,
};
