'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const {
  PROJECT_BINDING_MODE,
  WORKSPACE_MODE,
  pinnedWorkspaceMode,
  projectBindingMode,
  resolvePinnedWorkdir,
} = require('../lib/conversation-project-binding');

test('未主动选择项目时保持自动路由', () => {
  assert.equal(projectBindingMode({}), PROJECT_BINDING_MODE.AUTO);
  assert.equal(resolvePinnedWorkdir({}, () => ({ cwd: '/tmp/unused' })), null);
});

test('主动选择项目后自动工作区固定为主目录', () => {
  const conversation = { initialProjectId: 'project-a', initialWorkspace: WORKSPACE_MODE.AUTO };
  assert.equal(projectBindingMode(conversation), PROJECT_BINDING_MODE.PINNED);
  assert.equal(pinnedWorkspaceMode(conversation), WORKSPACE_MODE.MAIN);

  let receivedMode = null;
  const workdir = resolvePinnedWorkdir(conversation, (projectId, workspaceMode) => {
    assert.equal(projectId, 'project-a');
    receivedMode = workspaceMode;
    return { cwd: '/tmp/project-a' };
  });

  assert.equal(receivedMode, WORKSPACE_MODE.MAIN);
  assert.equal(workdir, path.resolve('/tmp/project-a'));
});

test('主动选择 backup 时始终固定 backup 目录', () => {
  const conversation = { initialProjectId: 'project-a', initialWorkspace: WORKSPACE_MODE.BACKUP };
  assert.equal(pinnedWorkspaceMode(conversation), WORKSPACE_MODE.BACKUP);
  assert.equal(resolvePinnedWorkdir(conversation, (_projectId, workspaceMode) => {
    assert.equal(workspaceMode, WORKSPACE_MODE.BACKUP);
    return { cwd: '/tmp/project-a-backup' };
  }), path.resolve('/tmp/project-a-backup'));
});

test('已落盘的初始目录优先于后来变化的项目配置', () => {
  const conversation = {
    initialProjectId: 'project-a',
    initialWorkspace: WORKSPACE_MODE.MAIN,
    initialWorkdir: '/tmp/original-project-a',
  };
  const workdir = resolvePinnedWorkdir(conversation, () => {
    throw new Error('不应重新解析项目目录');
  });
  assert.equal(workdir, path.resolve('/tmp/original-project-a'));
});
