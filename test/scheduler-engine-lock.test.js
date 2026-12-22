'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createScheduler } = require('../lib/scheduler');

function setup(context, maxConcurrent = 2) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-scheduler-engine-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return {
    scheduler: createScheduler({ maxConcurrent }),
    project: { id: 'project-a', path: directory },
    directory,
  };
}

test('不同引擎可同时进入同一目录，无需排队', { timeout: 2000 }, async (context) => {
  const { scheduler, project, directory } = setup(context);
  const claude = await scheduler.acquire(project, { exactDir: directory, engine: 'claude' });
  context.after(claude.release);

  let codexGranted = false;
  const codexPromise = scheduler.acquire(project, { exactDir: directory, engine: 'codex' }).then((lease) => {
    codexGranted = true;
    return lease;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(codexGranted, true);
  const codex = await codexPromise;
  context.after(codex.release);
  assert.equal(codex.dir, directory);
  assert.deepEqual(scheduler.status(), { running: 2, maxConcurrent: 2, busyDirs: [directory], waiting: 0 });
});

test('同一引擎进入同一目录仍需排队等待释放', { timeout: 2000 }, async (context) => {
  const { scheduler, project, directory } = setup(context);
  const first = await scheduler.acquire(project, { exactDir: directory, engine: 'claude' });
  context.after(first.release);

  let secondGranted = false;
  const secondPromise = scheduler.acquire(project, { exactDir: directory, engine: 'claude' }).then((lease) => {
    secondGranted = true;
    return lease;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(secondGranted, false);
  assert.equal(scheduler.status().waiting, 1);

  first.release();
  const second = await secondPromise;
  assert.equal(second.dir, directory);
  second.release();
});

test('需求工作区也按引擎隔离，不同引擎可并发进入同一目录', { timeout: 2000 }, async (context) => {
  const { scheduler, directory } = setup(context);
  const requirementProject = { id: 'project-a', path: directory, requirement: { id: 'requirement-a' } };
  const claude = await scheduler.acquire(requirementProject, { exactDir: directory, engine: 'claude' });
  context.after(claude.release);

  let codexGranted = false;
  const codexPromise = scheduler.acquire(requirementProject, { exactDir: directory, engine: 'codex' }).then((lease) => {
    codexGranted = true;
    return lease;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(codexGranted, true);
  const codex = await codexPromise;
  context.after(codex.release);
  assert.deepEqual(scheduler.status(), { running: 2, maxConcurrent: 2, busyDirs: [directory], waiting: 0 });

  let secondCodexGranted = false;
  const secondCodexPromise = scheduler.acquire(requirementProject, { exactDir: directory, engine: 'codex' }).then((lease) => {
    secondCodexGranted = true;
    return lease;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(secondCodexGranted, false);
  assert.equal(scheduler.status().waiting, 1);

  codex.release();
  const secondCodex = await secondCodexPromise;
  secondCodex.release();
});

test('目录级独占操作等待所有引擎结束，独占期间也阻止新引擎进入', { timeout: 2000 }, async (context) => {
  const { scheduler, project, directory } = setup(context);
  const claude = await scheduler.acquire(project, { exactDir: directory, engine: 'claude' });
  const codex = await scheduler.acquire(project, { exactDir: directory, engine: 'codex' });
  context.after(claude.release);
  context.after(codex.release);

  let exclusiveGranted = false;
  const exclusivePromise = scheduler.acquire(project, { exactDir: directory, exclusive: true }).then((lease) => {
    exclusiveGranted = true;
    return lease;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(exclusiveGranted, false);

  claude.release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(exclusiveGranted, false);

  codex.release();
  const exclusive = await exclusivePromise;
  assert.equal(exclusiveGranted, true);
  context.after(exclusive.release);

  let anotherClaudeGranted = false;
  const anotherClaudePromise = scheduler.acquire(project, { exactDir: directory, engine: 'claude' }).then((lease) => {
    anotherClaudeGranted = true;
    return lease;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(anotherClaudeGranted, false);

  exclusive.release();
  const anotherClaude = await anotherClaudePromise;
  anotherClaude.release();
});
