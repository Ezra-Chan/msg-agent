import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App, Button, Empty, Input, Spin, Tree, Tooltip } from 'antd';
import {
  CloseOutlined,
  FileOutlined,
  FolderOpenOutlined,
  FolderOutlined,
  ReloadOutlined,
  SaveOutlined,
  SearchOutlined,
} from '@ant-design/icons';

function toTreeNodes(entries = []) {
  return entries.map((entry) => ({
    key: entry.path,
    title: entry.name,
    isLeaf: entry.type === 'file',
    icon: entry.type === 'file' ? <FileOutlined /> : <FolderOutlined />,
  }));
}

function replaceChildren(nodes, key, children) {
  return nodes.map((node) => {
    if (node.key === key) return { ...node, children, icon: <FolderOpenOutlined /> };
    if (!node.children) return node;
    return { ...node, children: replaceChildren(node.children, key, children) };
  });
}

function filterTree(nodes, query) {
  if (!query) return nodes;
  const keyword = query.toLocaleLowerCase();
  return nodes.reduce((result, node) => {
    const children = node.children ? filterTree(node.children, query) : undefined;
    if (String(node.title).toLocaleLowerCase().includes(keyword) || children?.length) {
      result.push({ ...node, children });
    }
    return result;
  }, []);
}

function findOffsets(content, query) {
  if (!query) return [];
  const source = content.toLocaleLowerCase();
  const keyword = query.toLocaleLowerCase();
  const offsets = [];
  let start = 0;
  while (start <= source.length - keyword.length) {
    const index = source.indexOf(keyword, start);
    if (index < 0) break;
    offsets.push(index);
    start = index + Math.max(keyword.length, 1);
  }
  return offsets;
}

export default function CodeWorkspace({ active, convId }) {
  const { message, modal } = App.useApp();
  const editorRef = useRef(null);
  const lineNumbersRef = useRef(null);
  const [workspace, setWorkspace] = useState(null);
  const [treeData, setTreeData] = useState([]);
  const [treeQuery, setTreeQuery] = useState('');
  const [selectedFile, setSelectedFile] = useState('');
  const [content, setContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [loadingTree, setLoadingTree] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [saving, setSaving] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);

  const dirty = selectedFile && content !== savedContent;
  const matches = useMemo(() => findOffsets(content, searchQuery), [content, searchQuery]);
  const visibleTreeData = useMemo(() => filterTree(treeData, treeQuery.trim()), [treeData, treeQuery]);
  const lineCount = useMemo(() => Math.max(1, content.split('\n').length), [content]);

  const loadRoot = useCallback(async () => {
    if (!convId) return;
    setLoadingTree(true);
    const [workspaceResult, directoryResult] = await Promise.all([
      window.agent.workspaceInfo(convId),
      window.agent.workspaceListDirectory(convId, ''),
    ]);
    setLoadingTree(false);
    setWorkspace(workspaceResult);
    if (!directoryResult?.ok) {
      setTreeData([]);
      message.error(directoryResult?.error || '仓库目录读取失败');
      return;
    }
    setTreeData(toTreeNodes(directoryResult.entries));
  }, [convId, message]);

  useEffect(() => {
    if (!active || !convId) return;
    loadRoot();
  }, [active, convId, loadRoot]);

  useEffect(() => {
    setWorkspace(null);
    setTreeData([]);
    setSelectedFile('');
    setContent('');
    setSavedContent('');
    setTreeQuery('');
    setSearchQuery('');
  }, [convId]);

  const confirmDiscard = useCallback(() => {
    if (!dirty) return Promise.resolve(true);
    return new Promise((resolve) => {
      modal.confirm({
        title: '放弃未保存的修改？',
        content: `“${selectedFile}”的修改尚未保存。`,
        okText: '放弃修改',
        okButtonProps: { danger: true },
        cancelText: '继续编辑',
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
  }, [dirty, modal, selectedFile]);

  const openFile = useCallback(async (filePath) => {
    if (!filePath || filePath === selectedFile) return;
    if (!(await confirmDiscard())) return;
    setLoadingFile(true);
    const result = await window.agent.workspaceReadFile(convId, filePath);
    setLoadingFile(false);
    if (!result?.ok) {
      message.error(result?.error || '文件读取失败');
      return;
    }
    setSelectedFile(result.file.path);
    setContent(result.file.content);
    setSavedContent(result.file.content);
    setSearchQuery('');
    setMatchIndex(0);
  }, [confirmDiscard, convId, message, selectedFile]);

  const loadDirectory = useCallback(async (node) => {
    if (node.children) return;
    const result = await window.agent.workspaceListDirectory(convId, node.key);
    if (!result?.ok) {
      message.error(result?.error || '目录读取失败');
      return;
    }
    setTreeData((current) => replaceChildren(current, node.key, toTreeNodes(result.entries)));
  }, [convId, message]);

  const saveFile = useCallback(async () => {
    if (!selectedFile || !dirty || saving) return;
    setSaving(true);
    const result = await window.agent.workspaceWriteFile(convId, selectedFile, content);
    setSaving(false);
    if (!result?.ok) {
      message.error(result?.error || '文件保存失败');
      return;
    }
    setSavedContent(content);
    message.success('文件已保存');
  }, [content, convId, dirty, message, saving, selectedFile]);

  const selectMatch = useCallback((nextIndex) => {
    if (!matches.length || !editorRef.current) return;
    const normalized = (nextIndex + matches.length) % matches.length;
    const start = matches[normalized];
    setMatchIndex(normalized);
    requestAnimationFrame(() => {
      editorRef.current.focus();
      editorRef.current.setSelectionRange(start, start + searchQuery.length);
    });
  }, [matches, searchQuery.length]);

  useEffect(() => {
    setMatchIndex(0);
    if (searchQuery && matches.length) selectMatch(0);
  }, [searchQuery]);

  function handleEditorKeyDown(event) {
    const commandKey = event.metaKey || event.ctrlKey;
    if (commandKey && event.key.toLocaleLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
      saveFile();
      return;
    }
    if (commandKey && event.key.toLocaleLowerCase() === 'f') {
      event.preventDefault();
      event.stopPropagation();
      setSearchOpen(true);
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      const editor = event.currentTarget;
      const next = `${content.slice(0, editor.selectionStart)}  ${content.slice(editor.selectionEnd)}`;
      const cursor = editor.selectionStart + 2;
      setContent(next);
      requestAnimationFrame(() => editor.setSelectionRange(cursor, cursor));
    }
  }

  function handleEditorScroll(event) {
    if (lineNumbersRef.current) lineNumbersRef.current.scrollTop = event.currentTarget.scrollTop;
  }

  if (!convId) {
    return <div className="code-workspace-empty"><Empty description="请先打开一个会话" /></div>;
  }

  return (
    <div className="code-workspace">
      <aside className="code-explorer">
        <div className="code-explorer-header">
          <div className="code-explorer-title" title={workspace?.cwd || ''}>
            <span>资源管理器</span>
            <strong>{workspace?.label || workspace?.projectId || '当前仓库'}</strong>
          </div>
          <Tooltip title="刷新目录">
            <Button type="text" size="small" icon={<ReloadOutlined />} loading={loadingTree} onClick={loadRoot} />
          </Tooltip>
        </div>
        <Input
          className="code-tree-search"
          allowClear
          size="small"
          prefix={<SearchOutlined />}
          placeholder="筛选已加载文件"
          value={treeQuery}
          onChange={(event) => setTreeQuery(event.target.value)}
        />
        <div className="code-tree-wrap">
          <Spin spinning={loadingTree} size="small">
            {visibleTreeData.length ? (
              <Tree
                blockNode
                showIcon
                loadData={loadDirectory}
                treeData={visibleTreeData}
                selectedKeys={selectedFile ? [selectedFile] : []}
                onSelect={(_, { node }) => node.isLeaf && openFile(node.key)}
              />
            ) : !loadingTree && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无文件" />}
          </Spin>
        </div>
        <div className="code-workspace-path" title={workspace?.cwd || ''}>{workspace?.cwd || '正在读取工作区…'}</div>
      </aside>

      <main className="code-editor-panel">
        {selectedFile ? (
          <>
            <div className="code-editor-toolbar">
              <div className="code-editor-file" title={selectedFile}>
                <FileOutlined />
                <span>{selectedFile}</span>
                {dirty && <i title="有未保存修改" />}
              </div>
              <div className="code-editor-actions">
                <Tooltip title="查找文本 (⌘/Ctrl+F)">
                  <Button type="text" size="small" icon={<SearchOutlined />} onClick={() => setSearchOpen((value) => !value)} />
                </Tooltip>
                <Tooltip title="保存 (⌘/Ctrl+S)">
                  <Button type="text" size="small" icon={<SaveOutlined />} disabled={!dirty} loading={saving} onClick={saveFile} />
                </Tooltip>
              </div>
            </div>
            {searchOpen && (
              <div className="code-find-bar">
                <Input
                  autoFocus
                  allowClear
                  size="small"
                  placeholder="在当前文件中查找"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  onPressEnter={(event) => selectMatch(matchIndex + (event.shiftKey ? -1 : 1))}
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape') return;
                    event.stopPropagation();
                    setSearchOpen(false);
                    editorRef.current?.focus();
                  }}
                />
                <span>{searchQuery ? `${matches.length ? matchIndex + 1 : 0}/${matches.length}` : '0/0'}</span>
                <Button type="text" size="small" icon={<CloseOutlined />} onClick={() => setSearchOpen(false)} />
              </div>
            )}
            <Spin spinning={loadingFile} wrapperClassName="code-editor-spinner">
              <div className="code-editor-body">
                <pre ref={lineNumbersRef} className="code-line-numbers" aria-hidden="true">
                  {Array.from({ length: lineCount }, (_, index) => index + 1).join('\n')}
                </pre>
                <textarea
                  ref={editorRef}
                  className="code-editor-input"
                  aria-label={`编辑 ${selectedFile}`}
                  spellCheck={false}
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  onKeyDown={handleEditorKeyDown}
                  onScroll={handleEditorScroll}
                />
              </div>
            </Spin>
            <div className="code-editor-status">
              <span>{dirty ? '已修改' : '已保存'}</span>
              <span>UTF-8</span>
              <span>{lineCount} 行</span>
            </div>
          </>
        ) : (
          <div className="code-workspace-empty">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="从左侧目录选择文件开始编辑" />
          </div>
        )}
      </main>
    </div>
  );
}
