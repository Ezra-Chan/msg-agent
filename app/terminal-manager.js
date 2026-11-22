'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const { ensureNodePtyHelperExecutable } = require('../scripts/prepare-node-pty');

ensureNodePtyHelperExecutable();
const pty = require('node-pty');

const MAX_INPUT_LENGTH = 64 * 1024;
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
const MAX_BUFFER_LENGTH = 256 * 1024;

function terminalSize(value, fallback, maximum) {
  const size = Number(value);
  return Number.isInteger(size) && size > 0 && size <= maximum ? size : fallback;
}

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

function terminalProcessGroups(rootPid) {
  if (process.platform === 'win32' || !rootPid) return [];

  const output = execFileSync('ps', ['-axo', 'pid=,ppid=,pgid='], { encoding: 'utf8' });
  const processes = output.trim().split('\n').map((line) => {
    const [pid, parentPid, processGroupId] = line.trim().split(/\s+/).map(Number);
    return { pid, parentPid, processGroupId };
  }).filter(({ pid, parentPid, processGroupId }) => pid && parentPid >= 0 && processGroupId);
  const processIds = new Set([rootPid]);

  let foundChild = true;
  while (foundChild) {
    foundChild = false;
    for (const child of processes) {
      if (processIds.has(child.pid) || !processIds.has(child.parentPid)) continue;
      processIds.add(child.pid);
      foundChild = true;
    }
  }

  const groups = new Set(processes
    .filter(({ pid }) => processIds.has(pid))
    .map(({ processGroupId }) => processGroupId));
  groups.delete(rootPid);
  return [...groups, rootPid];
}

function killTerminal(terminal, signal = 'SIGTERM') {
  if (!terminal) return;

  try {
    for (const processGroupId of terminalProcessGroups(terminal.pid)) {
      try { process.kill(-processGroupId, signal); } catch (_) {}
    }
  } catch (_) {}

  try {
    terminal.kill(signal);
  } catch (_) {
    try { process.kill(terminal.pid, signal); } catch (_) {}
  }
}

function createTerminalManager(options = {}) {
  const sessions = new Map();
  const senderDestroyedHandlers = new Map();
  const resolveShell = options.resolveShell || defaultShell;
  const spawnTerminal = options.spawnTerminal || pty.spawn;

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
      killTerminal(session.terminal, 'SIGKILL');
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

  function start(sender, id, cwd, dimensions = {}, terminalId = id) {
    if (!id || !cwd) return { ok: false, error: '无工作目录' };
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      return { ok: false, error: '工作目录不存在' };
    }

    const requestedDimensions = dimensions || {};
    const cols = terminalSize(requestedDimensions.cols, DEFAULT_COLS, 500);
    const rows = terminalSize(requestedDimensions.rows, DEFAULT_ROWS, 300);
    const sessionId = terminalId || id;
    const key = sessionKey(sender, sessionId);
    const existing = sessions.get(key);
    if (existing?.terminal && !existing.exited) {
      existing.sender = sender;
      existing.attached = true;
      existing.terminal.resize(cols, rows);
      trackSender(sender);
      return { ok: true, id: sessionId, conversationId: id, cwd: existing.cwd, shell: existing.shell, running: true, buffer: existing.buffer };
    }

    const shell = resolveShell();
    let terminal;
    try {
      terminal = spawnTerminal(shell, shellArgs(shell), {
        name: 'xterm-256color',
        cols,
        rows,
        cwd,
        env: {
          ...process.env,
          TERM: 'xterm-256color',
          COLORTERM: 'truecolor',
          FORCE_COLOR: '1',
        },
      });
    } catch (error) {
      return { ok: false, error: `终端启动失败：${error.message}` };
    }

    const session = { terminal, cwd, shell, sender, id: sessionId, conversationId: id, exited: false, attached: true, buffer: '', startedAt: Date.now() };
    sessions.set(key, session);
    trackSender(sender);

    const forward = (data) => {
      session.buffer += data;
      if (session.buffer.length > MAX_BUFFER_LENGTH) {
        session.buffer = session.buffer.slice(session.buffer.length - MAX_BUFFER_LENGTH);
      }
      if (session.attached) send(session.sender, 'workspace:terminal:data', { id: sessionId, conversationId: id, data });
    };
    terminal.onData(forward);
    terminal.onExit(({ exitCode, signal }) => {
      session.exited = true;
      if (sessions.get(key) === session) sessions.delete(key);
      untrackIdleSender(session.sender);
      if (session.attached) send(session.sender, 'workspace:terminal:exit', { id: sessionId, conversationId: id, code: exitCode, signal });
    });

    return { ok: true, id: sessionId, conversationId: id, cwd, shell, running: true, buffer: '' };
  }

  function write(sender, id, data) {
    const session = sessions.get(sessionKey(sender, id));
    if (!session?.terminal || session.exited) return { ok: false, error: '终端未启动' };
    const input = String(data || '');
    if (!input || input.length > MAX_INPUT_LENGTH) return { ok: false, error: '终端输入无效' };
    session.terminal.write(input);
    return { ok: true };
  }

  function resize(sender, id, cols, rows) {
    const session = sessions.get(sessionKey(sender, id));
    if (!session?.terminal || session.exited) return { ok: false, error: '终端未启动' };
    const nextCols = terminalSize(cols, 0, 500);
    const nextRows = terminalSize(rows, 0, 300);
    if (!nextCols || !nextRows) return { ok: false, error: '终端尺寸无效' };
    session.terminal.resize(nextCols, nextRows);
    return { ok: true };
  }

  function interrupt(sender, id) {
    const session = sessions.get(sessionKey(sender, id));
    if (!session) return { ok: false, error: '终端未启动' };
    session.terminal.write('\x03');
    return { ok: true };
  }

  function stop(sender, id) {
    const key = sessionKey(sender, id);
    const session = sessions.get(key);
    if (!session) return { ok: true };
    sessions.delete(key);
    killTerminal(session.terminal, 'SIGKILL');
    untrackIdleSender(sender);
    return { ok: true };
  }

  function stopConversation(sender, id) {
    for (const session of [...sessions.values()]) {
      if (session.sender === sender && session.conversationId === id) stop(sender, session.id);
    }
    return { ok: true };
  }

  function detach(sender, id) {
    const session = sessions.get(sessionKey(sender, id));
    if (!session) return { ok: true };
    session.attached = false;
    return { ok: true };
  }

  function list(sender) {
    const result = [];
    for (const session of sessions.values()) {
      if (session.sender !== sender || session.exited) continue;
      result.push({
        id: session.id,
        conversationId: session.conversationId,
        cwd: session.cwd,
        shell: session.shell,
        attached: !!session.attached,
        startedAt: session.startedAt,
      });
    }
    return result;
  }

  function destroy() {
    for (const session of sessions.values()) killTerminal(session.terminal, 'SIGKILL');
    sessions.clear();
    for (const sender of senderDestroyedHandlers.keys()) untrackSender(sender);
  }

  return { start, write, resize, interrupt, stop, stopConversation, detach, list, destroy,
    inUse: (ids) => [...sessions.values()].some((session) => !session.exited && ids.has(session.conversationId)) };
}

module.exports = { createTerminalManager };
