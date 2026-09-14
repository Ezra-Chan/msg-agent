'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('个人任务看板支持新版编辑、列配置和甘特交互', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskBoard.jsx', 'utf8');
  const grid = fs.readFileSync('app/renderer/src/components/TaskBoardGrid.jsx', 'utf8');
  const service = fs.readFileSync('app/task-board/service.js', 'utf8');
  const css = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');

  assert.doesNotMatch(source, /<Input\.Search/);
  assert.doesNotMatch(source, /sorter:/);
  assert.match(source, /<RangePicker disabled=\{platformDisabled\}/);
  assert.match(source, /name="workload"[\s\S]*?<InputNumber disabled=\{platformDisabled\}[\s\S]*?width: '100%'/);
  assert.match(source, /LinkOutlined/);
  assert.match(source, /task-board-column-order:/);
  assert.match(source, /draggable onDragStart=/);
  assert.match(grid, /taskBoardDimensionSorter\(dimension\)/);
  assert.match(grid, /LINK_TASK_COLUMNS\.has\(column\.key\) && !hasLinks/);
  assert.match(grid, /task-board-column-widths:/);
  assert.match(grid, /body\.scrollLeft = Math\.max/);
  assert.match(service, /'priority', 'product'/);
  assert.match(css, /\.task-board-split \.ant-table-cell-scrollbar \{ display: none; \}/);
  assert.match(css, /border-start-end-radius: 0 !important/);
  assert.match(css, /border-start-start-radius: 0 !important/);
});

test('产品字段可以写入个人任务本地数据', () => {
  const { sanitizeLocalData } = require('../app/task-board/service');
  assert.equal(sanitizeLocalData({ custom_1: { product: '零售产品', ignored: 'x' } }).custom_1.product, '零售产品');
});
