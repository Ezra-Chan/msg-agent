'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('甘特图识别任务条位于可视区域左侧或右侧', async () => {
  const { ganttOverflowDirection } = await import('../app/renderer/src/utils/taskBoardLayout.mjs');
  assert.equal(ganttOverflowDirection(10, 50, 100, 300), 'left');
  assert.equal(ganttOverflowDirection(350, 400, 100, 300), 'right');
  assert.equal(ganttOverflowDirection(250, 350, 100, 300), null);
  assert.equal(ganttOverflowDirection(50, 150, 100, 300), null);
});

test('甘特图越界箭头固定在可视区域边缘', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskBoardGrid.jsx', 'utf8');
  const css = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  assert.match(source, /left: overflowDirection === 'left' \? 4 : Math\.max\(4, timelineViewport\.width - 30\)/);
  assert.doesNotMatch(source, /timelineViewport\.left \+ 4/);
  assert.match(css, /\.gantt-overflow-indicator \{ position: sticky;/);
});

test('鼠标离开整个甘特图时清除日期高亮', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskBoardGrid.jsx', 'utf8');
  assert.match(source, /className="task-grid-gantt"[^>]*onMouseLeave=\{\(\) => setHoveredDay\(null\)\}/);
});
