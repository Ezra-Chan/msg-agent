'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

test('内置编辑器使用 Monaco 并支持 Markdown 预览', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const editor = fs.readFileSync('app/renderer/src/components/WorkspaceEditor.jsx', 'utf8');

  assert.match(workspace, /lazy\(\(\) => import\('\.\/WorkspaceEditor\.jsx'\)/);
  assert.match(workspace, /function MarkdownPreview[\s\S]*?mdBlock\(content\)/);
  assert.match(workspace, /import\('mermaid'\)/);
  assert.match(workspace, /scrollTopRef\.current/);
  assert.match(editor, /getAction\('actions\.find'\)/);
  assert.match(editor, /occurrencesHighlight: 'singleFile'/);
  assert.match(editor, /selectionHighlight: true/);
});

test('文件对比展示完整内容且右侧可编辑', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');
  const editor = fs.readFileSync('app/renderer/src/components/WorkspaceEditor.jsx', 'utf8');

  assert.match(workspace, /workspaceFileContents\(convId, filePath, oldPath\)/);
  assert.match(workspace, /<WorkspaceDiffEditor[\s\S]*?onChange=\{setContent\}/);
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
});

test('空改动隐藏变更区且搜索打开文件时展开文件树', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');

  assert.match(workspace, /workspace\?\.isRepo && changeCount > 0/);
  assert.match(workspace, /const revealFileInTree = useCallback/);
  assert.match(workspace, /revealFileInTree\(result\.file\.path\)/);
});

test('改动区提供 AI 提交信息生成入口', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/CodeWorkspace.jsx', 'utf8');

  assert.match(workspace, /workspaceGenerateCommitMessage\(convId\)/);
  assert.match(workspace, /根据当前改动生成提交信息/);
  assert.match(workspace, /placeholder="点击右上角生成提交信息"/);
});
