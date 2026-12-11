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
    { openFile: (filePath) => opened.push(filePath), workspaceFilePath: (filePath) => filePath },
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
  assert.match(changeList, /<Tree[\s\S]*?expandedKeys=\{expandedKeys\}[\s\S]*?titleRender=/);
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

test('单文件改动的连续父目录合并为一层展示', async () => {
  const { buildChangeFileTree } = await import('../app/renderer/src/utils/changeFileTree.mjs');
  const tree = buildChangeFileTree([
    { path: 'Itms-front/src/pages/changeRequest/components/ChangeRequestSearch/index.js', status: 'M' },
  ]);

  assert.equal(tree.length, 1);
  assert.equal(tree[0].name, 'Itms-front/src/pages/changeRequest/components/ChangeRequestSearch');
  assert.equal(tree[0].isLeaf, false);
  assert.equal(tree[0].children.length, 1);
  assert.equal(tree[0].children[0].path, 'Itms-front/src/pages/changeRequest/components/ChangeRequestSearch/index.js');
});

test('更改文件树复用文件树的层级布局，树形视图文件名不换行并省略溢出', () => {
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
  assert.match(styles, /\.code-change-name \{[^}]*?text-overflow: ellipsis;[^}]*?white-space: nowrap;/);
  assert.match(styles, /\.code-change-dir \{[^}]*?text-overflow: ellipsis;[^}]*?white-space: nowrap;/);
});

test('更改文件树可点击文件夹名称展开或收起，并保留已有展开状态', () => {
  const changeList = fs.readFileSync('app/renderer/src/components/ChangeFileList.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');
  assert.match(changeList, /const \[expandedKeys, setExpandedKeys\] = useState\(\(\) => directoryKeys\)/);
  assert.match(changeList, /previousDirectoryKeysRef/);
  assert.match(changeList, /expandedKeys=\{expandedKeys\}/);
  assert.match(changeList, /onExpand=\{setExpandedKeys\}/);
  assert.match(changeList, /className="code-change-directory code-change-directory-toggle"/);
  assert.match(changeList, /aria-expanded=\{expandedKeys\.includes\(node\.key\)\}/);
  assert.match(changeList, /onClick=\{\(event\) => \{ event\.stopPropagation\(\); toggleDirectory\(node\.key\); \}\}/);
  assert.doesNotMatch(changeList, /defaultExpandAll/);
  assert.match(styles, /\.code-change-directory-toggle \{[^}]*?cursor: pointer;/);
});

test('重新展示内置编辑器时自动恢复当前会话已有终端', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');

  assert.match(workspace, /if \(!active \|\| !convId\) return undefined;/);
  assert.match(workspace, /workspaceTerminalList\(\)[\s\S]*?sessions\.some\(\(session\) => \(session\.conversationId \|\| session\.id\) === convId\)[\s\S]*?setTerminalOpenConvId\(convId\)/);
  assert.match(workspace, /<TerminalPanel[\s\S]*?convId=\{convId\}[\s\S]*?open=\{terminalOpen\}/);
});
test('更改面板按 VS Code 风格重做：轻量按钮、文本域提交框、状态右对齐', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const changeList = fs.readFileSync('app/renderer/src/components/ChangeFileList.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  // 平铺/树形切换不再使用大色块 primary，改为轻量图标 + 选中底色
  assert.doesNotMatch(workspace, /changeView === FILE_SEARCH_VIEW\.(FLAT|TREE) \? 'primary' : 'text'/);
  assert.match(workspace, /className=\{`code-change-view-button/);
  assert.match(styles, /\.code-change-view-button\.ant-btn\.is-active \{[^}]*?background: color-mix/);

  // 资源管理器顶部按钮同样改为轻量选中态，避免出现突兀的实心方块
  assert.doesNotMatch(workspace, /terminalOpen \? 'primary' : 'text'/);
  assert.match(workspace, /className=\{`code-explorer-action\$\{terminalOpen \? ' is-active' : ''\}`\}/);

  // 提交区改为 VS Code 风格：两行文本域 + 整行提交按钮，快捷键随平台变化
  assert.match(workspace, /<textarea[\s\S]*?className="code-commit-input"/);
  assert.match(workspace, /placeholder=\{commitPlaceholder\}/);
  assert.match(workspace, /className="code-commit-button"[\s\S]*?>提交<\/Button>/);
  assert.match(workspace, /const COMMIT_SHORTCUT = window\.agent\?\.platform === 'darwin' \? '⌘Enter' : 'Ctrl\+Enter'/);

  // 面板内按钮尺寸统一，不再混用 23/24/32px
  assert.match(styles, /\.code-change-view-button\.ant-btn \{[^}]*?width: 22px;[^}]*?height: 22px;/);
  assert.match(styles, /\.code-change-stage-all\.ant-btn \{[^}]*?width: 20px;[^}]*?height: 20px;/);
  assert.match(styles, /\.code-commit-button\.ant-btn \{[^}]*?height: 26px;/);

  // 文件名 + 弱化目录 + 右侧状态字母
  assert.match(changeList, /<span className="code-change-name">\{name\}<\/span>/);
  assert.match(changeList, /<span className="code-change-dir" title=\{dir\}>\{dir\}<\/span>/);
  assert.match(changeList, /<span className=\{`code-change-status \$\{status\.className\}`\}[^>]*>\{file\.status\}<\/span>/);

  // git 状态色跟随明暗主题，不再硬编码高饱和色值
  assert.match(styles, /--code-change-added: light-dark\(/);
  assert.match(styles, /--code-change-modified: light-dark\(/);
  assert.match(styles, /--code-change-deleted: light-dark\(/);
});

test('暂存的更改与更改分组可折叠，折叠后隐藏文件列表', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(workspace, /const \[collapsedChangeGroups, setCollapsedChangeGroups\] = useState\(\{\}\)/);
  assert.match(workspace, /const toggleChangeGroup = \(key\) => \{\s*setCollapsedChangeGroups\(\(value\) => \(\{ \.\.\.value, \[key\]: !value\[key\] \}\)\);\s*\};/);
  assert.match(workspace, /const collapsed = !!collapsedChangeGroups\[group\.key\];/);
  assert.match(workspace, /className=\{`code-change-group\$\{collapsed \? ' is-collapsed' : ''\}`\}/);
  assert.match(workspace, /className="code-change-group-toggle"[\s\S]*?aria-expanded=\{!collapsed\}[\s\S]*?onClick=\{\(\) => toggleChangeGroup\(group\.key\)\}/);
  assert.match(workspace, /\{collapsed \? null : <ChangeFileList/);

  // 「暂存全部」按钮在标题右侧，独立于折叠按钮，折叠时仍可点击
  assert.match(workspace, /code-change-group-toggle[\s\S]*?<\/button>\s*<Tooltip title=\{`\$\{group\.actionTitle\}全部更改`\}>/);

  assert.match(styles, /\.code-change-group\.is-collapsed \.code-change-group-toggle \.anticon-down \{[^}]*?rotate\(-90deg\)/);
  assert.match(styles, /\.code-change-group-toggle \{[^}]*?cursor: pointer;/);
});

test('平铺列表文件名独占一行，目录换行弱化展示，不再挤压文件名', () => {
  const changeList = fs.readFileSync('app/renderer/src/components/ChangeFileList.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(changeList, /className=\{`code-change-file-main\$\{tree \? ' is-tree' : ''\}`\}/);
  assert.match(changeList, /<span className="code-change-path">\s*<span className="code-change-name">\{name\}<\/span>\s*\{!tree && dir \? <span className="code-change-dir" title=\{dir\}>\{dir\}<\/span> : null\}/);

  // 平铺：两行网格（文件名一行、目录一行），树形：单行三列
  assert.match(styles, /\.code-change-file-main \{[^}]*?grid-template-columns: minmax\(0, 1fr\) auto;[^}]*?grid-template-rows: auto auto;/);
  assert.match(styles, /\.code-change-file-main\.is-tree \{[^}]*?grid-template-columns: minmax\(0, 1fr\) auto 14px;[^}]*?grid-template-rows: auto;/);
  assert.match(styles, /\.code-change-path \{[^}]*?flex-direction: column;[^}]*?grid-row: 1 \/ span 2;/);
  assert.match(styles, /\.code-change-file-main\.is-tree \.code-change-path \{[^}]*?grid-row: 1;/);
  assert.match(styles, /\.code-change-dir \{[^}]*?font-size: 10px;/);

  // 空间仍不够时换行显示全名，而不是省略
  assert.match(styles, /\.code-change-file-main:not\(\.is-tree\) \.code-change-name \{[^}]*?overflow-wrap: anywhere;[^}]*?white-space: normal;/);
});
