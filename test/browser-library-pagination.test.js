const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('书签导入预览只设置默认每页条数，允许用户切换 pageSize', () => {
  const source = fs.readFileSync('app/renderer/src/components/BrowserLibrary.jsx', 'utf8');
  const pagination = source.match(/dataSource=\{preview \|\| \[\]\}\s+pagination=\{\{([^}]+)\}\}/);
  assert.ok(pagination, '导入预览表格应配置分页');
  assert.match(pagination[1], /\bdefaultPageSize:\s*6\b/);
  assert.doesNotMatch(pagination[1], /\bpageSize\s*:/, '不能用固定受控值覆盖用户选择');
});

test('导入预览限制弹窗和表体高度，分页与确认按钮不随长表格移出视口', () => {
  const source = fs.readFileSync('app/renderer/src/components/BrowserLibrary.jsx', 'utf8');
  const css = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  assert.match(source, /className="bookmark-import-preview"/);
  assert.match(source, /scroll=\{\{ y: 'max\(120px, calc\(100dvh - 390px\)\)' \}\}/);
  assert.match(css, /max-height: 90dvh/);
  assert.match(css, /\.bookmark-import-preview \.ant-modal-body[^}]*overflow-y: auto/);
});
