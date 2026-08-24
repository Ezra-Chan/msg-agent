'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPipDownloadTracker, downloadPercent } = require('../lib/download-progress');

test('pip raw 输出按实际下载字节计算百分比', () => {
  const events = [];
  const track = createPipDownloadTracker((progress) => events.push(progress));

  track('Downloading https://files.pythonhosted.org/packages/deepseek_harness_sdk-0.1.1.whl\nProgr');
  track('ess 1048576 of 4194304\nProgress 2097152 of 4194304\n');

  assert.deepEqual(events, [
    {
      downloadName: 'deepseek_harness_sdk-0.1.1.whl',
      downloadedBytes: 1048576,
      totalBytes: 4194304,
      downloadPercent: 25,
    },
    {
      downloadName: 'deepseek_harness_sdk-0.1.1.whl',
      downloadedBytes: 2097152,
      totalBytes: 4194304,
      downloadPercent: 50,
    },
  ]);
});

test('下载百分比限制在有效范围内', () => {
  assert.equal(downloadPercent(5, 10), 50);
  assert.equal(downloadPercent(12, 10), 100);
  assert.equal(downloadPercent(1, 0), null);
});
