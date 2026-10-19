'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('更改列表在平铺和树形视图中均支持右键查看源文件，左键仍打开对比', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const changeList = fs.readFileSync('app/renderer/src/components/ChangeFileList.jsx', 'utf8');

  assert.match(workspace, /<ChangeFileList[\s\S]*?files=\{group\.files\}[\s\S]*?activePath=\{diffFile \|\| selectedFile\}[\s\S]*?getFileMenu=\{changeFileMenu\}[\s\S]*?onOpen=\{openDiff\}/);
  assert.match(changeList, /<Dropdown menu=\{getFileMenu\(file\)\} trigger=\{\['contextMenu'\]\}>/);
  assert.equal((changeList.match(/getFileMenu=\{getFileMenu\}/g) || []).length, 2);
  assert.match(changeList, /onClick=\{\(\) => onOpen\(file\)\}/);
  assert.match(changeList, /onClick=\{\(\) => onStage\(action, file\)\}/);
});

test('查看源文件复用正常文件打开流程，使用当前路径并禁用已删除文件', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const statusSource = workspace.match(/const FILE_STATUS = Object\.freeze\([\s\S]*?\);/)[0];
  const menuSource = workspace.match(/const changeFileMenu = \(file\) => \(\{[\s\S]*?\n  \}\);/)[0];
  const opened = [];
  const { changeFileMenu, FILE_STATUS } = vm.runInNewContext(
    `${statusSource}\n${menuSource.replace('<FileOutlined />', 'null')}\n({ changeFileMenu, FILE_STATUS });`,
    { openFile: (filePath) => opened.push(filePath) },
  );

  for (const status of [FILE_STATUS.MODIFIED, FILE_STATUS.ADDED, FILE_STATUS.RENAMED]) {
    const file = { path: 'src/新的文件.js', oldPath: 'src/old.js', status };
    const menu = changeFileMenu(file);
    assert.equal(menu.items[0].label, '查看源文件');
    assert.equal(menu.items[0].disabled, false);
    menu.onClick();
    assert.equal(opened.at(-1), file.path);
  }
  const deletedMenu = changeFileMenu({ path: 'src/deleted.js', status: FILE_STATUS.DELETED });
  assert.equal(deletedMenu.items[0].disabled, true);
  assert.equal(opened.length, 3);
});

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
