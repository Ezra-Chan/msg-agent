'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('新任务优先展示设置中的默认推理强度', () => {
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');

  assert.match(chat, /pendingEffort !== undefined \? pendingEffort : cfg\?\.defaultEffort/);
  assert.match(chat, /effortForEngine\(effEngineSel, currentEffort\) \|\| cliEffort/);
});
