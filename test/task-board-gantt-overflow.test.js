'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('甘特图识别任务条位于可视区域左侧或右侧', async () => {
  const { ganttOverflowDirection } = await import('../app/renderer/src/utils/taskBoardLayout.mjs');
  assert.equal(ganttOverflowDirection(10, 50, 100, 300), 'left');
  assert.equal(ganttOverflowDirection(350, 400, 100, 300), 'right');
  assert.equal(ganttOverflowDirection(250, 350, 100, 300), null);
  assert.equal(ganttOverflowDirection(50, 150, 100, 300), null);
});
