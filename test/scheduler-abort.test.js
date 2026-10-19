'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createScheduler } = require('../lib/scheduler');

function setup(context, maxConcurrent = 2) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-scheduler-abort-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return {
    scheduler: createScheduler({ maxConcurrent }),
    project: { id: 'project-a', path: directory },
    options: { exactDir: directory },
  };
}

test('已停止的任务不进入工作区队列', { timeout: 2000 }, async (context) => {
  const { scheduler, project, options } = setup(context);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(scheduler.acquire(project, { ...options, signal: controller.signal }), /aborted/);
  assert.deepEqual(scheduler.status(), { running: 0, maxConcurrent: 2, busyDirs: [], waiting: 0 });
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

for (const sameDirectory of [true, false]) {
  test(`${sameDirectory ? '同目录占用' : '全局并发已满'}时停止排队任务立即退出且不影响持有者`, { timeout: 2000 }, async (context) => {
    const { scheduler, project, options } = setup(context, sameDirectory ? 2 : 1);
    const first = await scheduler.acquire(project, options);
    context.after(first.release);
    const waitingDirectory = sameDirectory ? project.path : path.join(project.path, 'other');
    fs.mkdirSync(waitingDirectory, { recursive: true });
    const controller = new AbortController();
    const second = scheduler.acquire(project, { exactDir: waitingDirectory, signal: controller.signal });
    assert.equal(scheduler.status().waiting, 1);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 1);

    controller.abort();
    await assert.rejects(second, /aborted/);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    assert.deepEqual(scheduler.status(), {
      running: 1, maxConcurrent: sameDirectory ? 2 : 1, busyDirs: [project.path], waiting: 0,
    });

    const thirdPromise = scheduler.acquire(project, { exactDir: waitingDirectory });
    first.release();
    const third = await thirdPromise;
    assert.equal(third.dir, waitingDirectory);
    third.release();
    first.release();
    assert.equal(scheduler.status().running, 0);
    assert.equal(scheduler.status().waiting, 0);
  });
}

test('异步选择工作区期间停止任务不误分配目录或移除后续等待者', { timeout: 2000 }, async (context) => {
  const { scheduler, project, options } = setup(context);
  const controller = new AbortController();
  const cancelled = scheduler.acquire(project, { ...options, signal: controller.signal });
  controller.abort();
  const survivorPromise = scheduler.acquire(project, options);
  await assert.rejects(cancelled, /aborted/);
  const survivor = await survivorPromise;
  assert.deepEqual(scheduler.status(), { running: 1, maxConcurrent: 2, busyDirs: [project.path], waiting: 0 });
  survivor.release();
  assert.equal(scheduler.status().running, 0);
});

test('工作区已授予后移除排队取消监听，停止信号不提前释放目录锁', { timeout: 2000 }, async (context) => {
  const { scheduler, project, options } = setup(context);
  const controller = new AbortController();
  const first = await scheduler.acquire(project, { ...options, signal: controller.signal });
  context.after(first.release);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  controller.abort();
  assert.equal(scheduler.status().running, 1);
  const nextPromise = scheduler.acquire(project, options);
  assert.equal(scheduler.status().waiting, 1);
  first.release();
  const next = await nextPromise;
  next.release();
  assert.equal(scheduler.status().running, 0);
});
