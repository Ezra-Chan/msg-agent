'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('新任务支持多选项目，并把完整项目集合用于建会话', () => {
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');

  assert.match(chat, /mode="multiple"[\s\S]*?value=\{selectedProjectIds\}[\s\S]*?setSelectedProjectIds\(projectIds\)/);
  assert.match(chat, /createConversation\(\s*selectedProjectIds\[0\],\s*selectedWorkspace,\s*currentPermissionMode,\s*undefined,\s*selectedProjectIds,/);
  assert.match(preload, /createConversation: \(projectId, workspaceMode, permissionMode, requirementId, projectIds\)/);
  assert.match(main, /ipcMain\.handle\('conv:create', \(e, projectId, workspaceMode, permissionMode, requirementId, projectIds\)/);
  assert.match(main, /initialProjectIds: requestedProjectIds/);
});

test('项目分组默认用顿号拼接项目名，并支持自定义分组名', async () => {
  const { buildConversationGroup } = await import('../app/renderer/src/utils/conversationGroups.mjs');
  const projectNames = { 'project-a': '项目甲', 'project-b': '项目乙' };
  const projectFolders = { 'project-a': 'repo-a', 'project-b': 'repo-b' };
  const group = buildConversationGroup({
    initialProjectId: 'project-a',
    initialProjectIds: ['project-a', 'project-b'],
  }, {
    projectName: (id) => projectNames[id],
    projectFolder: (id) => projectFolders[id],
  });

  assert.equal(group.id, 'projects:["project-a","project-b"]');
  assert.equal(group.name, '项目甲、项目乙');
  assert.deepEqual(group.projectIds, ['project-a', 'project-b']);
  assert.equal(group.projectId, 'project-a');

  const renamed = buildConversationGroup({
    initialProjectId: 'project-a',
    initialProjectIds: ['project-a', 'project-b'],
  }, {
    projectName: (id) => projectNames[id],
    projectFolder: (id) => projectFolders[id],
    groupNames: { [group.id]: '联合排查' },
  });
  assert.equal(renamed.name, '联合排查');
  assert.equal(renamed.defaultName, '项目甲、项目乙');
});

test('右键分组名支持修改分组名并持久化到主进程', () => {
  const list = fs.readFileSync('app/renderer/src/components/ConvList.jsx', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');

  assert.match(list, /label: '修改分组名', icon: <EditOutlined \/>/);
  assert.match(list, /key === 'rename'[\s\S]*?renameGroup\(group\)/);
  assert.match(list, /setConversationGroupName\(group\.id, name\)/);
  assert.match(preload, /listConversationGroups: \(\) => ipcRenderer\.invoke\('convGroups:list'\)/);
  assert.match(preload, /setConversationGroupName: \(groupId, name\) => ipcRenderer\.invoke\('convGroups:setName'/);
  assert.match(main, /ipcMain\.handle\('convGroups:list'/);
  assert.match(main, /ipcMain\.handle\('convGroups:setName'/);
});

test('分组头部分组名与文件夹名/需求标识左右展示，空间不足时优先保留分组名', () => {
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');
  assert.match(styles, /\.conversation-group__name\s*\{[\s\S]*?flex: 1 1 auto;[\s\S]*?text-overflow: ellipsis;/);
  assert.match(styles, /\.conversation-group__id\s*\{[\s\S]*?min-width: 24px;[\s\S]*?flex: 0 8 auto;[\s\S]*?text-align: right;[\s\S]*?text-overflow: ellipsis;/);
  assert.doesNotMatch(styles, /\.conversation-group__name\s*\{[^}]*max-width:\s*42%/);
});
