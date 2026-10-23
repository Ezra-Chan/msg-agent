'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  PERMISSION_MODE,
  DEFAULT_PERMISSION_MODE,
  LEGACY_PERMISSION_MODE,
  normalizePermissionMode,
  deepseekSandboxMode,
  codexPermissionOptions,
} = require('../lib/permissions');

test('默认权限只允许工作区写入', () => {
  assert.equal(DEFAULT_PERMISSION_MODE, PERMISSION_MODE.WORKSPACE_WRITE);
  assert.equal(LEGACY_PERMISSION_MODE, PERMISSION_MODE.WORKSPACE_WRITE);
  assert.equal(normalizePermissionMode(), PERMISSION_MODE.WORKSPACE_WRITE);
  assert.deepEqual(codexPermissionOptions(), {
    approvalPolicy: 'never',
    sandbox: 'workspace-write',
    sandboxPolicy: { type: 'workspaceWrite' },
  });
});

test('DSH 沙箱档位跟随会话权限模式', () => {
  assert.equal(deepseekSandboxMode(PERMISSION_MODE.READ_ONLY), 'read-only');
  assert.equal(deepseekSandboxMode(PERMISSION_MODE.WORKSPACE_WRITE), 'workspace-write');
  assert.equal(deepseekSandboxMode(PERMISSION_MODE.FULL_ACCESS), 'danger-full-access');
  assert.equal(deepseekSandboxMode(), 'workspace-write');
  assert.equal(deepseekSandboxMode('unknown'), 'workspace-write');
});

test('执行链入口不再默认完全访问权限', () => {
  const files = [
    'lib/pipeline.js',
    'lib/dispatcher.js',
    'lib/claude.js',
    'lib/codex.js',
    'lib/codex-app-server.js',
  ];

  for (const file of files) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.doesNotMatch(source, /permissionMode\s*=\s*PERMISSION_MODE\.FULL_ACCESS/);
    assert.doesNotMatch(source, /permissionMode\s*=\s*['"]bypassPermissions['"]/);
    assert.doesNotMatch(source, /permissionMode:\s*opts\.permissionMode\s*\|\|\s*['"]bypassPermissions['"]/);
  }
});

test('前端历史会话默认使用工作区写入权限', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'app/renderer/src/components/Chat.jsx'),
    'utf8',
  );

  assert.match(source, /conv\?\.permissionMode \|\| 'acceptEdits'/);
  assert.doesNotMatch(source, /conv\?\.permissionMode \|\| 'bypassPermissions'/);
});
