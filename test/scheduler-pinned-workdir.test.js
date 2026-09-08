'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createScheduler } = require('../lib/scheduler');

test('exactDir 只调度锁定目录且繁忙时排队', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-pinned-'));
  const mainDir = path.join(root, 'main');
  const pinnedDir = path.join(root, 'pinned');
  fs.mkdirSync(mainDir);
  fs.mkdirSync(pinnedDir);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const scheduler = createScheduler({ maxConcurrent: 2 });
  const project = { id: 'project-a', path: mainDir };
  const first = await scheduler.acquire(project, { exactDir: pinnedDir });
  assert.equal(first.dir, path.resolve(pinnedDir));

  let secondGranted = false;
  const secondPromise = scheduler.acquire(project, { exactDir: pinnedDir }).then((workspace) => {
    secondGranted = true;
    return workspace;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(secondGranted, false);

  first.release();
  const second = await secondPromise;
  assert.equal(second.dir, path.resolve(pinnedDir));
  second.release();
});

test('exactDir 不存在时明确失败而不是切换目录', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-pinned-missing-'));
  const mainDir = path.join(root, 'main');
  fs.mkdirSync(mainDir);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const scheduler = createScheduler({ maxConcurrent: 1 });
  await assert.rejects(
    scheduler.acquire({ id: 'project-a', path: mainDir }, { exactDir: path.join(root, 'missing') }),
    /指定工作目录不存在/,
  );
});
