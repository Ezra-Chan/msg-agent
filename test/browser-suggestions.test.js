'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('地址栏匹配书签和历史的标题、网址，重复网址保留书签', async () => {
  const { browserSuggestions } = await import('../app/renderer/src/utils/browserSuggestions.mjs');
  const bookmarks = [{ title: '产品需求', url: 'https://xq.example/requirements' }];
  const history = [
    { title: '旧标题', url: 'https://xq.example/requirements' },
    { title: '产品看板', url: 'https://other.example/xq-board' },
  ];

  assert.deepEqual(browserSuggestions(' XQ ', bookmarks, history).map(({ url, source }) => ({ url, source })), [
    { url: 'https://xq.example/requirements', source: 'bookmark' },
    { url: 'https://other.example/xq-board', source: 'history' },
  ]);
  assert.equal(browserSuggestions('产品看板', bookmarks, history)[0].source, 'history');
  assert.deepEqual(browserSuggestions(' ', bookmarks, history), []);
});

test('无痕页签不提示历史，匹配结果最多八条', async () => {
  const { browserSuggestions } = await import('../app/renderer/src/utils/browserSuggestions.mjs');
  const bookmarks = Array.from({ length: 12 }, (_, index) => ({ title: `站点 ${index}`, url: `https://site${index}.example` }));
  const history = [{ title: '站点历史', url: 'https://history.example' }];

  assert.equal(browserSuggestions('站点', bookmarks, history, false).length, 8);
  assert.ok(browserSuggestions('站点', bookmarks, history, false).every((item) => item.source === 'bookmark'));
  assert.deepEqual(browserSuggestions('历史', bookmarks, history, false), []);
});

test('地址栏建议支持点击、方向键、回车与退出', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/BrowserWorkspace.jsx', 'utf8');
  assert.match(workspace, /onFocus=\{refreshLibrary\}/);
  assert.match(workspace, /browserSuggestions\(address, bookmarks, history, !browserState\.incognito\)/);
  assert.match(workspace, /event\.key === 'ArrowDown' \|\| event\.key === 'ArrowUp'/);
  assert.match(workspace, /event\.key === 'Escape'/);
  assert.match(workspace, /navigate\(visibleSuggestions && selectedSuggestionIndex >= 0/);
  assert.match(workspace, /onClick=\{\(\) => navigate\(item\.url\)\}/);
});
