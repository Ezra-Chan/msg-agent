'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

test('验收得出结果后清除重试提示且提示占满内容区', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(source, /stage === 'review_fixing'[\s\S]*?warn = null/);
  assert.match(source, /stage === 'reviewed'[\s\S]*?warn = null/);
  assert.match(styles, /\.task-cockpit__warning \{[\s\S]*?margin: 0 0 14px/);
});

test('待办清单在浅色模式使用可读的正文颜色', () => {
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(styles, /\.task-todo \{[\s\S]*?color: var\(--ant-color-text\)/);
  assert.match(styles, /\.task-todo--completed \{ color: var\(--ant-color-text-secondary\); \}/);
});
