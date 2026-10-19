'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('更新前先弹窗展示更新内容，两个入口都走同一个确认弹窗', () => {
  const notes = fs.readFileSync('app/renderer/src/components/UpdateNotes.jsx', 'utf8');
  const header = fs.readFileSync('app/renderer/src/components/Header.jsx', 'utf8');
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');

  // 弹窗：标题带版本号，确认才更新，可以取消
  assert.match(notes, /modal\.confirm\(/);
  assert.match(notes, /发现新版本/);
  assert.match(notes, /okText: '立即更新'/);
  assert.match(notes, /cancelText: '以后再说'/);
  assert.match(notes, /content: <UpdateNotes info=\{info\} \/>/);

  // 发行版渠道渲染发行说明(markdown)，源码渠道列待拉取的提交标题
  assert.match(notes, /info\?\.release\?\.notes/);
  assert.match(notes, /mdBlock\(notes\)/);
  assert.match(notes, /info\?\.commits \|\| \[\]/);
  assert.match(notes, /本次更新没有提供更新说明/);
  // 提交很多时弹窗内滚动，不把弹窗撑爆
  assert.match(notes, /maxHeight: 320, overflow: 'auto'/);

  // 顶部「有更新」按钮改成先弹窗，不再点了就直接开装
  assert.match(header, /onClick=\{promptUpdate\}/);
  assert.match(header, /confirmUpdate\(modal, updateInfo, performUpdate\)/);
  assert.ok(!/onClick=\{performUpdate\}/.test(header), '顶部按钮不应直接触发更新');

  // 设置页「立即更新」同样先弹窗
  assert.match(settings, /onClick=\{promptUpdate\}/);
  assert.match(settings, /confirmUpdate\(modal, upd, doUpdate\)/);
  assert.ok(!/onClick=\{doUpdate\}/.test(settings), '设置页按钮不应直接触发更新');
});

test('更新内容里的数值条件渲染不会把 0 渲染成文本', () => {
  const notes = fs.readFileSync('app/renderer/src/components/UpdateNotes.jsx', 'utf8');
  // behind 是数字，必须用三元而不是 && 短路，否则 behind 为 0 时会渲染出 "0"
  assert.match(notes, /info\.behind > 0 \? `共 \$\{info\.behind\} 个新提交` : '更新内容'/);
  assert.ok(!/&& info\.behind\}/.test(notes));
});
