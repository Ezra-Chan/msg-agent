'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { rankLinesHybrid } = require('../lib/text-retrieval');

test('语义重排只对关键词 Top 候选调用 embedding，并按原始行映射分数', async () => {
  const lines = ['alpha', 'beta', 'gamma', 'delta'];
  let embedded = null;
  const ranked = await rankLinesHybrid('alpha beta', lines, {
    maxCandidates: 2,
    embeddingScores: async (query, texts) => {
      embedded = texts.slice();
      return texts.map(() => 1);
    },
  });
  assert.deepEqual(embedded, ['alpha', 'beta']);
  const byLine = new Map(ranked.map((item) => [item.line, item]));
  assert.equal(byLine.get('alpha').semanticScore, 1);
  assert.equal(byLine.get('beta').semanticScore, 1);
  assert.equal(byLine.get('gamma').semanticScore, null);
  assert.equal(byLine.get('delta').semanticScore, null);
});
