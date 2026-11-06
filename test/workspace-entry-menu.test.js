'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

test('文件树文件与文件夹右键菜单包含拷贝路径、Finder、重命名和删除', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');

  assert.match(workspace, /const ENTRY_ACTION = Object\.freeze\(\{[\s\S]*?COPY_RELATIVE_PATH: 'copy-relative-path'[\s\S]*?COPY_ABSOLUTE_PATH: 'copy-absolute-path'[\s\S]*?REVEAL: 'reveal'[\s\S]*?RENAME: 'rename'[\s\S]*?DELETE: 'delete'/);
  assert.match(workspace, /label: '拷贝相对路径'/);
  assert.match(workspace, /label: '拷贝绝对路径'/);
  assert.match(workspace, /label: REVEAL_LABEL/);
  assert.match(workspace, /label: '重命名'/);
  assert.match(workspace, /label: '删除', danger: true/);
  // 文件夹也要有菜单，不能再只给叶子节点
  assert.match(workspace, /const renderFileTitle = \(node\) => \(\s*<Dropdown menu=\{entryMenu\(node\)\} trigger=\{\['contextMenu'\]\}>/);
});

test('拷贝路径区分相对路径与绝对路径并写入剪贴板', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');

  assert.match(workspace, /const text = absolute \? absolutePathOf\(relativePath\) : relativePath/);
  assert.match(workspace, /await window\.agent\.copyText\(text\)/);
  assert.match(workspace, /message\.success\(absolute \? `已复制绝对路径：\$\{text\}` : `已复制相对路径：\$\{text\}`\)/);
});

test('右键菜单在 Finder 中打开、重命名和删除走工作区 IPC', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const ipc = fs.readFileSync('app/workspace-ipc.js', 'utf8');

  assert.match(workspace, /window\.agent\.workspaceRevealEntry\(convId, node\.key\)/);
  assert.match(workspace, /window\.agent\.workspaceRenameEntry\(convId, renameTarget\.key, name\)/);
  assert.match(workspace, /window\.agent\.workspaceDeleteEntry\(convId, node\.key\)/);
  assert.match(preload, /workspaceRevealEntry: \(id, relativePath\) => ipcRenderer\.invoke\('workspace:revealEntry', id, relativePath\)/);
  assert.match(preload, /workspaceRenameEntry: \(id, relativePath, nextName\) => ipcRenderer\.invoke\('workspace:renameEntry', id, relativePath, nextName\)/);
  assert.match(preload, /workspaceDeleteEntry: \(id, relativePath\) => ipcRenderer\.invoke\('workspace:deleteEntry', id, relativePath\)/);
  assert.match(ipc, /ipcMain\.handle\('workspace:renameEntry'[\s\S]*?workspaceFiles\.renameEntry\(cwd, relativePath, nextName\)/);
  assert.match(ipc, /ipcMain\.handle\('workspace:deleteEntry'[\s\S]*?await shell\.trashItem\(target\.absolutePath\)/);
  assert.match(ipc, /ipcMain\.handle\('workspace:revealEntry'[\s\S]*?shell\.showItemInFolder\(target\.absolutePath\)/);
});

test('已打开文件的标签右键菜单也支持拷贝路径和在 Finder 中打开', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const fileMenu = workspace.match(/const fileMenu = \(filePath\) => \(\{[\s\S]*?\n  \}\);/)?.[0] || '';

  assert.match(fileMenu, /ENTRY_ACTION\.ADD_TO_CONVERSATION/);
  assert.match(fileMenu, /ENTRY_ACTION\.COPY_RELATIVE_PATH/);
  assert.match(fileMenu, /ENTRY_ACTION\.COPY_ABSOLUTE_PATH/);
  assert.match(fileMenu, /ENTRY_ACTION\.REVEAL/);
  assert.match(fileMenu, /copyEntryPath\(filePath, false\)/);
  assert.match(fileMenu, /copyEntryPath\(filePath, true\)/);
  assert.match(fileMenu, /window\.agent\.workspaceRevealEntry\(convId, filePath\)/);
});

test('重命名或删除后同步已打开标签并刷新文件树', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');

  assert.match(workspace, /const moveOpenPaths = \(from, to\) =>[\s\S]*?setOpenFiles\(\(files\) => files\.map\(nextPath\)\)/);
  assert.match(workspace, /const dropOpenPaths = \(target\) =>[\s\S]*?clearEditorAfterDelete\(\)/);
  assert.match(workspace, /moveOpenPaths\(renameTarget\.key, result\.path\)[\s\S]*?await loadRoot\(\)/);
  assert.match(workspace, /dropOpenPaths\(node\.key\)[\s\S]*?await loadRoot\(\)/);
  assert.match(workspace, /const requestDeleteEntry = async \(node\) => \{[\s\S]*?await confirmDiscard\(\)[\s\S]*?okType: 'danger'[\s\S]*?移到废纸篓/);
  assert.match(workspace, /<Modal[\s\S]*?open=\{!!renameTarget\}[\s\S]*?onOk=\{submitRename\}/);
});
