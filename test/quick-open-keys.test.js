'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('quickOpenKey：上下键循环移动，回车开当前项，无结果时不拦按键', async () => {
  const { quickOpenKey } = await import('../app/renderer/src/utils/quickOpenKeys.mjs');

  // 三个结果，默认选中第一个
  assert.deepEqual(quickOpenKey('ArrowDown', 0, 3), { index: 1 });
  assert.deepEqual(quickOpenKey('ArrowDown', 1, 3), { index: 2 });
  assert.deepEqual(quickOpenKey('ArrowDown', 2, 3), { index: 0 }, '到底回到第一个');
  assert.deepEqual(quickOpenKey('ArrowUp', 0, 3), { index: 2 }, '在第一个往上回到最后一个');
  assert.deepEqual(quickOpenKey('ArrowUp', 2, 3), { index: 1 });

  // 只有一个结果时上下键都停在原地
  assert.deepEqual(quickOpenKey('ArrowDown', 0, 1), { index: 0 });
  assert.deepEqual(quickOpenKey('ArrowUp', 0, 1), { index: 0 });

  // 回车打开当前选中项
  assert.deepEqual(quickOpenKey('Enter', 1, 3), { open: true });

  // 没有结果：三个键都不接管，交回默认行为(回车不该吞掉)
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter']) {
    assert.equal(quickOpenKey(key, 0, 0), null);
  }
  // 其他按键不接管，否则打字就打不进去了
  for (const key of ['a', 'Escape', 'Backspace', 'ArrowLeft', 'ArrowRight']) {
    assert.equal(quickOpenKey(key, 0, 3), null);
  }
});

test('⌘P 搜索文件默认选中第一个，回车打开选中项', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  // 每次出新结果都回到第一个
  assert.match(workspace, /setSearchEntries\(result\.entries\);\s*\n\s*setSearchActiveIndex\(0\);/);
  // 输入框上接键盘：焦点留在输入框，不用先点列表
  assert.match(workspace, /onKeyDown=\{\(event\) => \{[\s\S]*?quickOpenKey\(event\.key, searchActiveIndex, searchEntries\.length\)/);
  assert.match(workspace, /if \(action\.open\) openSearchResult\(searchEntries\[searchActiveIndex\]\.path\)/);
  // 平铺列表高亮选中项，并在键盘翻到可视区外时滚进来
  assert.match(workspace, /index === searchActiveIndex \? 'is-active' : ''/);
  assert.match(workspace, /activeResultRef\.current\?\.scrollIntoView\(\{ block: 'nearest' \}\)/);
  // 树形视图共用同一个选中下标
  assert.match(workspace, /selectedKeys=\{searchEntries\[searchActiveIndex\] \? \[searchEntries\[searchActiveIndex\]\.path\] : \[\]\}/);
  // 三个入口共用同一个打开逻辑
  assert.match(workspace, /const openSearchResult = useCallback\(/);
  assert.match(workspace, /onClick=\{\(\) => openSearchResult\(entry\.path\)\}/);
  assert.match(workspace, /openSearchResult\(node\.key\)/);
  // 关弹窗时把选中项归零
  assert.match(workspace, /setSearchTreeData\(\[\]\);\s*\n\s*setSearchActiveIndex\(0\);/);
  // 鼠标悬浮不改选中项，避免打字时手碰到列表、回车开错文件
  assert.ok(!/onMouseEnter=\{\(\) => setSearchActiveIndex/.test(workspace));
  assert.match(styles, /\.code-file-search-flat button\.is-active \{/);
});
