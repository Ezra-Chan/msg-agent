'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('表格与甘特图共用排序和分组结果，未排期任务不被过滤', async () => {
  const { taskBoardRows } = await import('../app/renderer/src/utils/taskBoardLayout.mjs');
  const tasks = [{ id: 'first', projectName: '项目甲', priority: 2 }, { id: 'second', projectName: '项目乙', priority: 1, startDate: '2026-09-13' }, { id: 'third', projectName: '项目甲', priority: 3 }];
  const rows = taskBoardRows(tasks, { groupBy: 'projectName', compare: (left, right) => left.priority - right.priority, order: 'ascend' });
  assert.deepEqual(rows.map((row) => row.id), ['group:项目乙', 'second', 'group:项目甲', 'first', 'third']);
  assert.equal(rows[2].count, 2);
  assert.deepEqual(tasks.map((task) => task.id), ['first', 'second', 'third']);
});

test('左右滚动同步避免小数偏差导致循环', async () => {
  const { syncTaskBoardScroll } = await import('../app/renderer/src/utils/taskBoardLayout.mjs');
  const destination = { scrollTop: 0 };
  syncTaskBoardScroll({ scrollTop: 400 }, destination);
  assert.equal(destination.scrollTop, 400);
  syncTaskBoardScroll({ scrollTop: 400.5 }, destination);
  assert.equal(destination.scrollTop, 400);
});

test('甘特图浅色与深色文字配色达到 WCAG AA 对比度', () => {
  const luminance = (hex) => {
    const channels = hex.match(/[\da-f]{2}/gi).map((channel) => parseInt(channel, 16) / 255).map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const css = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  for (const [background, colors] of [['ffffff', ['174ea6', '146c43', '874b00', 'a61d24', '6537a8']], ['141414', ['91caff', '95de64', 'ffd591', 'ffa39e', 'd3adf7']]]) {
    for (const color of colors) {
      assert.ok(css.includes(`#${color}`));
      const values = [luminance(background), luminance(color)].sort((left, right) => right - left);
      assert.ok((values[0] + 0.05) / (values[1] + 0.05) >= 4.5, color);
    }
  }
});

test('Logo 替代会话页签且 macOS 窗口控制与页签共用标题栏', () => {
  const header = fs.readFileSync('app/renderer/src/components/Header.jsx', 'utf8');
  const tabs = fs.readFileSync('app/renderer/src/components/WorkspaceTabs.jsx', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  assert.match(header, /onClick=\{onOpenConversations\}/);
  assert.match(header, /aria-label="msg-agent 会话工作区"/);
  assert.doesNotMatch(tabs, />会话/);
  assert.match(main, /titleBarStyle: 'hiddenInset'/);
  assert.doesNotMatch(main, /browserController\.ensureJdLogin\(\)/);
});
