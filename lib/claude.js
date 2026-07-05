'use strict';
const { spawn } = require('child_process');

// 调用 claude headless。返回 Promise<{ result, raw, sessionId, isError }>
// opts: { cwd, jsonOutput, permissionMode, addDirs[], allowedTools[], disallowedTools[], timeoutMs }
function callClaude(prompt, opts = {}) {
  const {
    cwd = process.cwd(),
    jsonOutput = false,
    permissionMode,           // 'plan' | 'acceptEdits' | 'bypassPermissions' | 'default'
    addDirs = [],
    allowedTools = [],
    disallowedTools = [],
    timeoutMs = 300000,
  } = opts;

  const args = ['-p', prompt];
  if (jsonOutput) args.push('--output-format', 'json');
  if (permissionMode) args.push('--permission-mode', permissionMode);
  for (const d of addDirs) args.push('--add-dir', d);
  if (allowedTools.length) args.push('--allowedTools', ...allowedTools);
  if (disallowedTools.length) args.push('--disallowedTools', ...disallowedTools);

  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, { cwd, env: process.env });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`claude 调用超时 (${timeoutMs}ms)`));
    }, timeoutMs);

    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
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
