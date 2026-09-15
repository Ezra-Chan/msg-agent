'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  CONTENT_TYPES,
  PRODUCT_PREVIEW_RENDERER_URL,
  installAppPreviewProtocol,
  resolveAppPreviewPath,
} = require('../app/browser/app-preview-protocol');

test('产品预览协议把页面和资源限制在渲染产物目录', () => {
  const rendererRoot = path.resolve('/tmp/msg-agent-renderer');
  assert.equal(PRODUCT_PREVIEW_RENDERER_URL, 'msg-agent://app/?window=app-preview');
  assert.equal(resolveAppPreviewPath(rendererRoot, PRODUCT_PREVIEW_RENDERER_URL), path.join(rendererRoot, 'index.html'));
  assert.equal(resolveAppPreviewPath(rendererRoot, 'msg-agent://app/assets/index.js'), path.join(rendererRoot, 'assets/index.js'));
  assert.equal(resolveAppPreviewPath(rendererRoot, 'msg-agent://other/assets/index.js'), null);
  assert.equal(resolveAppPreviewPath(rendererRoot, 'msg-agent://app/%2e%2e/secret.txt'), null);
});

test('产品预览协议为动态脚本和样式返回浏览器可执行的 MIME', () => {
  assert.equal(CONTENT_TYPES['.html'], 'text/html; charset=utf-8');
  assert.equal(CONTENT_TYPES['.js'], 'text/javascript; charset=utf-8');
  assert.equal(CONTENT_TYPES['.css'], 'text/css; charset=utf-8');
  assert.equal(CONTENT_TYPES['.wasm'], 'application/wasm');
});

test('产品预览协议按正确 MIME 返回动态脚本内容', async (t) => {
  const rendererRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-preview-'));
  t.after(() => fs.rmSync(rendererRoot, { recursive: true, force: true }));
  fs.mkdirSync(path.join(rendererRoot, 'assets'));
  fs.writeFileSync(path.join(rendererRoot, 'assets', 'diagram.js'), 'export default true;');

  let handler;
  const browserSession = {
    protocol: {
      async handle(scheme, nextHandler) {
        assert.equal(scheme, 'msg-agent');
        handler = nextHandler;
      },
    },
  };
  await installAppPreviewProtocol(browserSession, rendererRoot);
  const response = await handler({ url: 'msg-agent://app/assets/diagram.js' });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(await response.text(), 'export default true;');
});
