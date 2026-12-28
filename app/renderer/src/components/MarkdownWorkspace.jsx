import React, { forwardRef, lazy, Suspense, useCallback, useDeferredValue, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { App, Button, Empty, Segmented, Spin, Tooltip } from 'antd';
import {
  CloseOutlined,
  EditOutlined,
  EyeOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  FolderOutlined,
  SaveOutlined,
  SplitCellsOutlined,
} from '@ant-design/icons';
import MarkdownPreview from './MarkdownPreview.jsx';
import { useResizable } from '../utils/useResizable.js';

const WorkspaceEditor = lazy(() => import('./WorkspaceEditor.jsx').then((module) => ({ default: module.WorkspaceEditor })));

export const MARKDOWN_VIEW_MODE = Object.freeze({ SPLIT: 'split', EDIT: 'edit', PREVIEW: 'preview' });
const VIEW_MODE_STORAGE_KEY = 'markdownDocViewMode';

function storedViewMode() {
  const saved = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
  return Object.values(MARKDOWN_VIEW_MODE).includes(saved) ? saved : MARKDOWN_VIEW_MODE.SPLIT;
}

function isDirty(doc) {
  return !!doc && doc.content !== doc.savedContent;
}

// 实时预览：大文档每次按键都重排会卡，用 useDeferredValue 让编辑器优先响应输入。
function LivePreview({ content, theme }) {
  const deferredContent = useDeferredValue(content);
  return <MarkdownPreview content={deferredContent} theme={theme} className="code-markdown-preview markdown-doc-preview" />;
}

const MarkdownWorkspace = forwardRef(function MarkdownWorkspace({ onDocsChange, onActiveChange, onAllClosed }, ref) {
  const { message, modal } = App.useApp();
  const [docs, setDocs] = useState([]);
  const [activePath, setActivePath] = useState('');
  const [viewMode, setViewMode] = useState(storedViewMode);
  const [loadingPath, setLoadingPath] = useState('');
  const [savingPath, setSavingPath] = useState('');
  const docsRef = useRef(docs);
  docsRef.current = docs;
  const watchedPathsRef = useRef(new Set());
  const warnedVersionsRef = useRef(new Map());
  const activeDoc = useMemo(() => docs.find((doc) => doc.path === activePath) || null, [docs, activePath]);
  const monacoTheme = document.documentElement.style.colorScheme === 'dark' ? 'vs-dark' : 'vs';
  const preview = useResizable({
    storageKey: 'markdownDocPreviewW',
    defaultWidth: Math.max(320, Math.round(window.innerWidth * 0.34)),
    min: 260,
    maxRatio: 0.7,
    lockWidth: false,
    dir: -1,
  });

  useEffect(() => {
    onDocsChange?.(docs.map((doc) => ({ path: doc.path, name: doc.name, dirty: isDirty(doc), tabId: doc.tabId || '' })));
  }, [docs, onDocsChange]);

  useEffect(() => {
    onActiveChange?.(activePath);
  }, [activePath, onActiveChange]);

  const patchDoc = useCallback((filePath, patch) => {
    setDocs((current) => current.map((doc) => (doc.path === filePath ? { ...doc, ...patch } : doc)));
  }, []);

  const reloadDocument = useCallback(async (filePath) => {
    if (!docsRef.current.some((doc) => doc.path === filePath)) return;
    let result;
    try {
      result = await window.agent.markdown.read(filePath);
    } catch (_) {
      return;
    }
    if (!result?.ok) return;

    const current = docsRef.current.find((doc) => doc.path === filePath);
    if (!current || result.file.mtimeMs < current.mtimeMs) return;
    if (result.file.content === current.content) {
      if (current.savedContent !== result.file.content || current.mtimeMs !== result.file.mtimeMs) {
        patchDoc(current.path, {
          name: result.file.name,
          savedContent: result.file.content,
          mtimeMs: result.file.mtimeMs,
          size: result.file.size,
        });
      }
      warnedVersionsRef.current.delete(current.path);
      return;
    }
    if (isDirty(current)) {
      if (warnedVersionsRef.current.get(current.path) !== result.file.mtimeMs) {
        warnedVersionsRef.current.set(current.path, result.file.mtimeMs);
        message.warning(`「${current.name}」已在外部更新，当前未保存内容已保留`);
      }
      return;
    }

    warnedVersionsRef.current.delete(current.path);
    patchDoc(current.path, {
      name: result.file.name,
      content: result.file.content,
      savedContent: result.file.content,
      mtimeMs: result.file.mtimeMs,
      size: result.file.size,
    });
  }, [message, patchDoc]);

  useEffect(() => {
    const unsubscribe = window.agent?.markdown?.onFileChanged?.((filePath) => { void reloadDocument(filePath); });
    return () => unsubscribe?.();
  }, [reloadDocument]);

  useEffect(() => () => {
    for (const filePath of watchedPathsRef.current) {
      window.agent?.markdown?.unwatch?.(filePath)?.catch?.(() => {});
    }
    watchedPathsRef.current.clear();
  }, []);

  const addDocument = useCallback((file) => {
    if (!watchedPathsRef.current.has(file.path)) {
      watchedPathsRef.current.add(file.path);
      window.agent?.markdown?.watch?.(file.path, { mtimeMs: file.mtimeMs, size: file.size })?.catch?.(() => {});
    }
    setDocs((current) => {
      if (current.some((doc) => doc.path === file.path)) return current;
      const tabId = String(file.tabId || '');
      const rest = tabId ? current.map((doc) => (doc.tabId === tabId ? { ...doc, tabId: '' } : doc)) : current;
      return [...rest, {
        path: file.path,
        name: file.name,
        content: file.content,
        savedContent: file.content,
        mtimeMs: file.mtimeMs,
        size: file.size,
        tabId,
      }];
    });
    setActivePath(file.path);
  }, []);

  const removeDocument = useCallback((filePath) => {
    watchedPathsRef.current.delete(filePath);
    warnedVersionsRef.current.delete(filePath);
    window.agent?.markdown?.unwatch?.(filePath)?.catch?.(() => {});
    const next = docsRef.current.filter((doc) => doc.path !== filePath);
    setDocs(next);
    setActivePath((current) => (current === filePath ? (next[0]?.path || '') : current));
    if (!next.length) onAllClosed?.();
  }, [onAllClosed]);

  const requestClose = useCallback((filePath) => {
    const doc = docsRef.current.find((item) => item.path === filePath);
    if (!doc) return;
    if (!isDirty(doc)) {
      removeDocument(filePath);
      return;
    }
    modal.confirm({
      title: '放弃未保存的修改？',
      content: `「${doc.name}」还有未保存的修改，关闭后会丢失。`,
      okText: '放弃修改',
      okType: 'danger',
      cancelText: '取消',
      centered: true,
      onOk: () => removeDocument(filePath),
    });
  }, [modal, removeDocument]);

  const open = useCallback(async (filePath, options = {}) => {
    const existing = docsRef.current.find((doc) => doc.path === filePath);
    if (existing) {
      const tabId = String(options.tabId || '');
      if (tabId && !existing.tabId) {
        patchDoc(existing.path, { tabId });
        setActivePath(existing.path);
        return { ok: true, file: { ...existing, tabId } };
      }
      setActivePath(existing.path);
      return { ok: true, file: existing };
    }
    setLoadingPath(filePath);
    let result;
    try {
      result = await window.agent.markdown.read(filePath);
    } catch (error) {
      result = { ok: false, error: error.message };
    } finally {
      setLoadingPath('');
    }
    if (!result?.ok) {
      message.error(result?.error || '无法打开该 Markdown 文件');
      return result || { ok: false };
    }
    const file = { ...result.file, tabId: String(options.tabId || '') };
    addDocument(file);
    return { ok: true, file };
  }, [addDocument, message, patchDoc]);

  const openMany = useCallback(async (filePaths, options = {}) => {
    const list = Array.isArray(filePaths) ? filePaths : [filePaths];
    let opened = 0;
    let last = { ok: false, error: '没有可打开的文件' };
    let pendingTabId = String(options.tabId || '');
    for (const filePath of list.filter(Boolean)) {
      last = await open(filePath, pendingTabId ? { tabId: pendingTabId } : {});
      if (last?.ok) {
        opened += 1;
        if (pendingTabId && last.file?.tabId === pendingTabId) pendingTabId = '';
      }
    }
    return opened ? { ok: true, opened } : last;
  }, [open]);

  const save = useCallback(async (filePath, options = {}) => {
    const doc = docsRef.current.find((item) => item.path === filePath);
    if (!doc) return { ok: false, error: '文档已关闭' };
    const snapshot = doc.content;
    setSavingPath(filePath);
    let result;
    try {
      result = await window.agent.markdown.write(doc.path, snapshot, {
        expectedMtimeMs: doc.mtimeMs,
        force: options.force === true,
      });
    } catch (error) {
      result = { ok: false, error: error.message };
    } finally {
      setSavingPath('');
    }
    if (!result?.ok) {
      if (result?.code === 'STALE') {
        modal.confirm({
          title: '文件已在外部修改',
          content: `${result.error}。仍要用当前内容覆盖吗？`,
          okText: '覆盖保存',
          okType: 'danger',
          cancelText: '取消',
          centered: true,
          onOk: () => save(filePath, { force: true }),
        });
      } else {
        message.error(result?.error || '保存失败');
      }
      return result;
    }
    // 保存期间用户继续输入时保留 dirty 状态，只把保存时刻的快照记为已保存内容。
    patchDoc(filePath, { savedContent: snapshot, mtimeMs: result.mtimeMs, size: result.size });
    message.success(`「${doc.name}」已保存`);
    return result;
  }, [message, modal, patchDoc]);

  const pick = useCallback(async (options = {}) => {
    let result;
    try {
      result = await window.agent.markdown.pick();
    } catch (error) {
      result = { ok: false, error: error.message };
    }
    if (result?.canceled) return result;
    if (!result?.ok) {
      message.error(result?.error || '打开文件失败');
      return result;
    }
    addDocument({ ...result.file, tabId: String(options.tabId || '') });
    return result;
  }, [addDocument, message]);

  const unbindTabs = useCallback((tabIds) => {
    const ids = new Set((Array.isArray(tabIds) ? tabIds : [tabIds]).filter(Boolean));
    if (!ids.size) return;
    setDocs((current) => current.map((doc) => (ids.has(doc.tabId) ? { ...doc, tabId: '' } : doc)));
  }, []);

  useImperativeHandle(ref, () => ({
    open,
    openMany,
    pick,
    save,
    select: setActivePath,
    close: requestClose,
    unbindTabs,
    hasDocuments: () => docsRef.current.length > 0,
  }), [open, openMany, pick, save, requestClose, unbindTabs]);

  const changeViewMode = useCallback((next) => {
    setViewMode(next);
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, next);
  }, []);

  const viewOptions = [
    { value: MARKDOWN_VIEW_MODE.SPLIT, icon: <SplitCellsOutlined />, label: '分栏' },
    { value: MARKDOWN_VIEW_MODE.EDIT, icon: <EditOutlined />, label: '编辑' },
    { value: MARKDOWN_VIEW_MODE.PREVIEW, icon: <EyeOutlined />, label: '预览' },
  ];

  const showEditor = viewMode !== MARKDOWN_VIEW_MODE.PREVIEW;
  const showPreview = viewMode !== MARKDOWN_VIEW_MODE.EDIT;

  return (
    <div className="markdown-doc-workspace">
      <header className="markdown-doc-toolbar">
        <div className="markdown-doc-heading">
          <span className="markdown-doc-icon"><FileTextOutlined /></span>
          <strong className="markdown-doc-name" title={activeDoc?.path || ''}>{activeDoc?.name || 'Markdown 文档'}</strong>
          {isDirty(activeDoc) && <span className="markdown-doc-dirty">未保存</span>}
          {activeDoc?.path && <span className="markdown-doc-path" title={activeDoc.path}>{activeDoc.path}</span>}
        </div>
        <div className="markdown-doc-actions">
          <Segmented
            size="small"
            value={viewMode}
            options={viewOptions}
            onChange={changeViewMode}
            aria-label="Markdown 视图模式"
          />
          <Tooltip title="打开 Markdown 文件">
            <Button type="text" icon={<FolderOpenOutlined />} aria-label="打开 Markdown 文件" onClick={pick} />
          </Tooltip>
          <Tooltip title="保存 · ⌘S">
            <Button
              type="text"
              icon={<SaveOutlined />}
              aria-label="保存 Markdown 文件"
              disabled={!activeDoc || !isDirty(activeDoc)}
              loading={savingPath === activeDoc?.path}
              onClick={() => activeDoc && save(activeDoc.path)}
            />
          </Tooltip>
          <Tooltip title="在 Finder 中显示">
            <Button
              type="text"
              icon={<FolderOutlined />}
              aria-label="在 Finder 中显示"
              disabled={!activeDoc}
              onClick={() => activeDoc && window.agent.showItemInFolder(activeDoc.path)}
            />
          </Tooltip>
          <Tooltip title="关闭当前文档">
            <Button type="text" icon={<CloseOutlined />} aria-label="关闭当前文档" disabled={!activeDoc} onClick={() => activeDoc && requestClose(activeDoc.path)} />
          </Tooltip>
        </div>
      </header>
      {!activeDoc ? (
        <div className="markdown-doc-empty">
          {loadingPath ? <Spin tip="正在读取 Markdown…" /> : (
            <Empty description="把 .md 文件拖进新标签页，或从本地选择文件">
              <Button type="primary" icon={<FolderOpenOutlined />} onClick={pick}>打开 Markdown 文件</Button>
            </Empty>
          )}
        </div>
      ) : (
        <div className={`markdown-doc-body mode-${viewMode}`}>
          {showEditor && (
            <div className="markdown-doc-editor">
              <Suspense fallback={<div className="markdown-doc-loading"><Spin /></div>}>
                <WorkspaceEditor
                  filePath={activeDoc.path}
                  value={activeDoc.content}
                  theme={monacoTheme}
                  onChange={(value) => patchDoc(activeDoc.path, { content: value })}
                  onSave={() => save(activeDoc.path)}
                />
              </Suspense>
            </div>
          )}
          {showPreview && (
            <div
              ref={preview.panelRef}
              className="markdown-doc-preview-pane"
              style={showEditor ? { width: preview.width, flex: `0 0 ${preview.width}px` } : undefined}
            >
              {showEditor && (
                <div
                  className={`markdown-doc-resize${preview.dragging ? ' is-dragging' : ''}`}
                  role="separator"
                  aria-label="左右拖动调整编辑与预览宽度"
                  aria-orientation="vertical"
                  {...preview.handleProps}
                />
              )}
              <LivePreview content={activeDoc.content} theme={monacoTheme} />
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export default MarkdownWorkspace;
