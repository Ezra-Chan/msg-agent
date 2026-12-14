'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { compareVersions, latestVersion } = require('../lib/headroom');

test('Headroom 版本比较支持升级判断', () => {
  assert.ok(compareVersions('0.47.0', '0.46.0') > 0);
  assert.equal(compareVersions('0.46.0', '0.46.0'), 0);
  assert.ok(compareVersions('0.46.0', '0.47.0') < 0);
  assert.ok(compareVersions('0.10.0', '0.9.0') > 0);
});

test('Headroom 从 PyPI 读取最新版本', async () => {
  const version = await latestVersion({
    fetch: async (url) => {
      assert.equal(url, 'https://pypi.org/pypi/headroom-ai/json');
      return { ok: true, json: async () => ({ info: { version: '0.47.0' } }) };
    },
  });

  assert.equal(version, '0.47.0');
});
