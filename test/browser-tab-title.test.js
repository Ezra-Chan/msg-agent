'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('浏览器页签标题溢出时直接裁切且不显示省略号', () => {
  const workspaceCss = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');
  assert.match(workspaceCss, /\.workspace-tab > button span:last-child \{[^}]*text-overflow: clip;/);
  assert.match(styles, /\.browser-tab > span:first-child \{[^}]*text-overflow: clip;/);
});
