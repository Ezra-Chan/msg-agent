'use strict';

const { spawn } = require('child_process');
const fs = require('fs');

const MAX_INPUT_LENGTH = 64 * 1024;

function defaultShell() {
  if (process.platform === 'win32') return process.env.COMSPEC || 'cmd.exe';
  return process.env.SHELL || '/bin/zsh';
}

function shellArgs(shell) {
  if (process.platform === 'win32') return [];
  return ['-i'];
}

function sessionKey(sender, id) {
  return `${sender.id}:${id}`;
}

function send(sender, channel, payload) {
  if (!sender || sender.isDestroyed?.()) return;
  sender.send(channel, payload);
}

function killProcessTree(child, signal = 'SIGTERM') {
  if (!child || child.killed) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    } else {
      process.kill(-child.pid, signal);
    }
  } catch (_) {
    try { child.kill(signal); } catch (_) {}
  }
}

function createTerminalManager(options = {}) {
  const sessions = new Map();
  const senderDestroyedHandlers = new Map();
  const resolveShell = options.resolveShell || defaultShell;

  function untrackSender(sender) {
    const handler = senderDestroyedHandlers.get(sender);
    if (!handler) return;
    sender.removeListener?.('destroyed', handler);
    senderDestroyedHandlers.delete(sender);
  }

  function stopSender(sender) {
    for (const [key, session] of sessions) {
      if (session.sender !== sender) continue;
      sessions.delete(key);
      killProcessTree(session.child, 'SIGKILL');
    }
    untrackSender(sender);
  }

  function trackSender(sender) {
    if (!sender?.once || senderDestroyedHandlers.has(sender)) return;
    const handler = () => stopSender(sender);
    senderDestroyedHandlers.set(sender, handler);
    sender.once('destroyed', handler);
  }

  function untrackIdleSender(sender) {
    if ([...sessions.values()].some((session) => session.sender === sender)) return;
    untrackSender(sender);
  }

  function start(sender, id, cwd) {
    if (!id || !cwd) return { ok: false, error: '无工作目录' };
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      return { ok: false, error: '工作目录不存在' };
    }

    const key = sessionKey(sender, id);
    const existing = sessions.get(key);
    if (existing?.child && existing.child.exitCode === null) {
      return { ok: true, cwd: existing.cwd, shell: existing.shell, running: true };
    }

    const shell = resolveShell();
    let child;
    try {
      child = spawn(shell, shellArgs(shell), {
        cwd,
        detached: process.platform !== 'win32',
        env: {
          ...process.env,
          TERM: 'xterm-256color',
          COLORTERM: 'truecolor',
          FORCE_COLOR: '1',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      return { ok: false, error: `终端启动失败：${error.message}` };
    }

    const session = { child, cwd, shell, sender, id };
    sessions.set(key, session);
    trackSender(sender);

    const forward = (data) => send(sender, 'workspace:terminal:data', {
      id,
      data: data.toString('utf8'),
    });
    child.stdout.on('data', forward);
    child.stderr.on('data', forward);
    child.once('error', (error) => {
      send(sender, 'workspace:terminal:data', { id, data: `\r\n终端错误：${error.message}\r\n` });
    });
    child.once('exit', (code, signal) => {
      if (sessions.get(key) === session) sessions.delete(key);
      untrackIdleSender(sender);
      send(sender, 'workspace:terminal:exit', { id, code, signal });
    });

    return { ok: true, cwd, shell, running: true };
  }

  function write(sender, id, data) {
    const session = sessions.get(sessionKey(sender, id));
    if (!session?.child?.stdin?.writable) return { ok: false, error: '终端未启动' };
    const input = String(data || '');
    if (!input || input.length > MAX_INPUT_LENGTH) return { ok: false, error: '终端输入无效' };
    session.child.stdin.write(input);
    return { ok: true };
  }

  function interrupt(sender, id) {
    const session = sessions.get(sessionKey(sender, id));
    if (!session) return { ok: false, error: '终端未启动' };
    killProcessTree(session.child, 'SIGINT');
    return { ok: true };
  }

  function stop(sender, id) {
    const key = sessionKey(sender, id);
    const session = sessions.get(key);
    if (!session) return { ok: true };
    sessions.delete(key);
    killProcessTree(session.child, 'SIGKILL');
    untrackIdleSender(sender);
    return { ok: true };
  }

  function destroy() {
    for (const session of sessions.values()) killProcessTree(session.child, 'SIGKILL');
    sessions.clear();
    for (const sender of senderDestroyedHandlers.keys()) untrackSender(sender);
  }

  return { start, write, interrupt, stop, destroy };
}

module.exports = { createTerminalManager };
