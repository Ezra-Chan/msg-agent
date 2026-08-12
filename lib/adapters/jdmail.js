'use strict';

const { execFile } = require('child_process');
const os = require('os');
const path = require('path');

function commandPath() {
  return process.env.MSG_AGENT_JDMAIL || path.join(os.homedir(), '.local', 'bin', 'jdmail');
}

function run(args, timeoutMs = 60000) {
  return new Promise((resolve) => {
    execFile(commandPath(), ['--json', ...args], { timeout: timeoutMs, env: process.env, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      try {
        resolve(JSON.parse(String(stdout || '').trim()));
      } catch (_) {
        resolve({ ok: false, error: (error && error.message) || 'jdmail 输出解析失败' });
      }
    });
  });
}

async function doctor(timeoutMs = 30000) {
  const result = await run(['doctor'], timeoutMs);
  return { ...result, ready: !!(result && result.ready), error: result && result.error };
}

async function login(timeoutMs = 120000) {
  const result = await run(['login', '-y'], timeoutMs);
  return { ...result, ok: !!(result && (result.ok || result.ready)) };
}

function send({ to, subject, body, confirm = true }, timeoutMs = 60000) {
  const args = ['send', '--to', to, '--subject', subject, '--body', body];
  if (confirm) args.push('--confirm');
  return run(args, timeoutMs);
}

module.exports = { commandPath, doctor, login, run, send };
