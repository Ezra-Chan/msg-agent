import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import MonacoEditor, { DiffEditor, loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import cssWorker from 'monaco-editor/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/language/html/html.worker?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker?worker';

globalThis.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === 'json') return new jsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};

loader.config({ monaco });

const EDITOR_OPTIONS = Object.freeze({
  automaticLayout: true,
  bracketPairColorization: { enabled: true },
  cursorSmoothCaretAnimation: 'on',
  fixedOverflowWidgets: false,
  find: { addExtraSpaceOnTop: false },
  fontFamily: "'SFMono-Regular', Menlo, Monaco, Consolas, monospace",
  fontLigatures: true,
  fontSize: 13,
  guides: { bracketPairs: true, indentation: true },
  minimap: { enabled: false },
  occurrencesHighlight: 'singleFile',
  padding: { top: 10, bottom: 10 },
  renderLineHighlight: 'all',
  renderWhitespace: 'selection',
  scrollBeyondLastLine: false,
  selectionHighlight: true,
  smoothScrolling: true,
  stickyScroll: { enabled: true },
  wordWrap: 'off',
});

function languageForPath(filePath) {
  const fileName = String(filePath || '').split('/').pop().toLowerCase();
  const extension = fileName.includes('.') ? fileName.split('.').pop() : '';
  const languages = {
    c: 'c',
    cc: 'cpp',
    cpp: 'cpp',
    css: 'css',
    go: 'go',
    h: 'cpp',
    hpp: 'cpp',
    html: 'html',
    java: 'java',
    js: 'javascript',
    json: 'json',
    jsx: 'javascript',
    less: 'less',
    md: 'markdown',
    mdx: 'markdown',
    py: 'python',
    rb: 'ruby',
    rs: 'rust',
    scss: 'scss',
    sh: 'shell',
    sql: 'sql',
    ts: 'typescript',
    tsx: 'typescript',
    vue: 'html',
    xml: 'xml',
    yaml: 'yaml',
    yml: 'yaml',
  };
  if (fileName === 'dockerfile') return 'dockerfile';
  return languages[extension] || 'plaintext';
}

function emitSelection(editor, callback) {
  const selection = editor.getSelection();
  const model = editor.getModel();
  if (!selection || !model) return;
  const selectedText = model.getValueInRange(selection).slice(0, 4000);
  callback?.({
    startLine: selection.startLineNumber,
    endLine: selectedText && selection.endColumn === 1 && selection.endLineNumber > selection.startLineNumber
      ? selection.endLineNumber - 1 : selection.endLineNumber,
    selectedText,
  });
}

export const WorkspaceEditor = forwardRef(function WorkspaceEditor({
  filePath,
  value,
  onChange,
  onSave,
  onSelectionChange,
  theme,
}, ref) {
  const editorRef = useRef(null);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  useImperativeHandle(ref, () => ({
    focus: () => editorRef.current?.focus(),
    openFind: () => editorRef.current?.getAction('actions.find')?.run(),
    undo: () => editorRef.current?.trigger('toolbar', 'undo'),
    revealLocation(location) {
      const editor = editorRef.current;
      const model = editor?.getModel();
      if (!editor || !model || !location?.line) return;
      const start = {
        lineNumber: Math.max(1, location.line),
        column: Math.max(1, location.column || 1),
      };
      const startOffset = model.getOffsetAt(start);
      const end = model.getPositionAt(startOffset + Math.max(0, location.length || 0));
      const selection = new monaco.Selection(start.lineNumber, start.column, end.lineNumber, end.column);
      editor.setSelection(selection);
      editor.revealRangeInCenter(selection, monaco.editor.ScrollType.Smooth);
      editor.focus();
    },
  }), []);

  // 会话工作区传相对路径；用 msg-agent 打开的外部 .md 是绝对路径（含中文/空格），
  // 直接拼 file:/// 会变成 file:////tmp/... 触发 Monaco 的 URI 解析异常，这里交给 Uri.file 编码。
  const modelPath = String(filePath || '').startsWith('/')
    ? monaco.Uri.file(String(filePath)).toString()
    : `file:///${filePath}`;

  return (
    <MonacoEditor
      className="code-monaco-editor"
      height="100%"
      language={languageForPath(filePath)}
      path={modelPath}
      theme={theme}
      value={value}
      options={EDITOR_OPTIONS}
      onChange={(nextValue) => onChange(nextValue ?? '')}
      onMount={(editor) => {
        editorRef.current = editor;
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => onSaveRef.current?.());
        editor.onDidChangeCursorSelection(() => emitSelection(editor, onSelectionChange));
        emitSelection(editor, onSelectionChange);
      }}
    />
  );
});

export function WorkspaceDiffEditor({
  filePath,
  original,
  modified,
  onChange,
  onSave,
  onSelectionChange,
  theme,
}) {
  const diffEditorRef = useRef(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onSelectionChangeRef = useRef(onSelectionChange);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onSelectionChangeRef.current = onSelectionChange;

  useEffect(() => {
    const editor = diffEditorRef.current;
    if (!editor) return;
    const originalModel = editor.getOriginalEditor().getModel();
    const modifiedModel = editor.getModifiedEditor().getModel();
    if (originalModel && originalModel.getValue() !== original) originalModel.setValue(original);
    if (modifiedModel && modifiedModel.getValue() !== modified) modifiedModel.setValue(modified);
  }, [modified, original]);

  return (
    <DiffEditor
      className="code-monaco-editor"
      height="100%"
      language={languageForPath(filePath)}
      original={original}
      modified={modified}
      originalModelPath={`inmemory://diff/original/${filePath}`}
      modifiedModelPath={`inmemory://diff/modified/${filePath}`}
      theme={theme}
      options={{
        ...EDITOR_OPTIONS,
        diffAlgorithm: 'advanced',
        enableSplitViewResizing: true,
        hideUnchangedRegions: { enabled: false },
        ignoreTrimWhitespace: false,
        originalEditable: false,
        readOnly: false,
        renderIndicators: true,
        renderSideBySide: true,
      }}
      onMount={(editor) => {
        diffEditorRef.current = editor;
        editor.getOriginalEditor().getModel()?.setValue(original);
        editor.getModifiedEditor().getModel()?.setValue(modified);
        const modifiedEditor = editor.getModifiedEditor();
        modifiedEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => onSaveRef.current?.());
        modifiedEditor.onDidChangeModelContent(() => onChangeRef.current?.(modifiedEditor.getValue()));
        modifiedEditor.onDidChangeCursorSelection(() => emitSelection(modifiedEditor, onSelectionChangeRef.current));
      }}
    />
  );
}

export { languageForPath };
