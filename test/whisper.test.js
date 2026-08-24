'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { contentLengthFromHeaders } = require('../lib/download-progress');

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
