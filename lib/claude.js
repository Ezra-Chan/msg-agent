'use strict';
const { spawn } = require('child_process');

// 调用 claude headless。返回 Promise<{ result, raw, sessionId, isError }>
// opts: { cwd, jsonOutput, permissionMode, addDirs[], allowedTools[], disallowedTools[], timeoutMs, resumeSessionId, signal }
//   resumeSessionId - 有则 --resume <id> 续接上次 subAgent 会话（智能续接）
//   signal          - AbortSignal，abort 时 SIGKILL 子进程并 reject（打断当前对话）
function callClaude(prompt, opts = {}) {
  const {
    cwd = process.cwd(),
    jsonOutput = false,
    permissionMode,           // 'plan' | 'acceptEdits' | 'bypassPermissions' | 'default'
    addDirs = [],
    allowedTools = [],
    disallowedTools = [],
    timeoutMs = 300000,
    resumeSessionId = null,
    signal = null,
  } = opts;

  const args = ['-p', prompt];
  if (jsonOutput) args.push('--output-format', 'json');
  if (permissionMode) args.push('--permission-mode', permissionMode);
  if (resumeSessionId) args.push('--resume', resumeSessionId);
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

    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); cleanup(); if (!aborted) reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      cleanup();
      if (aborted) return;
      if (code !== 0 && !stdout) {
        return reject(new Error(`claude 退出码 ${code}: ${stderr || '(无输出)'}`));
      }
      if (jsonOutput) {
        try {
          const parsed = JSON.parse(stdout);
          resolve({
            result: parsed.result,
            raw: stdout,
            sessionId: parsed.session_id,
            isError: parsed.is_error,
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

module.exports = { callClaude };
