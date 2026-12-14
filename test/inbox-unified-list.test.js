'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('收件箱将需求会话按需求名分组，需求管理保留在侧栏', () => {
  const list = fs.readFileSync('app/renderer/src/components/ConvList.jsx', 'utf8');
  const tree = fs.readFileSync('app/renderer/src/components/RequirementTree.jsx', 'utf8');
  const sidebar = fs.readFileSync('app/renderer/src/components/Sidebar.jsx', 'utf8');

  assert.match(list, /\.filter\(isInboxConversation\)/);
  assert.match(list, /requirementTitles\.get\(conversation\.requirementId\)/);
  assert.doesNotMatch(list, /openRequirementView\(conversation\.requirementId\)/);
  assert.match(tree, /openRequirementView\(item\.id\)/);
  assert.doesNotMatch(tree, /openConv\(/);
  assert.match(sidebar, /<RequirementTree \/>/);
  assert.match(sidebar, /sidebar-requirements/);
  assert.match(sidebar, /新建需求/);
  assert.match(sidebar, /sidebar-heading__count/);
  assert.doesNotMatch(sidebar, /SIDEBAR_VIEW/);
});

test('收件箱与过滤器计数使用内联徽标，不再被容器裁切', () => {
  const sidebar = fs.readFileSync('app/renderer/src/components/Sidebar.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.doesNotMatch(sidebar, /position:\s*'absolute'/);
  assert.match(styles, /\.filter-label__count \{[\s\S]*?display: inline-flex/);
  assert.match(styles, /\.inbox-filter \.ant-segmented-item-label \{[\s\S]*?overflow: visible/);
});
