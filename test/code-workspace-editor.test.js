'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

test('内置编辑器使用 Monaco 并支持 Markdown 预览', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const markdownPreview = fs.readFileSync('app/renderer/src/components/MarkdownPreview.jsx', 'utf8');
  const editor = fs.readFileSync('app/renderer/src/components/WorkspaceEditor.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(workspace, /lazy\(\(\) => import\('\.\/WorkspaceEditor\.jsx'\)/);
  assert.match(workspace, /import MarkdownPreview from '\.\/MarkdownPreview\.jsx'/);
  assert.match(markdownPreview, /mdBlock\(content\)/);
  assert.match(markdownPreview, /markdown-body \$\{className\}/);
  assert.match(markdownPreview, /tabIndex=\{0\}/);
  assert.match(markdownPreview, /event\.target\.closest\('a\.md-link'\)[\s\S]*?event\.preventDefault\(\)[\s\S]*?openLink\(href\)/);
  assert.match(markdownPreview, /import\('mermaid'\)/);
  assert.match(markdownPreview, /mermaid\.render\(/);
  assert.match(markdownPreview, /setRenderedHtml\(root\.innerHTML\)/);
  assert.match(markdownPreview, /scrollTopRef\.current/);
  assert.match(editor, /getAction\('actions\.find'\)/);
  assert.match(editor, /monaco\.Uri\.file\(String\(filePath\)\)\.toString\(\)/);
  assert.match(editor, /fixedOverflowWidgets: false/);
  assert.match(styles, /\.monaco-hover[\s\S]*?pointer-events: none/);
  assert.match(styles, /\.find-widget \.button[\s\S]*?display: inline-flex[\s\S]*?width: 20px[\s\S]*?height: 20px[\s\S]*?justify-content: center/);
  assert.match(editor, /occurrencesHighlight: 'singleFile'/);
  assert.match(editor, /selectionHighlight: true/);
});

test('编辑器选区随发送消息保存，并在用户消息下显示文件、行号及代码', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const editor = fs.readFileSync('app/renderer/src/components/WorkspaceEditor.jsx', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');

  assert.match(workspace, /end > start && value\[end - 1\] === '\\n'/);
  assert.match(editor, /selection\.endColumn === 1 && selection\.endLineNumber > selection\.startLineNumber/);
  assert.match(main, /editorContext: extraOpts\.editorContext\?\.selectedText \? extraOpts\.editorContext : null/);
  assert.match(main, /editorContext: editorContext\?\.selectedText \? editorContext : null/);
  assert.match(chat, /editorContext=\{m\.editorContext\}/);
  assert.match(chat, /editorContext=\{item\.editorContext\}/);
  assert.match(chat, /<details className="message-editor-selection">[\s\S]*?第\{editorContext\.startLine[\s\S]*?<pre>\{editorContext\.selectedText\}<\/pre>/);
});

test('文件树和已打开标签支持右键添加文件到当前会话附件', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');

  assert.match(workspace, /const renderFileTitle = \(node\) => \(\s*<Dropdown menu=\{entryMenu\(node\)\} trigger=\{\['contextMenu'\]\}>/);
  assert.equal([...workspace.matchAll(/titleRender=\{renderFileTitle\}/g)].length, 2);
  assert.match(workspace, /<Dropdown menu=\{fileMenu\(activeWorkspaceFile\)\} trigger=\{\['contextMenu'\]\}>/);
  assert.match(workspace, /<Dropdown key=\{filePath\} menu=\{fileMenu\(filePath\)\} trigger=\{\['contextMenu'\]\}>/);
  assert.match(workspace, /workspace\.cwd\.replace\(/);
  assert.match(workspace, /pending\.some\(\(attachment\) => attachment\.path === absolutePath\)/);
  assert.match(workspace, /state\.setPendingAttachments\(convId, \[\.\.\.pending, \{ name: filePath\.split\('\/'\)\.pop\(\), path: absolutePath \}\]\)/);
  assert.match(chat, /pendingAttachmentsByConv\[currentConvId \|\| ''\]/);
});

test('文件对比展示完整内容且右侧可编辑', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const editor = fs.readFileSync('app/renderer/src/components/WorkspaceEditor.jsx', 'utf8');

  assert.match(workspace, /workspaceFileContents\(convId, filePath, oldPath, activeRepository\?\.cwd\)/);
  assert.match(workspace, /<WorkspaceDiffEditor[\s\S]*?onChange=\{setDiffContent\}/);
  assert.match(workspace, /diffFile \? \([\s\S]*?aria-label=\{`关闭 \$\{diffFile\} 对比`\}/);
  assert.doesNotMatch(workspace, /diffFile \? \([\s\S]*?code-editor-actions[\s\S]*?<WorkspaceDiffEditor/);
  assert.match(editor, /hideUnchangedRegions: \{ enabled: false \}/);
  assert.match(editor, /originalEditable: false/);
  assert.match(editor, /readOnly: false/);
  assert.match(editor, /originalModel\.getValue\(\) !== original/);
  assert.match(workspace, /!loadingDiff \? <Suspense/);
});

test('文件改动、文件树和提交记录支持拖拽调整高度', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  assert.match(workspace, /codeChangesH/);
  assert.match(workspace, /codeHistoryH/);
  assert.match(workspace, /调整文件改动区域高度/);
  assert.match(workspace, /调整文件树和提交记录区域高度/);
  assert.match(workspace, /const \[changesOpen, setChangesOpen\] = useState\(true\)/);
  assert.match(workspace, /const \[filesOpen, setFilesOpen\] = useState\(true\)/);
  assert.match(workspace, /setChangesOpen\(\(value\) => !value\)/);
  assert.match(workspace, /setFilesOpen\(\(value\) => !value\)/);
  assert.match(workspace, /<div className="code-explorer-section-title[^"]*">[\s\S]*?<button type="button" className="code-explorer-section-toggle"/);
  assert.match(workspace, /<button type="button" className="code-history-title code-files-title"[\s\S]*?>[\s\S]*?<span><DownOutlined \/>文件<\/span>/);
  assert.doesNotMatch(workspace, /className="code-explorer-section-title code-explorer-section-toggle code-files-title"/);
});

test('空改动隐藏变更区且搜索打开文件时展开文件树', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');

  assert.match(workspace, /gitWorkspace\?\.isRepo && changeCount > 0/);
  assert.match(workspace, /const revealFileInTree = useCallback/);
  assert.match(workspace, /revealFileInTree\(result\.file\.path\)/);
});

test('文件树直开不重复展开且提交记录默认收起', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');
  assert.match(workspace, /const openFile = useCallback\(async \(filePath, location = null, skipDiscard = false, revealInTree = true\)/);
  assert.match(workspace, /filePath === selectedFile[\s\S]*?if \(revealInTree\) revealFileInTree\(filePath\)/);
  assert.match(workspace, /if \(revealInTree\) revealFileInTree\(result\.file\.path\)/);
  assert.match(workspace, /onSelect=\{\(_, \{ node \}\) => node\.isLeaf \? openFile\(node\.key, null, false, false\)/);
  assert.match(workspace, /defaultHeight: Math\.max\(70, Math\.round\(window\.innerHeight \* 0\.2\)\)/);
  assert.match(workspace, /const \[historyOpen, setHistoryOpen\] = useState\(false\)/);
  assert.match(styles, /\.code-history-title\.code-files-title\s*\{[\s\S]*?border-top:/);
});

test('改动区提供 AI 提交信息生成入口', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');

  assert.match(workspace, /workspaceGenerateCommitMessage\(convId, activeRepository\?\.cwd\)/);
  assert.match(workspace, /gitWorkspace\?\.stagedFiles\?\.length[\s\S]*?请先暂存需要提交的改动/);
  assert.match(workspace, /根据当前改动生成提交信息/);
  assert.match(workspace, /<textarea[\s\S]*?className="code-commit-input"/);
  assert.match(workspace, /placeholder=\{commitPlaceholder\}/);
  assert.match(workspace, /消息（按 \$\{COMMIT_SHORTCUT\}/);
  assert.match(workspace, /if \(!gitWorkspace\?\.stagedFiles\?\.length\) \{\s*message\.warning\('请先暂存需要提交的改动'\);/);
  assert.match(workspace, /workspaceGitAction\(convId, GIT_ACTION\.COMMIT, \{ message: value \}, activeRepository\?\.cwd\)/);
  assert.match(workspace, /className="code-commit-button"[\s\S]*?icon=\{<CheckOutlined \/>\}/);
  assert.match(workspace, /disabled=\{!commitMessage\.trim\(\) \|\| !stagedFiles\.length\}/);
});

test('暂存或取消暂存文件不会清空已填写的提交信息', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');

  assert.doesNotMatch(workspace, /changeFingerprint/);
  assert.doesNotMatch(workspace, /useEffect\(\(\) => \{\s*setCommitMessage\(''\);\s*\}, \[[^\]]*(?:stagedFiles|unstagedFiles|changeFingerprint)/);
});

test('多仓库工作区按当前仓库展示状态并隔离 Git 操作和文件路径', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  assert.match(workspace, /aria-label="当前 Git 仓库"/);
  assert.match(workspace, /const activeRepository = repositories\.find/);
  assert.match(workspace, /const gitWorkspace = activeRepository \|\| workspace/);
  assert.match(workspace, /workspaceGitHistory\(convId, 50, nextRepositoryCwd \|\| undefined\)/);
  assert.match(workspace, /workspaceGitStage\(convId, action, file\?\.path, file\?\.oldPath, activeRepository\?\.cwd\)/);
  assert.match(workspace, /workspaceFileContents\(convId, filePath, oldPath, activeRepository\?\.cwd\)/);
  assert.match(workspace, /workspaceWriteFile\(convId, activeWorkspaceFile, nextContent\)/);
  assert.match(workspace, /const activeWorkspaceFile = diffFile \? workspaceFilePath\(diffFile\) : selectedFile/);
});

test('全局文件搜索默认平铺并在关闭时清空查询', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(workspace, /useState\(FILE_SEARCH_VIEW\.FLAT\)/);
  assert.match(workspace, /平铺展示/);
  assert.match(workspace, /树形展示/);
  assert.match(workspace, /onCancel=\{\(\) => \{[\s\S]*?setTreeQuery\(''\)/);
  assert.match(styles, /\.code-file-search-flat button[\s\S]*?display: flex/);
  assert.match(styles, /\.code-editor-tabs::\-webkit-scrollbar[\s\S]*?display: none/);
});

test('内置编辑器支持位图预览和 SVG 代码预览双栏', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(workspace, /selectedFileKind === 'image'/);
  assert.match(workspace, /URL\.createObjectURL\(new Blob\(\[content\], \{ type: 'image\/svg\+xml' \}\)\)/);
  assert.match(workspace, /URL\.revokeObjectURL\(objectUrl\)/);
  assert.match(workspace, /svgPreviewUrl \? <Image src=\{svgPreviewUrl\}/);
  assert.match(workspace, /classNames=\{\{ root: 'code-editor-spinner' \}\}/);
  assert.doesNotMatch(workspace, /wrapperClassName="code-editor-spinner"/);
  assert.match(workspace, /className="code-image-preview"[\s\S]*?<Image/);
  assert.match(workspace, /className="code-svg-workspace"[\s\S]*?className="code-svg-source"[\s\S]*?className="code-svg-preview"/);
  assert.match(workspace, /preview=\{\{ scaleStep: 0\.25 \}\}/);
  assert.match(chat, /import \{[\s\S]*?Image[\s\S]*?\} from 'antd'/);
  assert.match(chat, /<Image\.PreviewGroup[\s\S]*?items=\{\[\{ src: attachmentPreview\.dataUrl, alt: attachmentPreview\.name \}\]\}[\s\S]*?open: true[\s\S]*?scaleStep: 0\.25,[\s\S]*?minScale: 0\.25,[\s\S]*?maxScale: 8/);
  assert.match(chat, /onOpenChange: \(open\) => \{ if \(!open\) setAttachmentPreview\(null\); \}/);
  assert.doesNotMatch(chat, /imageRender:/);
  assert.doesNotMatch(chat, /className="attachment-preview"/);
  assert.match(styles, /\.code-svg-workspace[\s\S]*?grid-template-columns: repeat\(2/);
  assert.match(styles, /\.code-editor-spinner[\s\S]*?width: 100%[\s\S]*?height: 100%/);
});

test('终端面板支持新建、切换和独立关闭多个终端', () => {
  const terminal = fs.readFileSync('app/renderer/src/components/TerminalPanel.jsx', 'utf8');
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const background = fs.readFileSync('app/renderer/src/components/BackgroundTerminals.jsx', 'utf8');
  const app = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const ipc = fs.readFileSync('app/workspace-ipc.js', 'utf8');
  assert.match(terminal, /<Tooltip title="新建终端">[\s\S]*?<PlusOutlined \/>/);
  assert.match(terminal, /const createTerminal = useCallback\(\(\) => \{[\s\S]*?window\.crypto\.randomUUID\(\)[\s\S]*?selectTerminal\(terminalId\)/);
  assert.match(terminal, /workspaceTerminalStart\(convId,[\s\S]*?\}, terminalId\)/);
  assert.match(terminal, /role="tablist"[\s\S]*?aria-label="终端列表"/);
  assert.match(terminal, /code-terminal-tabs-resize[\s\S]*?onDoubleClick=\{\(\) => tabs\.setWidth\(tabs\.width > 0 \? 0 : TERMINAL_TABS_WIDTH\)\}/);
  assert.match(terminal, /role="tab"[\s\S]*?aria-selected=\{item\.id === activeTerminalId\}/);
  assert.match(terminal, /onClick=\{\(\) => selectTerminal\(item\.id\)\}/);
  assert.match(terminal, /closeTerminal\(item\.id\)/);
  assert.match(terminal, /<Tooltip title="关闭终端">[\s\S]*?<CloseOutlined \/>/);
  assert.match(terminal, /const closeTerminal = useCallback\(async \(terminalId = activeTerminalIdRef\.current\) => \{[\s\S]*?workspaceTerminalStop\(terminalId\)[\s\S]*?const remaining = terminalsRef\.current\.filter[\s\S]*?onClose\(\)/);
  assert.match(terminal, /workspaceTerminalDetach\(terminalId\)/);
  assert.match(background, /openConv\(terminal\.conversationId \|\| terminal\.id\)/);
  assert.match(background, /detail: \{ terminalId: terminal\.id \}/);
  assert.match(app, /const revealTerminal = \(event\) => \{[\s\S]*?code-workspace:open-terminal', \{ detail: event\.detail \}/);
  assert.match(preload, /workspaceTerminalStart: \(id, dimensions, terminalId\)/);
  assert.match(ipc, /terminalManager\.start\(event\.sender, id, cwd, dimensions, terminalId\)/);
  assert.match(ipc, /stopTerminal: \(sender, id\) => terminalManager\.stopConversation\(sender, id\)/);
  assert.doesNotMatch(terminal, /<Tooltip title="隐藏终端">/);
  assert.match(workspace, /<Tooltip title=\{terminalOpen \? '隐藏终端' : '打开终端'\}>[\s\S]*?setTerminalOpenConvId\(\(value\) => value === convId \? '' : convId\)/);
});

test('切换会话时先隐藏旧终端面板', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  assert.match(workspace, /const \[terminalOpenConvId, setTerminalOpenConvId\] = useState\(''\);/);
  assert.match(workspace, /const terminalOpen = !!convId && terminalOpenConvId === convId;/);
  assert.match(workspace, /setTerminalOpenConvId\(''\);\n  \}, \[convId\]\);/);
  assert.match(workspace, /const openTerminal = \(\) => setTerminalOpenConvId\(convId\);/);
  assert.match(workspace, /<TerminalPanel[\s\S]*?convId=\{convId\}[\s\S]*?open=\{terminalOpen\}/);
});
