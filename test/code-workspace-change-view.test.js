'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('更改和暂存的更改支持平铺与树形展示', async () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const changeList = fs.readFileSync('app/renderer/src/components/ChangeFileList.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');
  const { buildChangeFileTree } = await import('../app/renderer/src/utils/changeFileTree.mjs');

  assert.match(workspace, /const CHANGE_VIEW_STORAGE_KEY = 'codeChangesView'/);
  assert.match(workspace, /localStorage\.getItem\(CHANGE_VIEW_STORAGE_KEY\)/);
  assert.match(workspace, /平铺展示[\s\S]*?FILE_SEARCH_VIEW\.FLAT/);
  assert.match(workspace, /树形展示[\s\S]*?FILE_SEARCH_VIEW\.TREE/);
  assert.match(workspace, /<ChangeFileList[\s\S]*?files=\{group\.files\}[\s\S]*?tree/);
  assert.match(changeList, /<Tree[\s\S]*?defaultExpandAll[\s\S]*?titleRender=/);
  assert.match(styles, /\.code-change-tree[\s\S]*?\.code-change-directory/);

  const files = [
    { path: 'app/main.js', status: 'M' },
    { path: 'app/renderer/App.jsx', status: 'A' },
    { path: 'README.md', status: 'M' },
  ];
  const tree = buildChangeFileTree(files);
  assert.equal(tree[0].name, 'app');
  assert.equal(tree[0].children[0].name, 'main.js');
  assert.equal(tree[0].children[1].name, 'renderer');
  assert.equal(tree[0].children[1].children[0].path, 'app/renderer/App.jsx');
  assert.equal(tree[1].path, 'README.md');
});

test('更改文件树与下方文件树使用相同的层级缩进和展开图标宽度', () => {
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');
  for (const [selector, property] of [
    ['ant-tree-indent-unit', 'width'],
    ['ant-tree-switcher', 'width'],
  ]) {
    const readWidth = (scope) => styles.match(new RegExp(`\\.${scope} \\.${selector} \\{[^}]*?${property}: (\\d+px);`))?.[1];
    assert.ok(readWidth(`code-tree-scroll`), `${selector} 应有参考宽度`);
    assert.equal(readWidth('code-change-tree'), readWidth('code-tree-scroll'));
  }
});

test('重新展示内置编辑器时自动恢复当前会话已有终端', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');

  assert.match(workspace, /if \(!active \|\| !convId\) return undefined;/);
  assert.match(workspace, /workspaceTerminalList\(\)[\s\S]*?sessions\.some\(\(session\) => session\.id === convId\)[\s\S]*?setTerminalOpenConvId\(convId\)/);
  assert.match(workspace, /<TerminalPanel[\s\S]*?convId=\{convId\}[\s\S]*?open=\{terminalOpen\}/);
});
