'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('会话分组支持右键新建会话（项目与需求维度）', () => {
  const list = fs.readFileSync('app/renderer/src/components/ConvList.jsx', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const store = fs.readFileSync('app/renderer/src/store.js', 'utf8');

  assert.match(list, /<Dropdown menu=\{groupMenuFor\(group\)\} trigger=\{\['contextMenu'\]\}>/);
  assert.match(list, /label: '新建会话'/);
  // 需求分组直接创建绑定需求的会话
  assert.match(list, /createConversation\(requirement\.projectId, undefined, undefined, requirement\.id\)/);
  // 项目分组回到空会话并把项目带入输入区；多项目分组带完整项目集合
  assert.match(list, /state\.setPendingProjectId\(group\.projectId\)/);
  assert.match(list, /state\.setPendingProjectIds\(group\.projectIds\)/);
  assert.match(store, /pendingProjectId: undefined/);
  assert.match(store, /pendingProjectIds: undefined/);
  assert.match(store, /setPendingProjectId: \(projectId\) =>/);
  assert.match(store, /setPendingProjectIds: \(projectIds\) =>/);
  assert.match(chat, /const nextProjectIds = pendingProjectIds\?\.length/);
  assert.match(chat, /setSelectedProjectIds\(nextProjectIds\)/);
});
