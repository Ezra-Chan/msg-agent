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
  assert.equal(manager.write(sender, 'conversation-1', 'printf "terminal-ready\\n"\n').ok, true);

  await waitFor(() => messages.some(({ payload }) => payload.data?.includes('terminal-ready')));
  assert.equal(messages.find(({ payload }) => payload.data?.includes('terminal-ready')).channel, 'workspace:terminal:data');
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
  await waitFor(() => messages.filter(({ payload }) => payload.data?.includes('__PID__')).length === 2);
  const pids = messages
    .filter(({ payload }) => payload.data?.includes('__PID__'))
    .map(({ payload }) => Number(payload.data.match(/__PID__(\d+)/)?.[1]));
  assert.equal(pids.every(processExists), true);

  destroyed = true;
  sender.emit('destroyed');

  assert.equal(manager.write(sender, 'conversation-1', 'echo leaked\n').ok, false);
  assert.equal(manager.write(sender, 'conversation-2', 'echo leaked\n').ok, false);
  assert.equal(sender.listenerCount('destroyed'), 0);
  await waitFor(() => pids.every((pid) => !processExists(pid)));
});
