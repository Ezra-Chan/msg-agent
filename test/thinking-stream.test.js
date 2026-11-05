'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeStreamHandler } = require('../lib/dispatcher');

function collect() {
  const stages = [];
  const todos = { items: [], apply: () => false };
  const handle = makeStreamHandler(todos, [], (stage, detail) => stages.push({ stage, detail }));
  return { stages, handle };
}

test('思考块以 thinking 事件实时下发，activity 只保留一行摘要', () => {
  const { stages, handle } = collect();
  handle({
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: '先读文件\n再改代码' },
        { type: 'tool_use', name: 'Read', input: { file_path: '/a/b.js' } },
      ],
    },
  });

  const thinking = stages.filter(({ stage }) => stage === 'thinking');
  assert.equal(thinking.length, 1);
  assert.equal(thinking[0].detail.text, '先读文件\n再改代码');

  const activity = stages.filter(({ stage }) => stage === 'activity');
  assert.equal(activity[0].detail.kind, 'think');
  assert.match(activity[0].detail.label, /^思考：先读文件/);
  // 完整思考不能跟着 activity 落库，否则每个任务都会把大段 reasoning 写进会话文件。
  assert.equal(activity[0].detail.thinking, undefined);
  assert.equal(activity[1].detail.kind, 'tool');
  assert.equal(activity[1].detail.label, '读取 b.js');
});

test('很长的思考只有摘要被截断，完整内容仍完整下发', () => {
  const { stages, handle } = collect();
  const long = `${'很长的思考'.repeat(40)}\n第二行`;
  handle({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: long }] } });

  const thinking = stages.find(({ stage }) => stage === 'thinking');
  assert.equal(thinking.detail.text, long);
  const activity = stages.find(({ stage }) => stage === 'activity');
  assert.ok(activity.detail.label.length <= 66);
  assert.match(activity.detail.label, /…$/);
});
