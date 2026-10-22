'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('app/renderer/src/components/WorkspacePanel.jsx', 'utf8');
const helper = source.slice(source.indexOf('function buildBranchMenuItems('), source.indexOf('// 单文件 diff'));
const buildBranchMenuItems = vm.runInNewContext(`${helper}\nbuildBranchMenuItems`);
const info = {
  branches: ['main', 'feature/recent', 'feature/older', 'origin/feature/recent', 'upstream/main'],
  remoteBranches: ['origin/feature/recent', 'upstream/main'],
};

function menu(search = '', data = info) {
  return JSON.parse(JSON.stringify(buildBranchMenuItems(data, search)));
}

test('分支菜单保留最近使用排序，本地与远程之间有分割线', () => {
  const items = menu();
  assert.equal(items[0].type, 'group');
  assert.equal(items[0].label, '本地分支');
  assert.deepEqual(items[0].children.map((item) => item.key), ['main', 'feature/recent', 'feature/older']);
  assert.deepEqual(items[1], { type: 'divider' });
  assert.equal(items[2].label, '远程分支');
  assert.deepEqual(items[2].children.map((item) => item.key), info.remoteBranches);
  assert.match(source, /items: branchMenuItems/);
});

test('分支搜索忽略大小写并保留分组，只显示有结果的分组', () => {
  assert.equal(menu(' RECENT ').length, 3);
  const remoteOnly = menu('upstream');
  assert.equal(remoteOnly.length, 1);
  assert.equal(remoteOnly[0].label, '远程分支');
  const localOnly = menu('older');
  assert.equal(localOnly.length, 1);
  assert.equal(localOnly[0].label, '本地分支');
  assert.equal(menu('', { branches: ['feature/local'], remoteBranches: [] }).length, 1);
});

test('空分支和无匹配时显示禁用提示，不产生多余分隔线', () => {
  const empty = [{ key: '__empty__', label: '未找到匹配分支', disabled: true }];
  assert.deepEqual(menu('missing'), empty);
  assert.deepEqual(menu('', null), empty);
});
