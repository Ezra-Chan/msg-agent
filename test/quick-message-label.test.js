'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('快捷发送超过 8 个字只显示前 8 个字加省略号', async () => {
  const { quickMessageLabel } = await import('../app/renderer/src/utils/quickMessage.mjs');

  assert.equal(quickMessageLabel('提交并推送'), '提交并推送');
  assert.equal(quickMessageLabel('12345678'), '12345678');
  assert.equal(quickMessageLabel('123456789'), '12345678…');
  assert.equal(quickMessageLabel('在开始之前，先用你自己的话说清楚'), '在开始之前，先用…');
  assert.equal(quickMessageLabel('  继续  '), '继续');
});
