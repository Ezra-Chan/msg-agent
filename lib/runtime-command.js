'use strict';

const { spawn } = require('child_process');

function run(command, args, timeoutMs = 15000, env = process.env, signal, onOutput) {
  if (signal?.aborted) return Promise.resolve({ ok: false, cancelled: true, stdout: '', stderr: '' });
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let stopping = false;
    const child = spawn(command, args, {
      env,
      windowsHide: true,
      shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(command),
      detached: process.platform !== 'win32',
    });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      resolve({ ...result, stdout, stderr });
    };
    const terminate = async () => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        await new Promise((done) => {
          const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
          killer.on('error', () => { child.kill(); done(); });
          killer.on('close', (code) => { if (code !== 0) child.kill(); done(); });
        });
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch (_error) { child.kill('SIGKILL'); }
      }
    };
    const stop = async (result) => {
      if (settled || stopping) return;
      stopping = true;
      await terminate();
      finish(result);
    };
    const cancel = () => stop({ ok: false, cancelled: true });
    const timer = setTimeout(() => stop({ ok: false, error: '运行超时' }), timeoutMs);
    child.stdout?.on('data', (chunk) => { stdout += chunk; onOutput?.(String(chunk)); });
    child.stderr?.on('data', (chunk) => { stderr += chunk; onOutput?.(String(chunk)); });
    child.on('error', (error) => { if (!stopping) finish({ ok: false, error: error.message }); });
    child.on('close', (code) => { if (!stopping) finish({ ok: code === 0, error: code === 0 ? null : `退出码 ${code}` }); });
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
  });
}

module.exports = { run };
