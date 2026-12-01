'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('表格与甘特图共用排序和分组结果，未排期任务不被过滤', async () => {
  const { taskBoardRows, taskBoardDimensionSorter } = await import('../app/renderer/src/utils/taskBoardLayout.mjs');
  const tasks = [{ id: 'first', projectName: '项目甲', priority: 2 }, { id: 'second', projectName: '项目乙', priority: 1, startDate: '2026-09-13' }, { id: 'third', projectName: '项目甲', priority: 3 }];
  const rows = taskBoardRows(tasks, { groupBy: 'projectName', compare: (left, right) => left.priority - right.priority, order: 'ascend' });
  assert.deepEqual(rows.map((row) => row.id), ['group:项目乙', 'second', 'group:项目甲', 'first', 'third']);
  assert.equal(rows[2].count, 2);
  assert.deepEqual(tasks.map((task) => task.id), ['first', 'second', 'third']);

  const releaseTasks = [
    { id: 'later', releaseDate: '2026-10-10' },
    { id: 'none', releaseDate: '' },
    { id: 'earlier', releaseDate: '2026-09-01' },
  ].sort(taskBoardDimensionSorter('release'));
  assert.deepEqual(releaseTasks.map((task) => task.id), ['earlier', 'later', 'none']);
});

test('系统排期和独立任务统一按开始时间排序', async () => {
  const { taskBoardRows, taskBoardDimensionSorter } = await import('../app/renderer/src/utils/taskBoardLayout.mjs');
  const tasks = [
    { id: 'xq_task_1', startDate: '2026-09-01' },
    { id: 'sched_2', startDate: '2026-09-10' },
    { id: 'custom_3', startDate: '2026-08-01' },
    { id: 'sched_1', startDate: '2026-09-05' },
    { id: 'xq_task_2', startDate: '' },
  ];
  const rows = taskBoardRows(tasks, { compare: taskBoardDimensionSorter('dev'), order: 'ascend' });
  assert.deepEqual(rows.map((task) => task.id), ['custom_3', 'xq_task_1', 'sched_1', 'sched_2', 'xq_task_2']);
});

test('左右滚动同步避免小数偏差导致循环', async () => {
  const { syncTaskBoardScroll } = await import('../app/renderer/src/utils/taskBoardLayout.mjs');
  const destination = { scrollTop: 0 };
  syncTaskBoardScroll({ scrollTop: 400 }, destination);
  assert.equal(destination.scrollTop, 400);
  syncTaskBoardScroll({ scrollTop: 400.5 }, destination);
  assert.equal(destination.scrollTop, 400);
});

test('滚动同步跳过自己写入触发的回写，避免左右表格上下拉扯', async () => {
  const { syncTaskBoardScroll } = await import('../app/renderer/src/utils/taskBoardLayout.mjs');
  const left = { scrollTop: 0 };
  const right = { scrollTop: 0 };
  left.scrollTop = 120;
  let pending = syncTaskBoardScroll(left, right);
  assert.equal(right.scrollTop, 120);
  assert.deepEqual(pending, { target: right, top: 120 });

  left.scrollTop = 200;
  pending = syncTaskBoardScroll(right, left, pending);
  assert.equal(left.scrollTop, 200);
  assert.equal(pending, null);
});

test('两侧可滚动高度不一致时以较小一侧为准收敛', async () => {
  const { syncTaskBoardScroll } = await import('../app/renderer/src/utils/taskBoardLayout.mjs');
  const scrollable = (max) => {
    let top = 0;
    return { get scrollTop() { return top; }, set scrollTop(value) { top = Math.min(value, max); } };
  };
  const left = scrollable(1000);
  const right = scrollable(900);
  left.scrollTop = 1000;
  let pending = syncTaskBoardScroll(left, right);
  assert.equal(right.scrollTop, 900);
  pending = syncTaskBoardScroll(right, left, pending);
  assert.equal(left.scrollTop, 900);
  assert.equal(syncTaskBoardScroll(left, right, pending), null);
});

test('看板表格滚动条常驻占位，滚动时只切换颜色避免高度抖动', () => {
  const css = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  assert.match(css, /\.task-board-split \.ant-table-body,\n\.task-grid-gantt \.ant-table-body \{ scrollbar-width: thin; scrollbar-color: transparent transparent; \}/);
  assert.match(css, /\.task-board-split \.ant-table-body\.is-scrolling,\n\.task-grid-gantt \.ant-table-body\.is-scrolling \{ scrollbar-color: var\(--ant-color-fill-secondary\) transparent; \}/);
  assert.doesNotMatch(css, /\.task-board-split \.ant-table-body:not\(\.is-scrolling\)/);
  assert.doesNotMatch(css, /\.task-grid-gantt \.ant-table-body:not\(\.is-scrolling\)/);
  const grid = fs.readFileSync('app/renderer/src/components/TaskBoardGrid.jsx', 'utf8');
  assert.match(grid, /syncTaskBoardScroll\(source, body, scrollSyncRef\.current\)/);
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

test('Logo 切换会话页签且 macOS 窗口控制与页签共用标题栏', () => {
  const header = fs.readFileSync('app/renderer/src/components/Header.jsx', 'utf8');
  const tabs = fs.readFileSync('app/renderer/src/components/WorkspaceTabs.jsx', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  assert.match(header, /onClick=\{onOpenConversations\}/);
  assert.match(header, /aria-label="切换到会话页签"/);
  assert.doesNotMatch(tabs, />会话/);
  assert.match(main, /titleBarStyle: 'hiddenInset'/);
  assert.doesNotMatch(main, /browserController\.ensureJdLogin\(\)/);
});

test('甘特范围来自展示任务当前维度，首尾各留一周且不截断长排期', async () => {
  const { taskBoardDateRange } = await import('../app/renderer/src/utils/taskBoardLayout.mjs');
  const tasks = [
    { startDate: '2025-12-30', deadline: '2027-02-01', testStartDate: '2026-01-05', testEndDate: '2026-01-07' },
    { startDate: '2026-02-01', deadline: '2026-02-10' },
    { startDate: 'invalid' },
  ];
  const format = (range) => range.map((date) => date.format('YYYY-MM-DD'));
  assert.deepEqual(format(taskBoardDateRange(tasks, 'dev')), ['2025-12-23', '2027-02-08']);
  assert.deepEqual(format(taskBoardDateRange(tasks, 'test')), ['2025-12-29', '2026-01-14']);
  assert.deepEqual(format(taskBoardDateRange([tasks[1]], 'dev')), ['2026-01-25', '2026-02-17']);
  assert.equal(taskBoardDateRange([], 'dev'), null);
  assert.equal(taskBoardDateRange([{ startDate: 'invalid' }], 'dev'), null);
  assert.deepEqual(format(taskBoardDateRange([{ releaseDate: '2026-10-01' }], 'release')), ['2026-09-24', '2026-10-08']);
});

test('周末和法定节假日为休息日，调休补班优先于周末', async () => {
  const dayjs = require('dayjs');
  const calendar = require('../app/task-board/holidays.json');
  const { taskCalendarDay } = await import('../app/renderer/src/utils/taskBoardLayout.mjs');
  assert.equal(taskCalendarDay(dayjs('2026-10-01'), calendar).isOffDay, true);
  assert.equal(taskCalendarDay(dayjs('2026-09-13'), calendar).isOffDay, true);
  assert.equal(taskCalendarDay(dayjs('2026-09-14'), calendar).isOffDay, false);
  assert.equal(taskCalendarDay(dayjs('2026-01-04'), calendar).isOffDay, false);
  assert.match(taskCalendarDay(dayjs('2026-01-04'), calendar).label, /补班/);
});

test('编号和状态保持行内操作，链接列根据内容决定点击行为', async () => {
  const { INLINE_TASK_COLUMNS } = await import('../app/renderer/src/utils/taskBoardLayout.mjs');
  assert.deepEqual([...INLINE_TASK_COLUMNS], ['requirementCode', 'devStatus', 'docLink', 'apiDocLink', 'highFidelityLink']);
  const source = fs.readFileSync('app/renderer/src/components/TaskBoard.jsx', 'utf8');
  assert.match(source, /<Modal\s+[\s\S]*?className="task-edit-modal"/);
  assert.doesNotMatch(source, /<Drawer/);
  assert.match(source, /onChange=\{\(value\) => changeStatus\(task, value\)\}/);
  const grid = fs.readFileSync('app/renderer/src/components/TaskBoardGrid.jsx', 'utf8');
  assert.equal((grid.match(/rowClassName=\{rowClassName\} onRow=\{onRow\}/g) || []).length, 2);
  assert.match(grid, /height: gridHeight/);
  assert.match(grid, /className="task-board-divider" style=\{\{ height: dividerHeight \|\| undefined \}\}/);
  assert.match(grid, /table\.offsetHeight/);
  assert.match(grid, /body\.offsetHeight - body\.clientHeight/);
  assert.match(grid, /onMouseMove=\{hoverDay\}/);
  const css = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  assert.match(css, /\.task-board-divider \{[^}]*align-self: flex-start/);
});

test('甘特条自身底色与文字的对比度达标，不依赖白色文字底板', () => {
  const css = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  const luminance = (hex) => {
    const channels = hex.match(/[\da-f]{2}/gi).map((channel) => parseInt(channel, 16) / 255).map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const pairs = [...css.matchAll(/color: (#[\da-f]{6}); background: (#[\da-f]{6});/g)];
  assert.equal(pairs.length, 10);
  for (const [, foreground, background] of pairs) {
    const values = [luminance(foreground), luminance(background)].sort((left, right) => right - left);
    assert.ok((values[0] + 0.05) / (values[1] + 0.05) >= 4.5, `${foreground} / ${background}`);
  }
  const label = css.match(/\.aligned-gantt-bar > span \{([^}]+)\}/)[1];
  assert.doesNotMatch(label, /background|box-shadow/);
  assert.match(css, /\.task-grid-gantt \.ant-table-tbody > tr > td \{ border-bottom: 0/);
});
