'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('拍板选项回复后规约为纯文字：保留问题、选项与推荐标记', async () => {
  const { buildNeedsInputSummary } = await import('../app/renderer/src/utils/needsInputSummary.mjs');

  const summary = buildNeedsInputSummary([
    {
      text: '要合并到哪个预发分支？',
      options: [
        { label: '合并到 pre', desc: '推荐先走预发验证', recommended: true },
        '先不合并',
      ],
    },
    '直接回复即可',
  ]);

  assert.deepEqual(summary, [
    {
      text: '要合并到哪个预发分支？',
      options: [
        { label: '合并到 pre', desc: '推荐先走预发验证', recommended: true },
        { label: '先不合并', desc: '', recommended: false },
      ],
    },
    { text: '直接回复即可', options: [] },
  ]);
});

test('拍板选项为空时返回空数组，不渲染残留区块', async () => {
  const { buildNeedsInputSummary } = await import('../app/renderer/src/utils/needsInputSummary.mjs');

  assert.deepEqual(buildNeedsInputSummary(null), []);
  assert.deepEqual(buildNeedsInputSummary([]), []);
  assert.deepEqual(buildNeedsInputSummary([{ text: '' }]), []);
});
