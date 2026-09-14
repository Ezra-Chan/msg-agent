const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('书签按文件夹递归组织，保留根书签、同名不同目录及全部数据', async () => {
  const { bookmarkTree } = await import('../app/renderer/src/utils/bookmarkTree.mjs');
  const bookmarks = Array.from({ length: 50 }, (_, index) => ({ id: String(index), title: `网站${index}`, url: `https://example.com/${index}`, folder: '书签栏/工作/文档' }));
  bookmarks.push({ id: 'root', title: '根书签', url: 'https://example.com', folder: '' }, { id: 'other', title: '其他', url: 'https://other.example', folder: '其他书签/工作' });
  const roots = bookmarkTree(bookmarks);
  assert.equal(roots.length, 3);
  assert.equal(roots[0].children[0].children[0].children.length, 50);
  assert.equal(roots[1].isLeaf, true);
  assert.notEqual(roots[0].children[0].key, roots[2].children[0].key);
  assert.equal(roots[0].children[0].children[0].children.at(-1).url, 'https://example.com/49');
  assert.equal(roots[1].bookmark.id, 'root');
  assert.deepEqual(bookmarkTree([]), []);
});

test('标题栏紧凑，保留原生拖拽空白区，头像与图标设置在右侧', () => {
  const header = fs.readFileSync('app/renderer/src/components/Header.jsx', 'utf8');
  const app = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');
  const css = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  assert.match(app, /height: 44/);
  assert.match(header, /className="header-drag-space"/);
  assert.match(css, /\.header-drag-space[^}]+-webkit-app-region: drag/);
  assert.match(header, /aria-label="设置"/);
  assert.doesNotMatch(header, />设置<\/Button>/);
  assert.ok(header.indexOf('className="header-user-avatar"') < header.indexOf('className="header-settings-button"'));
  assert.doesNotMatch(css, /\.product-header::after/);
});

test('书签栏通过原生菜单按层级展示，溢出项收纳到更多且浮层不占位', () => {
  const source = fs.readFileSync('app/renderer/src/components/BookmarkBar.jsx', 'utf8');
  const controller = fs.readFileSync('app/browser/browser-controller.js', 'utf8');
  const css = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  assert.match(source, /bookmarkTree/);
  assert.match(source, /showBookmarkMenu/);
  assert.match(source, /onBookmarkMenuAction/);
  assert.match(controller, /Menu\.buildFromTemplate/);
  assert.match(source, /overflowRoots/);
  assert.match(source, /ResizeObserver/);
  assert.match(source, /MoreOutlined/);
  assert.doesNotMatch(source, /<Cascader/);
  assert.doesNotMatch(source, /全部书签/);
  assert.doesNotMatch(source, /LeftOutlined|RightOutlined|scrollBy/);
  assert.doesNotMatch(source, /bookmark-cascader-space/);
  assert.match(css, /\.bookmark-strip[^}]+overflow: hidden/);
  assert.doesNotMatch(css, /bookmark-cascader-space/);
  assert.doesNotMatch(source, /<Tree/);
  assert.match(source, /onEdit/);
  assert.match(source, /onDelete/);
});
