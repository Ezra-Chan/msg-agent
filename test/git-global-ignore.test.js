'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ensureGlobalGitIgnore } = require('../lib/git-global-ignore');

function createHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-git-ignore-'));
}

test('向已配置的全局忽略文件追加缺失条目', async (t) => {
  const homeDir = createHome();
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const ignoreFile = path.join(homeDir, 'config', 'ignore');
  fs.mkdirSync(path.dirname(ignoreFile), { recursive: true });
  fs.writeFileSync(ignoreFile, 'node_modules\n.claude\n');
  const calls = [];

  const result = await ensureGlobalGitIgnore({
    homeDir,
    run: async (args) => {
      calls.push(args);
      return { ok: true, stdout: ignoreFile };
    },
  });

  assert.deepEqual(result, { ok: true, ignoreFile, added: ['.codex'] });
  assert.equal(fs.readFileSync(ignoreFile, 'utf8'), 'node_modules\n.claude\n.codex\n');
  assert.deepEqual(calls, [['config', '--global', '--path', '--get', 'core.excludesfile']]);
});

test('未设置全局忽略文件时创建默认文件并配置 Git', async (t) => {
  const homeDir = createHome();
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const calls = [];

  const result = await ensureGlobalGitIgnore({
    homeDir,
    run: async (args) => {
      calls.push(args);
      return args.includes('--get')
        ? { ok: false, code: 1, stdout: '' }
        : { ok: true, code: 0, stdout: '' };
    },
  });

  const ignoreFile = path.join(homeDir, '.gitignore_global');
  assert.deepEqual(result, { ok: true, ignoreFile, added: ['.claude', '.codex'] });
  assert.equal(fs.readFileSync(ignoreFile, 'utf8'), '.claude\n.codex\n');
  assert.deepEqual(calls, [
    ['config', '--global', '--path', '--get', 'core.excludesfile'],
    ['config', '--global', 'core.excludesfile', ignoreFile],
  ]);
});

test('全局忽略条目齐全时不重复写入', async (t) => {
  const homeDir = createHome();
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const ignoreFile = path.join(homeDir, 'ignore');
  fs.writeFileSync(ignoreFile, '.claude\n.codex\n');

  const result = await ensureGlobalGitIgnore({
    run: async () => ({ ok: true, stdout: ignoreFile }),
  });

  assert.deepEqual(result, { ok: true, ignoreFile, added: [] });
  assert.equal(fs.readFileSync(ignoreFile, 'utf8'), '.claude\n.codex\n');
});

test('无法读取 Git 配置时不修改文件', async (t) => {
  const homeDir = createHome();
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));

  const result = await ensureGlobalGitIgnore({
    homeDir,
    run: async () => ({ ok: false, code: 128, stdout: '' }),
  });

  assert.deepEqual(result, { ok: false, error: '无法读取 Git 全局忽略配置' });
  assert.equal(fs.existsSync(path.join(homeDir, '.gitignore_global')), false);
});
