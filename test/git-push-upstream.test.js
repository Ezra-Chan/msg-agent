'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { GIT_ACTION, gitAction } = require('../lib/git-info');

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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-push-'));
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-push-remote-'));
  git(root, 'init', '-q');
  git(root, 'config', 'user.name', 'Msg Agent Test');
  git(root, 'config', 'user.email', 'test@example.com');
  git(remote, 'init', '--bare', '-q');
  git(root, 'remote', 'add', 'origin', remote);
  fs.writeFileSync(path.join(root, 'sample.txt'), 'first\n');
  git(root, 'add', 'sample.txt');
  git(root, 'commit', '-qm', 'initial');
  git(root, 'branch', '-M', 'main');
  return { root, remote };
}

function removeRepository(root, remote) {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(remote, { recursive: true, force: true });
}

test('推送没有上游的新分支时自动创建远端分支并建立追踪', async (t) => {
  const { root, remote } = createRepository();
  t.after(() => removeRepository(root, remote));
  git(root, 'checkout', '-qb', 'feature/publish-me');
  fs.writeFileSync(path.join(root, 'feature.txt'), 'feature\n');
  git(root, 'add', 'feature.txt');
  git(root, 'commit', '-qm', 'feature');

  const result = await gitAction(root, GIT_ACTION.PUSH);

  assert.equal(result.ok, true, result.error);
  assert.equal(
    gitOutput(remote, 'rev-parse', '--verify', 'refs/heads/feature/publish-me'),
    gitOutput(root, 'rev-parse', 'HEAD'),
  );
  assert.equal(gitOutput(root, 'rev-parse', '--abbrev-ref', '@{u}'), 'origin/feature/publish-me');
});

test('远端分支被删除后再次推送会重新创建并保持追踪', async (t) => {
  const { root, remote } = createRepository();
  t.after(() => removeRepository(root, remote));
  git(root, 'checkout', '-qb', 'feature/recreate');
  fs.writeFileSync(path.join(root, 'feature.txt'), 'feature\n');
  git(root, 'add', 'feature.txt');
  git(root, 'commit', '-qm', 'feature');
  git(root, 'push', '-qu', 'origin', 'feature/recreate');
  git(remote, 'branch', '-D', 'feature/recreate');
  fs.writeFileSync(path.join(root, 'feature.txt'), 'feature updated\n');
  git(root, 'commit', '-qam', 'feature updated');

  const result = await gitAction(root, GIT_ACTION.PUSH);

  assert.equal(result.ok, true, result.error);
  assert.equal(
    gitOutput(remote, 'rev-parse', '--verify', 'refs/heads/feature/recreate'),
    gitOutput(root, 'rev-parse', 'HEAD'),
  );
});
