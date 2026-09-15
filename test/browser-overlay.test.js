'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('浏览器弹窗打开时统一移除原生网页层避免遮挡', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/BrowserWorkspace.jsx', 'utf8');
  const overlay = fs.readFileSync('app/renderer/src/utils/browserOverlay.mjs', 'utf8');
  const adapter = fs.readFileSync('app/browser/electron-browser-adapter.js', 'utf8');

  assert.match(workspace, /MutationObserver/);
  assert.match(workspace, /setOverlayOpen\(next\)/);
  assert.match(overlay, /\.ant-modal-wrap/);
  assert.match(overlay, /\.ant-drawer-content-wrapper/);
  assert.match(adapter, /if \(this\.overlayOpen\) return tab/);
});
