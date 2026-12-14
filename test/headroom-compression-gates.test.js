'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { proxyEnv } = require('../lib/headroom');

test('Headroom 代理启用大上下文压缩闸门', () => {
  const env = proxyEnv({ mode: 'cache' });

  assert.equal(env.HEADROOM_KOMPRESS_MAX_TOKENS, '32000');
  assert.equal(env.HEADROOM_COMPRESSION_DEADLINE_MS, '5000');
  assert.equal(env.HEADROOM_BACKGROUND_COMPRESSION, '1');
  assert.equal(env.HEADROOM_COMPRESS_WORKERS, '2');
});
