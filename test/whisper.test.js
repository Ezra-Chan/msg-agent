'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { progressFromCurlOutput } = require('../lib/whisper');

test('curl 下载输出转换为单调递增的语音模型进度', () => {
  assert.equal(progressFromCurlOutput('######## 12.4%'), 12);
  assert.equal(progressFromCurlOutput('##### 18.8%\r###### 19.6%', 12), 20);
  assert.equal(progressFromCurlOutput('重试连接中', 20), 20);
  assert.equal(progressFromCurlOutput('### 8.0%', 20), 20);
  assert.equal(progressFromCurlOutput('######################################################################## 100.0%', 99), 100);
});
