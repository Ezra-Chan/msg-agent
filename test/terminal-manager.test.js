'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createTerminalManager } = require('../app/terminal-manager');

function waitFor(predicate, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - startedAt > timeout) {
        clearInterval(timer);
        reject(new Error('等待终端输出超时'));
      }
    }, 20);
  });
}

function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (_) {
    return false;
  }
}

function terminalOutput(messages, id) {
  return messages
    .filter(({ payload }) => payload.id === id && payload.data)
    .map(({ payload }) => payload.data)
    .join('');
}

test('终端分离后继续运行并在重新挂载时回放输出', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-terminal-'));
  const messages = [];
  const sender = {
    id: 10,
    isDestroyed: () => false,
    send: (channel, payload) => messages.push({ channel, payload }),
  };
  let dataHandler;
  let exitHandler;
  const terminal = {
    write: (data) => dataHandler?.(data),
    resize: () => {},
    kill: () => exitHandler?.({ exitCode: 0, signal: 0 }),
    onData: (handler) => { dataHandler = handler; },
    onExit: (handler) => { exitHandler = handler; },
  };
  const manager = createTerminalManager({
    resolveShell: () => '/bin/sh',
    spawnTerminal: () => terminal,
  });
  t.after(() => {
    manager.destroy();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  assert.equal(manager.start(sender, 'conversation-detach', cwd).ok, true);
  assert.equal(manager.write(sender, 'conversation-detach', 'visible').ok, true);
  assert.match(terminalOutput(messages, 'conversation-detach'), /visible/);

  assert.equal(manager.detach(sender, 'conversation-detach').ok, true);
  assert.equal(manager.list(sender)[0].attached, false);
  const messageCount = messages.length;
  assert.equal(manager.write(sender, 'conversation-detach', 'hidden').ok, true);
  assert.equal(messages.length, messageCount);

  const resumed = manager.start(sender, 'conversation-detach', cwd);
  assert.equal(resumed.ok, true);
  assert.match(resumed.buffer, /visiblehidden/);
  assert.equal(manager.list(sender)[0].attached, true);
});

async function startBackgroundProcess(manager, sender, id, cwd, messages) {
  assert.equal(manager.start(sender, id, cwd).ok, true);
  assert.equal(manager.write(
    sender,
    id,
    'sh -c \'printf "__CHILD__%s\\n" "$$"; exec sleep 60\' &\n',
  ).ok, true);
  await waitFor(() => /__CHILD__\d+/.test(terminalOutput(messages, id)));
  return Number(terminalOutput(messages, id).match(/__CHILD__(\d+)/)?.[1]);
}

test('终端在工作目录启动并转发命令输出', async (t) => {
  if (process.platform === 'win32') return t.skip('Windows shell 行为单独由平台验证');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-terminal-'));
  const messages = [];
  const sender = {
    id: 7,
    isDestroyed: () => false,
    send: (channel, payload) => messages.push({ channel, payload }),
  };
  const manager = createTerminalManager({ resolveShell: () => '/bin/sh' });
  t.after(() => {
    manager.destroy();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  const started = manager.start(sender, 'conversation-1', cwd);
  assert.equal(started.ok, true);
  assert.equal(manager.write(sender, 'conversation-1', 'test -t 0 && test -t 1; printf "terminal-ready-%s-%s\\n" "$$" "$?"\n').ok, true);

  await waitFor(() => /terminal-ready-\d+-0/.test(terminalOutput(messages, 'conversation-1')));
  assert.equal(messages.some(({ channel, payload }) => (
    channel === 'workspace:terminal:data' && payload.id === 'conversation-1'
  )), true);
  assert.equal(manager.stop(sender, 'conversation-1').ok, true);
});

test('终端会话按渲染进程隔离', (t) => {
  if (process.platform === 'win32') return t.skip('Windows shell 行为单独由平台验证');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-terminal-'));
  const senderA = { id: 1, isDestroyed: () => false, send: () => {} };
  const senderB = { id: 2, isDestroyed: () => false, send: () => {} };
  const manager = createTerminalManager({ resolveShell: () => '/bin/sh' });
  t.after(() => {
    manager.destroy();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  assert.equal(manager.start(senderA, 'same-id', cwd).ok, true);
  assert.equal(manager.write(senderB, 'same-id', 'echo forbidden\n').ok, false);
});

test('同一会话可运行多个独立终端并分别关闭，会话清理会停止全部终端', async (t) => {
  if (process.platform === 'win32') return t.skip('Windows shell 行为单独由平台验证');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-terminal-'));
  const messages = [];
  const sender = { id: 11, isDestroyed: () => false, send: (channel, payload) => messages.push({ channel, payload }) };
  const manager = createTerminalManager({ resolveShell: () => '/bin/sh' });
  const ids = ['terminal-one', 'terminal-two'];
  t.after(() => {
    manager.destroy();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  for (const id of ids) {
    assert.equal(manager.start(sender, 'conversation-multi', cwd, {}, id).ok, true);
    assert.equal(manager.write(sender, id, 'printf "__PID__%s\\n" "$$"\n').ok, true);
  }
  await waitFor(() => ids.every((id) => /__PID__\d+/.test(terminalOutput(messages, id))));
  const pids = ids.map((id) => Number(terminalOutput(messages, id).match(/__PID__(\d+)/)?.[1]));
  assert.notEqual(pids[0], pids[1]);
  assert.deepEqual(new Set(manager.list(sender).map((session) => session.id)), new Set(ids));
  assert.ok(manager.list(sender).every((session) => session.conversationId === 'conversation-multi' && session.shell === '/bin/sh'));
  assert.equal(manager.inUse(new Set(['conversation-multi'])), true);

  assert.equal(manager.stop(sender, ids[0]).ok, true);
  await waitFor(() => !processExists(pids[0]));
  assert.equal(processExists(pids[1]), true);
  assert.deepEqual(manager.list(sender).map((session) => session.id), [ids[1]]);

  assert.equal(manager.stopConversation(sender, 'conversation-multi').ok, true);
  await waitFor(() => !processExists(pids[1]));
  assert.deepEqual(manager.list(sender), []);
  assert.equal(manager.inUse(new Set(['conversation-multi'])), false);
});

test('终端按界面尺寸启动并支持动态调整', async (t) => {
  if (process.platform === 'win32') return t.skip('Windows shell 行为单独由平台验证');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-terminal-'));
  const messages = [];
  const sender = {
    id: 7,
    isDestroyed: () => false,
    send: (channel, payload) => messages.push({ channel, payload }),
  };
  const manager = createTerminalManager({ resolveShell: () => '/bin/sh' });
  t.after(() => {
    manager.destroy();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  assert.equal(manager.start(sender, 'conversation-size', cwd, { cols: 101, rows: 37 }).ok, true);
  assert.equal(manager.write(sender, 'conversation-size', 'printf "__INITIAL__"; stty size\n').ok, true);
  await waitFor(() => /__INITIAL__37 101/.test(terminalOutput(messages, 'conversation-size')));

  assert.equal(manager.resize(sender, 'conversation-size', 88, 29).ok, true);
  assert.equal(manager.write(sender, 'conversation-size', 'printf "__RESIZED__"; stty size\n').ok, true);
  await waitFor(() => /__RESIZED__29 88/.test(terminalOutput(messages, 'conversation-size')));
  assert.equal(manager.resize(sender, 'conversation-size', 0, 29).ok, false);
});

test('停止终端时清理后台子进程', async (t) => {
  if (process.platform === 'win32') return t.skip('Windows shell 行为单独由平台验证');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-terminal-'));
  const messages = [];
  const sender = {
    id: 8,
    isDestroyed: () => false,
    send: (channel, payload) => messages.push({ channel, payload }),
  };
  const manager = createTerminalManager({ resolveShell: () => '/bin/sh' });
  let childPid;
  t.after(() => {
    manager.destroy();
    if (childPid && processExists(childPid)) process.kill(childPid, 'SIGKILL');
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  childPid = await startBackgroundProcess(manager, sender, 'conversation-stop', cwd, messages);
  assert.equal(processExists(childPid), true);

  assert.equal(manager.stop(sender, 'conversation-stop').ok, true);
  await waitFor(() => !processExists(childPid));
});

test('销毁终端管理器时清理后台子进程', async (t) => {
  if (process.platform === 'win32') return t.skip('Windows shell 行为单独由平台验证');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-terminal-'));
  const messages = [];
  const sender = {
    id: 9,
    isDestroyed: () => false,
    send: (channel, payload) => messages.push({ channel, payload }),
  };
  const manager = createTerminalManager({ resolveShell: () => '/bin/sh' });
  let childPid;
  t.after(() => {
    manager.destroy();
    if (childPid && processExists(childPid)) process.kill(childPid, 'SIGKILL');
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  childPid = await startBackgroundProcess(manager, sender, 'conversation-destroy', cwd, messages);
  assert.equal(processExists(childPid), true);

  manager.destroy();
  await waitFor(() => !processExists(childPid));
});

test('渲染进程销毁时停止其全部终端会话', async (t) => {
  if (process.platform === 'win32') return t.skip('Windows shell 行为单独由平台验证');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-terminal-'));
  const sender = new EventEmitter();
  const messages = [];
  let destroyed = false;
  sender.id = 3;
  sender.isDestroyed = () => destroyed;
  sender.send = (channel, payload) => messages.push({ channel, payload });
  const manager = createTerminalManager({ resolveShell: () => '/bin/sh' });
  t.after(() => {
    manager.destroy();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  assert.equal(manager.start(sender, 'conversation-1', cwd).ok, true);
  assert.equal(manager.start(sender, 'conversation-2', cwd).ok, true);
  assert.equal(manager.write(sender, 'conversation-1', 'printf "__PID__%s\\n" "$$"\n').ok, true);
  assert.equal(manager.write(sender, 'conversation-2', 'printf "__PID__%s\\n" "$$"\n').ok, true);
  await waitFor(() => ['conversation-1', 'conversation-2']
    .every((id) => /__PID__\d+/.test(terminalOutput(messages, id))));
  const pids = ['conversation-1', 'conversation-2']
    .map((id) => Number(terminalOutput(messages, id).match(/__PID__(\d+)/)?.[1]));
  assert.equal(pids.every(processExists), true);

  destroyed = true;
  sender.emit('destroyed');

  assert.equal(manager.write(sender, 'conversation-1', 'echo leaked\n').ok, false);
  assert.equal(manager.write(sender, 'conversation-2', 'echo leaked\n').ok, false);
  assert.equal(sender.listenerCount('destroyed'), 0);
  await waitFor(() => pids.every((pid) => !processExists(pid)));
});
