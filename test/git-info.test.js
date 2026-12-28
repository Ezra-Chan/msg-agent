'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const {
  GIT_ACTION,
  GIT_STAGE_ACTION,
  gitAction,
  gitFileContents,
  gitFileDiff,
  gitStagedFileDiff,
  gitHistory,
  gitInfo,
  gitStage,
  gitWorktreeFingerprint,
  switchBranch,
} = require('../lib/git-info');

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

function gitOutput(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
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

test('工作区指纹识别已提交、未提交和未跟踪文件的本轮改动', async (context) => {
  const directory = createRepository();
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const clean = await gitWorktreeFingerprint(directory);
  assert.ok(clean);
  assert.equal(await gitWorktreeFingerprint(directory), clean);

  fs.writeFileSync(path.join(directory, 'sample.txt'), 'modified\n');
  const modified = await gitWorktreeFingerprint(directory);
  assert.notEqual(modified, clean);
  git(directory, 'add', 'sample.txt');
  git(directory, 'commit', '-qm', 'changed');
  const committed = await gitWorktreeFingerprint(directory);
  assert.notEqual(committed, modified);

  const newFile = path.join(directory, 'new.txt');
  fs.writeFileSync(newFile, 'untracked\n');
  const untracked = await gitWorktreeFingerprint(directory);
  assert.notEqual(untracked, committed);
  fs.writeFileSync(newFile, 'untracked with more content\n');
  assert.notEqual(await gitWorktreeFingerprint(directory), untracked);
});

test('文件差异合并展示暂存区和工作区的最终结果', async (t) => {
  const root = createRepository();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(root, 'sample.txt'), 'first staged\nsecond\n');
  git(root, 'add', 'sample.txt');
  fs.writeFileSync(path.join(root, 'sample.txt'), 'first staged\nsecond working\n');

  const diff = await gitFileDiff(root, 'sample.txt');
  const info = await gitInfo(root);
  assert.match(diff, /^@@/m);
  assert.match(diff, /-first/);
  assert.match(diff, /\+first staged/);
  assert.match(diff, /-second/);
  assert.match(diff, /\+second working/);
  assert.equal((diff.match(/^diff --git/gm) || []).length, 1);
  assert.deepEqual(info.stagedFiles.map((file) => file.path), ['sample.txt']);
  assert.deepEqual(info.unstagedFiles.map((file) => file.path), ['sample.txt']);
});

test('暂存区文件差异不包含工作区后续修改', async (t) => {
  const root = createRepository();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'sample.txt'), 'first staged\nsecond\n');
  git(root, 'add', 'sample.txt');
  fs.writeFileSync(path.join(root, 'sample.txt'), 'first staged\nsecond working\n');

  const diff = await gitStagedFileDiff(root, 'sample.txt');

  assert.match(diff, /\+first staged/);
  assert.doesNotMatch(diff, /second working/);
});

test('文件对比返回 HEAD 原文和可编辑的当前全文', async (t) => {
  const root = createRepository();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'sample.txt'), 'first changed\nsecond\nthird\n');

  const result = await gitFileContents(root, 'sample.txt');

  assert.equal(result.ok, true);
  assert.equal(result.original, 'first\nsecond\n');
  assert.equal(result.modified, 'first changed\nsecond\nthird\n');
});

test('改动文件区分暂存和未暂存并支持单个及批量切换', async (t) => {
  const root = createRepository();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'sample.txt'), 'first changed\nsecond\n');
  fs.writeFileSync(path.join(root, 'new.txt'), 'new\n');

  let info = await gitInfo(root);
  assert.deepEqual(info.stagedFiles, []);
  assert.deepEqual(info.unstagedFiles.map((file) => file.path).sort(), ['new.txt', 'sample.txt']);

  assert.equal((await gitStage(root, GIT_STAGE_ACTION.STAGE_FILE, 'sample.txt')).ok, true);
  info = await gitInfo(root);
  assert.deepEqual(info.stagedFiles.map((file) => file.path), ['sample.txt']);
  assert.deepEqual(info.unstagedFiles.map((file) => file.path), ['new.txt']);

  assert.equal((await gitStage(root, GIT_STAGE_ACTION.UNSTAGE_FILE, 'sample.txt')).ok, true);
  info = await gitInfo(root);
  assert.deepEqual(info.stagedFiles, []);
  assert.deepEqual(info.unstagedFiles.map((file) => file.path).sort(), ['new.txt', 'sample.txt']);

  assert.equal((await gitStage(root, GIT_STAGE_ACTION.STAGE_ALL)).ok, true);
  info = await gitInfo(root);
  assert.equal(info.stagedFiles.length, 2);
  assert.equal(info.unstagedFiles.length, 0);

  assert.equal((await gitStage(root, GIT_STAGE_ACTION.UNSTAGE_ALL)).ok, true);
  info = await gitInfo(root);
  assert.equal(info.stagedFiles.length, 0);
  assert.equal(info.unstagedFiles.length, 2);
});

test('文件夹路径支持整目录暂存和取消暂存，不影响目录外改动', async (t) => {
  const root = createRepository();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src', 'locales'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'locales', 'zh.json'), 'changed\n');
  fs.writeFileSync(path.join(root, 'src', 'locales', 'new.json'), 'new\n');
  git(root, 'add', 'src/locales/zh.json');
  git(root, 'commit', '-qm', 'add locale');
  fs.writeFileSync(path.join(root, 'src', 'locales', 'zh.json'), 'changed again\n');
  fs.writeFileSync(path.join(root, 'src', 'locales', 'new.json'), 'untracked\n');
  fs.writeFileSync(path.join(root, 'outside.txt'), 'outside\n');

  assert.equal((await gitStage(root, GIT_STAGE_ACTION.STAGE_FILE, 'src/locales')).ok, true);
  let info = await gitInfo(root);
  assert.deepEqual(info.stagedFiles.map((file) => file.path).sort(), ['src/locales/new.json', 'src/locales/zh.json']);
  assert.deepEqual(info.unstagedFiles.map((file) => file.path), ['outside.txt']);

  assert.equal((await gitStage(root, GIT_STAGE_ACTION.UNSTAGE_FILE, 'src/locales')).ok, true);
  info = await gitInfo(root);
  assert.deepEqual(info.stagedFiles, []);
  assert.deepEqual(info.unstagedFiles.map((file) => file.path).sort(), ['outside.txt', 'src/locales/new.json', 'src/locales/zh.json']);
});

test('放弃更改按分组恢复：未暂存保留暂存内容，暂存则恢复到 HEAD', async (t) => {
  const root = createRepository();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(root, 'sample.txt'), 'first staged\nsecond\n');
  git(root, 'add', 'sample.txt');
  fs.writeFileSync(path.join(root, 'sample.txt'), 'first staged\nsecond working\n');

  assert.equal((await gitStage(root, GIT_STAGE_ACTION.DISCARD_UNSTAGED_FILE, 'sample.txt')).ok, true);
  assert.equal(fs.readFileSync(path.join(root, 'sample.txt'), 'utf8'), 'first staged\nsecond\n');
  let info = await gitInfo(root);
  assert.deepEqual(info.stagedFiles.map((file) => file.path), ['sample.txt']);
  assert.deepEqual(info.unstagedFiles, []);

  assert.equal((await gitStage(root, GIT_STAGE_ACTION.DISCARD_STAGED_FILE, 'sample.txt')).ok, true);
  assert.equal(fs.readFileSync(path.join(root, 'sample.txt'), 'utf8'), 'first\nsecond\n');
  info = await gitInfo(root);
  assert.deepEqual(info.stagedFiles, []);
  assert.deepEqual(info.unstagedFiles, []);

  fs.writeFileSync(path.join(root, 'untracked.txt'), 'remove me\n');
  assert.equal((await gitStage(root, GIT_STAGE_ACTION.DISCARD_UNSTAGED_FILE, 'untracked.txt')).ok, true);
  assert.equal(fs.existsSync(path.join(root, 'untracked.txt')), false);

  git(root, 'mv', 'sample.txt', 'renamed.txt');
  assert.equal((await gitStage(root, GIT_STAGE_ACTION.DISCARD_STAGED_FILE, 'renamed.txt', 'sample.txt')).ok, true);
  assert.equal(fs.existsSync(path.join(root, 'renamed.txt')), false);
  assert.equal(fs.readFileSync(path.join(root, 'sample.txt'), 'utf8'), 'first\nsecond\n');
});

test('读取历史提交记录', async (t) => {
  const root = createRepository();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.appendFileSync(path.join(root, 'sample.txt'), 'third\n');
  git(root, 'add', 'sample.txt');
  git(root, 'commit', '-qm', 'second commit');

  const history = await gitHistory(root, 10);
  assert.equal(history.length, 2);
  assert.equal(history[0].subject, 'second commit');
  assert.equal(history[0].author, 'Msg Agent Test');
  assert.match(history[0].shortHash, /^[a-f\d]+$/);
});

test('提交动作只提交暂存改动，保留未暂存和未跟踪文件', async (t) => {
  const root = createRepository();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'sample.txt'), 'first staged\nsecond\n');
  git(root, 'add', 'sample.txt');
  fs.writeFileSync(path.join(root, 'sample.txt'), 'first staged\nsecond working\n');
  fs.writeFileSync(path.join(root, 'new.txt'), 'new file\n');

  const result = await gitAction(root, GIT_ACTION.COMMIT, { message: 'test: commit staged changes' });

  assert.equal(result.ok, true);
  assert.equal(gitOutput(root, 'log', '-1', '--pretty=%s'), 'test: commit staged changes');
  assert.equal(gitOutput(root, 'show', 'HEAD:sample.txt'), 'first staged\nsecond');
  assert.equal(fs.readFileSync(path.join(root, 'sample.txt'), 'utf8'), 'first staged\nsecond working\n');
  assert.equal(fs.readFileSync(path.join(root, 'new.txt'), 'utf8'), 'new file\n');
  assert.equal(gitOutput(root, 'status', '--porcelain'), 'M sample.txt\n?? new.txt');
});

test('没有暂存改动时拒绝提交', async (t) => {
  const root = createRepository();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'sample.txt'), 'unstaged change\n');

  const result = await gitAction(root, GIT_ACTION.COMMIT, { message: 'test: should not commit' });

  assert.equal(result.ok, false);
  assert.equal(result.error, '请先暂存需要提交的改动');
  assert.equal(gitOutput(root, 'log', '-1', '--pretty=%s'), 'initial');
  assert.equal(gitOutput(root, 'status', '--porcelain'), 'M sample.txt');
});

test('lint-staged 临时 Git 错误会自动重试一次', async (t) => {
  const root = createRepository();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true });
  const hook = path.join(root, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(hook, `#!/bin/sh
marker="$PWD/.git/msg-agent-hook-retried"
if [ ! -f "$marker" ]; then
  touch "$marker"
  echo "lint-staged failed due to a git error" >&2
  exit 1
fi
exit 0
`);
  fs.chmodSync(hook, 0o755);
  fs.writeFileSync(path.join(root, 'sample.txt'), 'retry commit\n');
  git(root, 'add', 'sample.txt');

  const result = await gitAction(root, GIT_ACTION.COMMIT, { message: 'test: retry transient hook failure' });

  assert.equal(result.ok, true);
  assert.equal(gitOutput(root, 'log', '-1', '--pretty=%s'), 'test: retry transient hook failure');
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

test('抓取远端更新但不修改当前工作区', async (t) => {
  const root = createRepository();
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-git-remote-'));
  const peer = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-git-peer-'));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(remote, { recursive: true, force: true });
    fs.rmSync(peer, { recursive: true, force: true });
  });

  git(remote, 'init', '--bare', '-q');
  git(root, 'branch', '-M', 'main');
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'push', '-qu', 'origin', 'main');
  git(peer, 'clone', '-q', remote, '.');
  git(peer, 'config', 'user.name', 'Msg Agent Test');
  git(peer, 'config', 'user.email', 'test@example.com');
  fs.writeFileSync(path.join(peer, 'sample.txt'), 'remote update\n');
  git(peer, 'add', 'sample.txt');
  git(peer, 'commit', '-qm', 'remote update');
  git(peer, 'push', '-q', 'origin', 'main');

  const localHead = gitOutput(root, 'rev-parse', 'HEAD');
  const result = await gitAction(root, GIT_ACTION.FETCH);

  assert.equal(result.ok, true);
  assert.equal(gitOutput(root, 'rev-parse', 'HEAD'), localHead);
  assert.equal(gitOutput(root, 'rev-parse', 'origin/main'), gitOutput(peer, 'rev-parse', 'HEAD'));
  assert.equal(fs.readFileSync(path.join(root, 'sample.txt'), 'utf8'), 'first\nsecond\n');
});

test('工作区分支列表包含远端分支并可创建本地跟踪分支', async (t) => {
  const root = createRepository();
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-git-remote-'));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(remote, { recursive: true, force: true });
  });

  git(remote, 'init', '--bare', '-q');
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'checkout', '-qb', 'feature/remote-only');
  fs.writeFileSync(path.join(root, 'remote.txt'), 'remote\n');
  git(root, 'add', 'remote.txt');
  git(root, 'commit', '-qm', 'remote branch');
  git(root, 'push', '-qu', 'origin', 'feature/remote-only');
  git(root, 'checkout', '-q', '-');
  git(root, 'branch', '-D', 'feature/remote-only');

  const info = await gitInfo(root);
  assert.ok(info.branches.includes('origin/feature/remote-only'));
  assert.deepEqual(info.remoteBranches, ['origin/feature/remote-only']);
  assert.equal(info.branches.at(-1), 'origin/feature/remote-only');

  const result = await switchBranch(root, 'origin/feature/remote-only');
  assert.equal(result.ok, true);
  assert.equal(result.branch, 'feature/remote-only');
  assert.equal(gitOutput(root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature/remote-only');
  assert.equal(gitOutput(root, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/feature/remote-only');
});

test('手动删除 worktree 目录后切分支会先清理失效元数据', async (context) => {
  const root = createRepository();
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, 'branch', 'feature/stale');
  const stale = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-stale-worktree-'));
  fs.rmSync(stale, { recursive: true, force: true });
  git(root, 'worktree', 'add', stale, 'feature/stale');
  fs.rmSync(stale, { recursive: true, force: true });
  const before = spawnSync('git', ['switch', 'feature/stale'], { cwd: root, encoding: 'utf8' });
  assert.notEqual(before.status, 0);
  const result = await switchBranch(root, 'feature/stale');
  assert.equal(result.ok, true);
  assert.equal(gitOutput(root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature/stale');
});

test('分支列表优先当前和最近切换的本地分支，忽略已删除分支', async (context) => {
  const root = createRepository();
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, 'branch', '-M', 'main');
  git(root, 'checkout', '-qb', 'a-earlier');
  git(root, 'checkout', '-qb', 'z-recent');
  git(root, 'checkout', '-qb', 'deleted');
  git(root, 'checkout', '-q', 'main');
  git(root, 'branch', '-D', 'deleted');
  git(root, 'branch', 'feature/HEAD');
  git(root, 'update-ref', 'refs/remotes/upstream/feature/test', 'HEAD');
  git(root, 'symbolic-ref', 'refs/remotes/upstream/HEAD', 'refs/remotes/upstream/feature/test');

  const info = await gitInfo(root);
  assert.deepEqual(info.branches, ['main', 'z-recent', 'a-earlier', 'feature/HEAD', 'upstream/feature/test']);
  assert.deepEqual(info.remoteBranches, ['upstream/feature/test']);
});

test('没有切换记录的分支按最近提交排序，本地和远程仍分开', async (context) => {
  const root = createRepository();
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, 'branch', '-M', 'main');
  for (const [branch, date] of [['a-old', '2020-01-01T00:00:00Z'], ['z-new', '2021-01-01T00:00:00Z']]) {
    git(root, 'checkout', '-qb', branch, 'main');
    const commit = spawnSync('git', ['commit', '--allow-empty', '-qm', branch], {
      cwd: root, encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date },
    });
    assert.equal(commit.status, 0, commit.stderr);
    git(root, 'update-ref', `refs/remotes/origin/${branch}`, 'HEAD');
  }
  git(root, 'checkout', '-q', 'main');
  git(root, 'reflog', 'expire', '--expire=all', '--all');

  const info = await gitInfo(root);
  assert.deepEqual(info.branches, ['main', 'z-new', 'a-old', 'origin/z-new', 'origin/a-old']);
  assert.deepEqual(info.remoteBranches, ['origin/z-new', 'origin/a-old']);
});
