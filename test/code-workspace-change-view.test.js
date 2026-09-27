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

test('更改文件树复用文件树的层级布局，文件名不换行并省略溢出', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const changeList = fs.readFileSync('app/renderer/src/components/ChangeFileList.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');
  assert.match(workspace, /<Tree\s+blockNode\s+showIcon\s+className="code-file-tree"/);
  assert.match(changeList, /className="code-change-tree code-file-tree"[\s\S]*?showIcon/);
  assert.match(changeList, /icon=\{\(node\) => node\.isLeaf[\s\S]*?<FolderOutlined/);
  assert.match(changeList, /label=\{node\.name\}\s+tree/);
  assert.match(styles, /\.code-file-tree \.ant-tree-indent-unit \{\s*width: 12px;/);
  assert.match(styles, /\.code-file-tree \.ant-tree-iconEle \{\s*width: 18px;/);
  assert.match(styles, /\.code-file-tree \.ant-tree-node-content-wrapper \{[^}]*?flex: 1;[^}]*?overflow: hidden;/);
  assert.match(styles, /\.code-file-tree \.ant-tree-title \{[^}]*?overflow: hidden;[^}]*?white-space: nowrap;/);
  assert.match(styles, /\.code-change-directory \{[^}]*?text-overflow: ellipsis;[^}]*?white-space: nowrap;/);
  assert.match(styles, /\.code-change-path \{[^}]*?text-overflow: ellipsis;[^}]*?white-space: nowrap;/);
});

test('重新展示内置编辑器时自动恢复当前会话已有终端', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');

  assert.match(workspace, /if \(!active \|\| !convId\) return undefined;/);
  assert.match(workspace, /workspaceTerminalList\(\)[\s\S]*?sessions\.some\(\(session\) => session\.id === convId\)[\s\S]*?setTerminalOpenConvId\(convId\)/);
  assert.match(workspace, /<TerminalPanel[\s\S]*?convId=\{convId\}[\s\S]*?open=\{terminalOpen\}/);
});
