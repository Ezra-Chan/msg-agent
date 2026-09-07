'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { selectPreviousReleaseTag } = require('../scripts/publish-release');

test('发行说明选择低于当前版本的最近正式标签', () => {
  const tags = [
    'v1.1.3',
    'v1.1.2',
    'v1.1.1',
    'v1.10-manual-mark-done',
    'v2.0.0-beta.1',
    'v2.0.0',
  ];

  assert.equal(selectPreviousReleaseTag(tags, '1.1.3'), 'v1.1.2');
  assert.equal(selectPreviousReleaseTag(tags, '1.1.2'), 'v1.1.1');
});
