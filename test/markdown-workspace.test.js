'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { registerMarkdownIpc } = require('../app/markdown-ipc');

test('Markdown IPC 提供读取、保存、文件选择与监听', async () => {
  const handlers = new Map();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-markdown-ipc-'));
  const file = path.join(dir, 'doc.md');
  fs.writeFileSync(file, '# hi', 'utf8');
  const sender = { id: 1, isDestroyed: () => false, send: () => {}, once: () => {} };

  registerMarkdownIpc({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [file] }) },
    getMainWindow: () => null,
  });

  assert.deepEqual([...handlers.keys()].sort(), ['markdown:pick', 'markdown:read', 'markdown:unwatch', 'markdown:watch', 'markdown:write']);
  assert.equal((await handlers.get('markdown:read')({ sender }, file)).file.content, '# hi');
  assert.equal((await handlers.get('markdown:write')({ sender }, file, '# saved')).ok, true);
  assert.equal(fs.readFileSync(file, 'utf8'), '# saved');
  assert.equal((await handlers.get('markdown:pick')({ sender })).file.path, fs.realpathSync(file));
  const watched = await handlers.get('markdown:read')({ sender }, file);
  assert.equal((await handlers.get('markdown:watch')({ sender }, file, {
    mtimeMs: watched.file.mtimeMs,
    size: watched.file.size,
  })).ok, true);
  assert.equal((await handlers.get('markdown:unwatch')({ sender }, file)).ok, true);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('打开中的 Markdown 文件更新后通知渲染进程刷新', async () => {
  const handlers = new Map();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-markdown-watch-'));
  const file = path.join(dir, 'doc.md');
  fs.writeFileSync(file, '# v1', 'utf8');
  let resolveChange;
  const changed = new Promise((resolve) => { resolveChange = resolve; });
  const sender = {
    id: 1,
    isDestroyed: () => false,
    once: () => {},
    send: (channel, filePath) => { if (channel === 'markdown:file-changed') resolveChange(filePath); },
  };
  registerMarkdownIpc({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    dialog: { showOpenDialog: async () => ({ canceled: true }) },
    getMainWindow: () => null,
  });

  const initial = await handlers.get('markdown:read')({ sender }, file);
  await handlers.get('markdown:watch')({ sender }, file, {
    mtimeMs: initial.file.mtimeMs,
    size: initial.file.size,
  });
  let timer;
  try {
    fs.writeFileSync(file, '# v2 updated', 'utf8');
    const changedPath = await Promise.race([
      changed,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('等待文件更新通知超时')), 3000); }),
    ]);
    assert.equal(changedPath, fs.realpathSync(file));
  } finally {
    clearTimeout(timer);
    await handlers.get('markdown:unwatch')({ sender }, file);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('拖入新标签页的 .md 直接复用该页签并支持编辑、预览和实时预览', () => {
  const browser = fs.readFileSync('app/renderer/src/components/BrowserWorkspace.jsx', 'utf8');
  const app = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');
  const tabs = fs.readFileSync('app/renderer/src/components/WorkspaceTabs.jsx', 'utf8');
  const workspace = fs.readFileSync('app/renderer/src/components/MarkdownWorkspace.jsx', 'utf8');
  const preview = fs.readFileSync('app/renderer/src/components/MarkdownPreview.jsx', 'utf8');
  const constants = fs.readFileSync('app/renderer/src/constants/workspace.js', 'utf8');

  // 新标签页接受 .md 拖放，并用 webUtils 拿到真实路径
  assert.match(browser, /onDragOver=\{handleMarkdownDragOver\}/);
  assert.match(browser, /onDrop=\{handleMarkdownDrop\}/);
  assert.match(browser, /!activeTab\?\.url && !activeTab\?\.loading/);
  assert.match(browser, /window\.agent\.getPathForFile\?\.\(file\)/);
  assert.match(browser, /只支持拖入 Markdown 文件（\.md \/ \.markdown \/ \.mdx）/);
  assert.match(browser, /把 \.md 文件拖到这里，即可编辑并实时预览/);
  assert.match(browser, /onOpenMarkdownFiles\?\.\(paths, \{ tabId: browserState\.activeTabId \}\)/);
  assert.match(browser, /onPickMarkdown\?\.\(browserState\.activeTabId\)/);

  // 文档工作区：编辑 + 预览 + 编辑时实时预览（分栏）
  assert.match(constants, /DOC: 'doc'/);
  assert.match(workspace, /MARKDOWN_VIEW_MODE = Object\.freeze\(\{ SPLIT: 'split', EDIT: 'edit', PREVIEW: 'preview' \}\)/);
  assert.match(workspace, /useDeferredValue\(content\)/);
  assert.match(workspace, /<WorkspaceEditor[\s\S]*?onChange=\{\(value\) => patchDoc\(activeDoc\.path, \{ content: value \}\)\}/);
  assert.match(workspace, /<LivePreview content=\{activeDoc\.content\} theme=\{monacoTheme\}/);
  assert.match(workspace, /expectedMtimeMs: doc\.mtimeMs/);
  assert.match(workspace, /result\?\.code === 'STALE'/);
  assert.match(workspace, /onAllClosed\?\.\(\)/);
  assert.match(preview, /mdBlock\(content\)/);

  // 文档复用原新页签，不再额外固定一个 Markdown 页签
  assert.match(tabs, /docTabs/);
  assert.match(tabs, /docsByTabId\.get\(tab\.id\)/);
  assert.match(tabs, /doc\.tabId/);
  assert.match(tabs, /workspace-tab doc/);
  assert.match(tabs, /onCloseDocTab\(doc\.path\)/);
  assert.match(workspace, /tabId: doc\.tabId/);
  assert.match(workspace, /unbindTabs/);
  assert.match(app, /openMany\(paths, \{ tabId: options\.tabId \}\)/);
  assert.match(app, /const doc = docTabsRef\.current\.find\(\(item\) => item\.tabId === tabId\)/);
  assert.match(app, /markdownRef\.current\?\.unbindTabs\?\.\(orphanedTabIds\)/);
  assert.match(app, /<MarkdownWorkspace[\s\S]*?ref=\{markdownRef\}/);
  assert.match(app, /workspace === WORKSPACE\.DOC \? 'flex' : 'none'/);
  assert.match(app, /window\.agent\?\.markdown\?\.ready\?\.\(\)/);

  const css = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  assert.doesNotMatch(css, /\.workspace-tab-list > \.workspace-tab\.doc \{ flex: 0 1 180px/);
});

test('Markdown 分栏可拖拽改变左右宽度并记住宽度', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/MarkdownWorkspace.jsx', 'utf8');
  const css = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  const hook = fs.readFileSync('app/renderer/src/utils/useResizable.js', 'utf8');

  assert.match(workspace, /useResizable\(\{\s*storageKey: 'markdownDocPreviewW'/);
  assert.match(workspace, /dir: -1/);
  // 拖拽手柄必须是预览面板的子节点，预览面板是定位父级，手柄才能贴在两栏分界线上
  assert.match(workspace, /className="markdown-doc-preview-pane"[\s\S]*?markdown-doc-resize[\s\S]*?\.\.\.preview\.handleProps/);
  assert.match(workspace, /role="separator"/);
  assert.match(css, /\.markdown-doc-resize \{[^}]*position: absolute/);
  assert.match(css, /\.markdown-doc-body\.mode-split \.markdown-doc-preview-pane \{ max-width: 70%; \}/);
  assert.match(hook, /localStorage\.setItem\(storageKey/);
});

test('已打开的 Markdown 文档会跟随磁盘更新并保护未保存内容', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/MarkdownWorkspace.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');

  assert.match(preload, /watch: \(file, version\) => ipcRenderer\.invoke\('markdown:watch'/);
  assert.match(preload, /unwatch: \(file\) => ipcRenderer\.invoke\('markdown:unwatch'/);
  assert.match(preload, /onFileChanged:[\s\S]*?ipcRenderer\.on\('markdown:file-changed'/);
  assert.match(workspace, /markdown\?\.onFileChanged\?\.\(\(filePath\) =>/);
  assert.match(workspace, /result\.file\.content === current\.content/);
  assert.match(workspace, /if \(isDirty\(current\)\)/);
  assert.match(workspace, /当前未保存内容已保留/);
  assert.match(workspace, /content: result\.file\.content/);
  assert.match(workspace, /savedContent: result\.file\.content/);
  assert.match(workspace, /markdown\?\.watch\?\.\(file\.path, \{ mtimeMs: file\.mtimeMs, size: file\.size \}\)/);
  assert.match(workspace, /markdown\?\.unwatch\?\.\(filePath\)/);
});

test('Finder「打开方式」通过文件关联与 open-file 接入', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const association = (pkg.build.fileAssociations || []).find((item) => item.ext.includes('md'));
  assert.ok(association, '需要在 electron-builder 里声明 .md 文件关联');
  assert.deepEqual(association.ext, ['md', 'markdown', 'mdx']);
  assert.equal(association.role, 'Editor');
  assert.equal(association.rank, 'Alternate');

  const main = fs.readFileSync('app/main.js', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  assert.match(main, /app\.on\('open-file', \(event, filePath\) => \{[\s\S]*?event\.preventDefault\(\)/);
  assert.match(main, /const pendingMarkdownFiles = \[\]/);
  assert.match(main, /function flushMarkdownFiles\(\)/);
  assert.match(main, /ipcMain\.handle\('markdown:ready'/);
  assert.match(main, /mainWindow\.webContents\.send\('markdown:open-file', filePath\)/);
  assert.match(main, /findMarkdownFilesInArgv\(process\.argv\)/);
  assert.match(preload, /markdown: \{[\s\S]*?onOpenFile:[\s\S]*?ipcRenderer\.on\('markdown:open-file'/);

  const doc = fs.readFileSync('lib/markdown-doc.js', 'utf8');
  assert.match(doc, /MARKDOWN_EXTENSIONS = Object\.freeze\(\['\.md', '\.markdown', '\.mdx'\]\)/);
  assert.match(doc, /code: 'STALE'/);
});
