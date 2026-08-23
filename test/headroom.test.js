'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_HEADROOM_CONFIG, normalizeHeadroomConfig } = require('../lib/headroom-config');
const { HEADROOM_VERSION, buildProxyArgs, progressFromPipOutput } = require('../lib/headroom');

test('Headroom 配置默认关闭并校验用户输入', () => {
  assert.deepEqual(normalizeHeadroomConfig(), DEFAULT_HEADROOM_CONFIG);
  assert.deepEqual(normalizeHeadroomConfig({
    enabled: true,
    port: '9000',
    mode: 'cache',
    targetRatio: '0.45',
    hfEndpoint: ' https://hf-mirror.com ',
  }), {
    enabled: true,
    port: 9000,
    mode: 'cache',
    targetRatio: 0.45,
    hfEndpoint: 'https://hf-mirror.com',
  });
  assert.equal(normalizeHeadroomConfig({ port: 80, mode: 'unknown', targetRatio: 2 }).port, 8787);
});

test('Headroom 代理参数固定本机监听并支持上游串联', () => {
  const args = buildProxyArgs({ mode: 'token', targetRatio: 0.5 }, 9001, {
    anthropicUrl: 'http://127.0.0.1:3010/v1',
    openaiUrl: 'https://example.com/v1',
  });

  assert.equal(HEADROOM_VERSION, '0.36.5');
  assert.deepEqual(args.slice(0, 9), [
    'proxy', '--host', '127.0.0.1', '--port', '9001', '--workers', '1', '--mode', 'token',
  ]);
  assert.ok(args.includes('--no-telemetry'));
  assert.ok(args.includes('--no-rate-limit'));
  assert.ok(args.includes('--no-cache'));
  assert.ok(args.includes('--target-ratio'));
  assert.ok(args.includes('--anthropic-api-url'));
  assert.ok(args.includes('--openai-api-url'));
});

test('Headroom 安装输出转换为单调递增的百分比进度', () => {
  const collecting = progressFromPipOutput('Collecting headroom-ai', 35);
  const downloading = progressFromPipOutput('Downloading headroom_ai.whl', collecting.percent);
  const installing = progressFromPipOutput('Installing collected packages: headroom-ai', downloading.percent);
  const completed = progressFromPipOutput('Successfully installed headroom-ai', installing.percent);

  assert.deepEqual(collecting, { step: 'Collecting headroom-ai', percent: 40 });
  assert.deepEqual(downloading, { step: 'Downloading headroom_ai.whl', percent: 48 });
  assert.equal(installing.percent, 88);
  assert.equal(completed.percent, 96);
});
