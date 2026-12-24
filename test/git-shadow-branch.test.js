'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { GIT_ACTION, gitAction, gitInfo, switchBranch } = require('../lib/git-info');

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

// 后台 git 工具（如 git-ai）可能在清理时仍向 .git 写入：重试后仍失败就放弃，避免清理动作让用例误报
function removeTree(directory) {
  try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  catch (error) { if (error.code !== 'ENOTEMPTY' && error.code !== 'EBUSY') throw error; }
}

// 主仓库检出真实分支 feature/x，工作树检出影子分支 msg-agent/feature/x
function createRepository(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-shadow-')));
  t.after(() => removeTree(root));
  const remote = path.join(root, 'remote.git');
  const main = path.join(root, 'main');
  const worktree = path.join(root, 'wt');
  git(root, 'init', '--bare', '-q', remote);
  git(root, 'init', '-q', '--initial-branch=master', main);
  git(main, 'config', 'user.name', 'Msg Agent Test');
  git(main, 'config', 'user.email', 'test@example.com');
  fs.writeFileSync(path.join(main, 'sample.txt'), 'first\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'initial');
  git(main, 'remote', 'add', 'origin', remote);
  git(main, 'push', '-q', '-u', 'origin', 'master');
  git(main, 'checkout', '-qb', 'feature/x');
  git(main, 'worktree', 'add', '-q', '-b', 'msg-agent/feature/x', worktree, 'feature/x');
  git(main, 'checkout', '-q', 'master');
  return { root, remote, main, worktree };
}

function commit(cwd, file, content, message) {
  fs.writeFileSync(path.join(cwd, file), content);
  git(cwd, 'add', '--', file);
  return gitAction(cwd, GIT_ACTION.COMMIT, { message });
}

function pushRemoteCommit(root, remote, file, content) {
  const other = path.join(root, 'other');
  git(root, 'clone', '-q', remote, other);
  git(other, 'config', 'user.name', 'Other');
  git(other, 'config', 'user.email', 'other@example.com');
  git(other, 'checkout', '-qb', 'feature/x', 'origin/feature/x');
  fs.writeFileSync(path.join(other, file), content);
  git(other, 'add', '.');
  git(other, 'commit', '-qm', 'feat: 远端提交');
  git(other, 'push', '-q', 'origin', 'feature/x');
  return git(other, 'rev-parse', 'HEAD');
}

test('提交后自动创建并快进本地真实分支', async (t) => {
  const { main, worktree } = createRepository(t);
  const first = await commit(worktree, 'shadow.txt', 'one\n', 'feat: 第一次提交');
  assert.equal(first.ok, true, first.error);
  assert.equal(first.warning, undefined);
  assert.equal(git(main, 'rev-parse', 'refs/heads/feature/x'), git(worktree, 'rev-parse', 'HEAD'));
  const second = await commit(worktree, 'shadow.txt', 'two\n', 'feat: 第二次提交');
  assert.equal(second.ok, true, second.error);
  assert.equal(git(main, 'rev-parse', 'refs/heads/feature/x'), git(worktree, 'rev-parse', 'HEAD'));
  assert.equal(git(main, 'branch', '--show-current'), 'master');
});

test('真实分支正被主仓库检出时不动本地指针', async (t) => {
  const { main, worktree } = createRepository(t);
  const before = git(main, 'rev-parse', 'refs/heads/feature/x');
  git(main, 'checkout', '-q', 'feature/x');
  const result = await commit(worktree, 'shadow.txt', 'one\n', 'feat: 提交');
  assert.equal(result.ok, true, result.error);
  assert.equal(result.warning, undefined);
  assert.equal(git(main, 'rev-parse', 'refs/heads/feature/x'), before);
});

test('真实分支有独立提交时不自动同步并提示', async (t) => {
  const { main, worktree } = createRepository(t);
  git(main, 'checkout', '-q', 'feature/x');
  fs.writeFileSync(path.join(main, 'real.txt'), 'real\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'feat: 真实分支提交');
  git(main, 'checkout', '-q', 'master');
  const real = git(main, 'rev-parse', 'refs/heads/feature/x');
  const result = await commit(worktree, 'shadow.txt', 'one\n', 'feat: 影子分支提交');
  assert.equal(result.ok, true, result.error);
  assert.match(result.warning, /未自动同步/);
  assert.equal(git(main, 'rev-parse', 'refs/heads/feature/x'), real);
});

test('推送影子分支只创建远端真实分支并建立追踪', async (t) => {
  const { remote, main, worktree } = createRepository(t);
  await commit(worktree, 'shadow.txt', 'one\n', 'feat: 提交');
  const result = await gitAction(worktree, GIT_ACTION.PUSH);
  assert.equal(result.ok, true, result.error);
  assert.equal(git(remote, 'rev-parse', 'refs/heads/feature/x'), git(worktree, 'rev-parse', 'HEAD'));
  assert.equal(git(remote, 'for-each-ref', '--format=%(refname)', 'refs/heads'), 'refs/heads/feature/x\nrefs/heads/master');
  assert.equal(git(worktree, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/feature/x');
  assert.equal(git(main, 'rev-parse', 'refs/heads/feature/x'), git(worktree, 'rev-parse', 'HEAD'));
});

test('远端真实分支有新提交时先自动变基再推送', async (t) => {
  const { root, remote, worktree } = createRepository(t);
  await commit(worktree, 'shadow.txt', 'one\n', 'feat: 首次提交');
  assert.equal((await gitAction(worktree, GIT_ACTION.PUSH)).ok, true);
  const remoteTip = pushRemoteCommit(root, remote, 'remote.txt', 'remote\n');

  await commit(worktree, 'shadow.txt', 'two\n', 'feat: 本地提交');
  const result = await gitAction(worktree, GIT_ACTION.PUSH);
  assert.equal(result.ok, true, result.error);
  assert.equal(git(remote, 'rev-parse', 'refs/heads/feature/x'), git(worktree, 'rev-parse', 'HEAD'));
  assert.equal(git(worktree, 'merge-base', '--is-ancestor', remoteTip, 'HEAD'), '');
  assert.equal(fs.readFileSync(path.join(worktree, 'remote.txt'), 'utf8'), 'remote\n');
});

test('自动对齐冲突时报错且不留变基中间态', async (t) => {
  const { root, remote, worktree } = createRepository(t);
  await commit(worktree, 'sample.txt', 'shadow change\n', 'feat: 首次提交');
  assert.equal((await gitAction(worktree, GIT_ACTION.PUSH)).ok, true);
  const remoteTip = pushRemoteCommit(root, remote, 'sample.txt', 'remote change\n');

  await commit(worktree, 'sample.txt', 'shadow conflict\n', 'feat: 本地冲突提交');
  const before = git(worktree, 'rev-parse', 'HEAD');
  const result = await gitAction(worktree, GIT_ACTION.PUSH);
  assert.equal(result.ok, false);
  assert.match(result.error, /自动对齐失败/);
  assert.equal(git(worktree, 'rev-parse', 'HEAD'), before);
  assert.equal(git(remote, 'rev-parse', 'refs/heads/feature/x'), remoteTip);
  assert.equal(fs.existsSync(path.resolve(worktree, git(worktree, 'rev-parse', '--git-path', 'rebase-merge'))), false);
  assert.equal(git(worktree, 'status', '--porcelain'), '');
});

test('工作区信息隐藏影子分支并显示真实分支', async (t) => {
  const { main, worktree } = createRepository(t);
  const info = await gitInfo(worktree);
  assert.equal(info.branch, 'feature/x');
  assert.equal(info.branches.includes('msg-agent/feature/x'), false);
  const mainInfo = await gitInfo(main);
  assert.equal(mainInfo.branches.includes('msg-agent/feature/x'), false);
  assert.equal((await switchBranch(main, 'msg-agent/feature/x')).ok, false);
});
