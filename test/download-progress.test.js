'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { contentLengthFromHeaders, createPipDownloadTracker, downloadPercent } = require('../lib/download-progress');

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

test('从重定向响应头读取最终下载总字节数', () => {
  assert.equal(contentLengthFromHeaders([
    'HTTP/1.1 302 Found',
    'content-length: 123',
    '',
    'HTTP/1.1 200 OK',
    'Content-Length: 536870912',
    '',
  ].join('\r\n')), 536870912);
});
