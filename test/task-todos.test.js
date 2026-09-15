'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('待办清单兼容 subject 字段和旧版 completed 状态', async () => {
  const { normalizeTodoItems } = await import('../app/renderer/src/utils/taskTodos.mjs');

  assert.deepEqual(normalizeTodoItems([
    { id: '1', subject: '检查接口', status: 'in_progress' },
    { id: '2', text: '补充测试', completed: true },
    { id: '3', content: '完成验收', status: 'done' },
  ]), [
    { id: '1', subject: '检查接口', content: '检查接口', status: 'in_progress' },
    { id: '2', text: '补充测试', completed: true, content: '补充测试', status: 'completed' },
    { id: '3', content: '完成验收', status: 'completed' },
  ]);
});
