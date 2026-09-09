'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { generateCommitMessage, normalizeCommitMessage } = require('../lib/commit-message');

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

test('清理模型返回的提交信息', () => {
  assert.equal(normalizeCommitMessage('```text\ncommit message: fix: 修复编辑器搜索\n```'), 'fix: 修复编辑器搜索');
});

test('根据当前 Git 改动生成只读提交信息', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-commit-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  git(cwd, ['init']);
  git(cwd, ['config', 'user.name', 'Test']);
  git(cwd, ['config', 'user.email', 'test@example.com']);
  fs.writeFileSync(path.join(cwd, 'sample.txt'), 'before\n');
  git(cwd, ['add', 'sample.txt']);
  git(cwd, ['commit', '-m', 'init']);
  fs.writeFileSync(path.join(cwd, 'sample.txt'), 'after\n');

  let received;
  const result = await generateCommitMessage(cwd, {
    engine: 'codex',
    callEngine: async (engine, prompt, options) => {
      received = { engine, prompt, options };
      return { result: 'fix: 更新示例文件' };
    },
  });

  assert.deepEqual(result, { ok: true, message: 'fix: 更新示例文件' });
  assert.equal(received.engine, 'codex');
  assert.match(received.prompt, /sample\.txt/);
  assert.equal(received.options.permissionMode, 'plan');
});
