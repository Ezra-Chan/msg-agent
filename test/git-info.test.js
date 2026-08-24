'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { gitFileDiff, gitInfo } = require('../lib/git-info');

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

function createRepository() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-git-info-'));
  git(root, 'init', '-q');
  git(root, 'config', 'user.name', 'Msg Agent Test');
  git(root, 'config', 'user.email', 'test@example.com');
  fs.writeFileSync(path.join(root, 'sample.txt'), 'first\nsecond\n');
  git(root, 'add', 'sample.txt');
  git(root, 'commit', '-qm', 'initial');
  return root;
}

test('文件差异合并展示暂存区和工作区的最终结果', async (t) => {
  const root = createRepository();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(root, 'sample.txt'), 'first staged\nsecond\n');
  git(root, 'add', 'sample.txt');
  fs.writeFileSync(path.join(root, 'sample.txt'), 'first staged\nsecond working\n');

  const diff = await gitFileDiff(root, 'sample.txt');
  assert.match(diff, /^@@/m);
  assert.match(diff, /-first/);
  assert.match(diff, /\+first staged/);
  assert.match(diff, /-second/);
  assert.match(diff, /\+second working/);
  assert.equal((diff.match(/^diff --git/gm) || []).length, 1);
});

test('改动列表包含未跟踪文件且差异展示为新增', async (t) => {
  const root = createRepository();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'added.txt'), 'new line\n');

  const info = await gitInfo(root);
  const diff = await gitFileDiff(root, 'added.txt');
  assert.deepEqual(info.files.find((file) => file.path === 'added.txt'), {
    path: 'added.txt', status: 'A', added: 0, deleted: 0,
  });
  assert.match(diff, /\+new line/);
});

test('重命名文件保留旧路径并展示真实修改前后差异', async (t) => {
  const root = createRepository();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, 'mv', 'sample.txt', 'renamed.txt');
  fs.appendFileSync(path.join(root, 'renamed.txt'), 'third\n');

  const info = await gitInfo(root);
  const renamed = info.files.find((file) => file.path === 'renamed.txt');
  const diff = await gitFileDiff(root, renamed.path, renamed.oldPath);

  assert.deepEqual(renamed, {
    path: 'renamed.txt', oldPath: 'sample.txt', status: 'R', added: 1, deleted: 0,
  });
  assert.match(diff, /^rename from sample\.txt$/m);
  assert.match(diff, /^rename to renamed\.txt$/m);
  assert.match(diff, /^--- a\/sample\.txt$/m);
  assert.match(diff, /^\+\+\+ b\/renamed\.txt$/m);
  assert.match(diff, /^\+third$/m);
  assert.doesNotMatch(diff, /^--- \/dev\/null$/m);
});
