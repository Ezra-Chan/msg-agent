'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BrowserLibrary, parseBookmarkHtml, flattenChromeBookmarks, LIBRARY_ACTION } = require('../app/browser/browser-library');

function libraryFor(context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-library-test-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return new BrowserLibrary(path.join(directory, 'library.json'));
}

test('Chrome HTML 导入保留嵌套文件夹并拒绝脚本链接', () => {
  const items = parseBookmarkHtml('<DL><DT><H3>工作 &amp; 项目</H3><DL><DT><H3>研发</H3><DL><DT><A HREF="https://example.com/?a=1&amp;b=2">文档 &lt;首页&gt;</A><DT><A HREF="javascript:alert(1)">脚本</A></DL></DL><DT><A HREF="https://other.example">其他</A></DL>');
  assert.deepEqual(items, [{ title: '文档 <首页>', folder: '工作 & 项目/研发', url: 'https://example.com/?a=1&b=2' }, { title: '其他', folder: '', url: 'https://other.example' }]);
});

test('Chrome 配置导入保留目录，不接收非网页协议', () => {
  const items = flattenChromeBookmarks({ bookmark_bar: { name: '书签栏', children: [{ type: 'folder', name: '工作', children: [{ type: 'url', name: '项目', url: 'https://example.com' }, { type: 'url', name: '文件', url: 'file:///tmp/test' }] }] } });
  assert.deepEqual(items, [{ title: '项目', folder: '书签栏/工作', url: 'https://example.com' }]);
});

test('书签重复导入去重并能持久化编辑和删除', (context) => {
  const library = libraryFor(context);
  const bookmark = { title: '项目', url: 'https://example.com', folder: '工作' };
  assert.equal(library.import([bookmark]).added, 1);
  assert.equal(library.import([bookmark]).skipped, 1);
  const id = library.get().bookmarks[0].id;
  library.update({ action: LIBRARY_ACTION.ADD, id, item: { ...bookmark, title: '新名称' } });
  const reopened = new BrowserLibrary(library.file);
  assert.equal(reopened.get().bookmarks[0].title, '新名称');
  reopened.update({ action: LIBRARY_ACTION.REMOVE, id: reopened.get().bookmarks[0].id });
  assert.equal(reopened.get().bookmarks.length, 0);
});

test('持久化恢复排除无痕、产品预览和空白页', (context) => {
  const library = libraryFor(context);
  library.remember([{ url: 'https://normal.example', title: '普通' }, { url: 'https://private.example', incognito: true }, { url: 'https://preview.example', appPreview: true }, { url: 'about:blank' }]);
  assert.deepEqual(library.get().openTabs, [{ url: 'https://normal.example', title: '普通' }]);
  library.visit({ url: 'https://normal.example', title: '普通' });
  library.closed({ url: 'https://normal.example', title: '普通' });
  library.update({ action: LIBRARY_ACTION.CLEAR_HISTORY });
  assert.equal(library.get().history.length, 0);
  assert.equal(library.get().recentlyClosed.length, 0);
});
