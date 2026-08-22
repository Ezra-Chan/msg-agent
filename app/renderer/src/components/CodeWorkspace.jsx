import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App, Button, Empty, Input, Spin, Tree, Tooltip } from 'antd';
import {
  CloseOutlined,
  DownOutlined,
  FileOutlined,
  FolderOutlined,
  ReloadOutlined,
  SaveOutlined,
  SearchOutlined,
  UpOutlined,
} from '@ant-design/icons';
import { useResizable } from '../utils/useResizable.js';

const CODE_KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def', 'default',
  'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function',
  'if', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null', 'of', 'package', 'pass',
  'private', 'protected', 'public', 'raise', 'return', 'static', 'super', 'switch', 'this', 'throw',
  'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield',
]);

function nodeTitle(name, ignored) {
  return <span className={ignored ? 'code-tree-node is-ignored' : 'code-tree-node'}>{name}</span>;
}

function toTreeNodes(entries = []) {
  return entries.map((entry) => ({
    key: entry.path,
    name: entry.name,
    title: nodeTitle(entry.name, entry.ignored),
    ignored: !!entry.ignored,
    isLeaf: entry.type === 'file',
    icon: entry.type === 'file' ? <FileOutlined /> : <FolderOutlined />,
  }));
}

function replaceChildren(nodes, key, children) {
  return nodes.map((node) => {
    if (node.key === key) return { ...node, children };
    if (!node.children) return node;
    return { ...node, children: replaceChildren(node.children, key, children) };
  });
}

function buildSearchTree(entries = []) {
  const roots = [];
  const directories = new Map();

  for (const entry of entries) {
    const parts = entry.path.split('/');
    let children = roots;
    let parentPath = '';
    for (let index = 0; index < parts.length; index += 1) {
      const name = parts[index];
      const currentPath = parentPath ? `${parentPath}/${name}` : name;
      const isFile = index === parts.length - 1;
      if (isFile) {
        children.push({
          key: entry.path,
          name,
          title: nodeTitle(name, entry.ignored),
          ignored: !!entry.ignored,
          isLeaf: true,
          icon: <FileOutlined />,
        });
      } else {
        let directory = directories.get(currentPath);
        if (!directory) {
          directory = {
            key: currentPath,
            name,
            title: nodeTitle(name, false),
            isLeaf: false,
            icon: <FolderOutlined />,
            children: [],
          };
          directories.set(currentPath, directory);
          children.push(directory);
        }
        children = directory.children;
      }
      parentPath = currentPath;
    }
  }

  return roots;
}

function collectDirectoryKeys(nodes, result = []) {
  for (const node of nodes) {
    if (!node.isLeaf) {
      result.push(node.key);
      collectDirectoryKeys(node.children || [], result);
    }
  }
  return result;
}

function findOffsets(content, query) {
  if (!query) return [];
  const offsets = [];
  const source = content.toLocaleLowerCase();
  const keyword = query.toLocaleLowerCase();
  let start = 0;
  while (start <= source.length - keyword.length) {
    const index = source.indexOf(keyword, start);
    if (index < 0) break;
    offsets.push(index);
    start = index + Math.max(keyword.length, 1);
  }
  return offsets;
}

function syntaxType(filePath) {
  const fileName = String(filePath || '').split('/').pop().toLocaleLowerCase();
  const extension = fileName.split('.').pop();
  if (['html', 'htm', 'xml', 'svg', 'vue'].includes(extension)) return 'markup';
  if (['md', 'mdx'].includes(extension)) return 'markdown';
  if (fileName.includes('gitignore') || fileName.startsWith('.env') || ['py', 'rb', 'sh', 'bash', 'zsh', 'yaml', 'yml', 'toml', 'ini', 'conf'].includes(extension)) return 'hash-comment';
  if (['css', 'scss', 'less'].includes(extension)) return 'style';
  return 'code';
}

function tokenPattern(type) {
  if (type === 'markup') return /<!--[\s\S]*?-->|<\/?[A-Za-z][^>]*>|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?\b/g;
  if (type === 'markdown') return /^#{1,6}(?=\s)|`{1,3}[^`\n]+`{1,3}|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|_[^_\n]+_|^>\s.*$/gm;
  if (type === 'hash-comment') return /#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b[A-Za-z_$][\w$]*\b|\b(?:0x[\da-f]+|\d+(?:\.\d+)?)\b/g;
  if (type === 'style') return /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#[\da-fA-F]{3,8}\b|\b-?\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|s|ms)?\b|\b[A-Za-z-]+(?=\s*:)/g;
  return /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b[A-Za-z_$][\w$]*\b|\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?)\b/g;
}

function tokenClass(token, type) {
  if (token.startsWith('/*') || token.startsWith('//') || token.startsWith('<!--') || (type === 'hash-comment' && token.startsWith('#'))) return 'syntax-comment';
  if (type === 'markup' && token.startsWith('<')) return 'syntax-tag';
  if (type === 'markdown') {
    if (token.startsWith('#')) return 'syntax-heading';
    if (token.startsWith('`')) return 'syntax-string';
    if (token.startsWith('[')) return 'syntax-link';
    return 'syntax-emphasis';
  }
  if (/^["'`]/.test(token)) return 'syntax-string';
  if (/^(?:#?[\da-fA-F]{3,8}|-?\d)/.test(token)) return 'syntax-number';
  if (type === 'style' && /^[A-Za-z-]+$/.test(token)) return 'syntax-property';
  if (CODE_KEYWORDS.has(token)) return 'syntax-keyword';
  return 'syntax-identifier';
}

function highlightedContent(content, filePath) {
  const type = syntaxType(filePath);
  const pattern = tokenPattern(type);
  const parts = [];
  let cursor = 0;
  let match = pattern.exec(content);
  while (match) {
    if (match.index > cursor) parts.push(content.slice(cursor, match.index));
    parts.push(<span className={tokenClass(match[0], type)} key={`${match.index}-${parts.length}`}>{match[0]}</span>);
    cursor = match.index + match[0].length;
    match = pattern.exec(content);
  }
  if (cursor < content.length) parts.push(content.slice(cursor));
  if (content.endsWith('\n')) parts.push(' ');
  return parts;
}

function ResizeHandle({ dragging, ...props }) {
  return <div className={`code-resize-handle${dragging ? ' is-dragging' : ''}`} {...props} />;
}

export default function CodeWorkspace({ active, convId }) {
  const { message, modal } = App.useApp();
  const explorer = useResizable({ storageKey: 'codeExplorerW', defaultWidth: 250, min: 180, max: 520, dir: 1 });
  const editorRef = useRef(null);
  const highlightRef = useRef(null);
  const lineNumbersRef = useRef(null);
  const expandedKeysRef = useRef([]);
  const refreshSeqRef = useRef(0);
  const searchSeqRef = useRef(0);
  const [workspace, setWorkspace] = useState(null);
  const [treeData, setTreeData] = useState([]);
  const [expandedKeys, setExpandedKeys] = useState([]);
  const [loadedKeys, setLoadedKeys] = useState([]);
  const [treeQuery, setTreeQuery] = useState('');
  const [searchTreeData, setSearchTreeData] = useState([]);
  const [searchExpandedKeys, setSearchExpandedKeys] = useState([]);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [selectedFile, setSelectedFile] = useState('');
  const [content, setContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [loadingTree, setLoadingTree] = useState(false);
  const [searchingTree, setSearchingTree] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [saving, setSaving] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);

  const dirty = !!selectedFile && content !== savedContent;
  const matches = useMemo(() => findOffsets(content, searchQuery), [content, searchQuery]);
  const lineCount = useMemo(() => Math.max(1, content.split('\n').length), [content]);
  const highlighted = useMemo(() => highlightedContent(content, selectedFile), [content, selectedFile]);

  useEffect(() => {
    expandedKeysRef.current = [];
    refreshSeqRef.current += 1;
    searchSeqRef.current += 1;
    setTreeData([]);
    setExpandedKeys([]);
    setLoadedKeys([]);
    setTreeQuery('');
    setSelectedFile('');
    setContent('');
    setSavedContent('');
    setSearchOpen(false);
    setSearchQuery('');
  }, [convId]);

  const loadRoot = useCallback(async () => {
    if (!convId) return;
    const refreshSeq = ++refreshSeqRef.current;
    setLoadingTree(true);
    const [workspaceResult, rootResult] = await Promise.all([
      window.agent.workspaceInfo(convId),
      window.agent.workspaceListDirectory(convId, ''),
    ]);
    if (refreshSeq !== refreshSeqRef.current) return;
    setWorkspace(workspaceResult);
    if (!rootResult?.ok) {
      setLoadingTree(false);
      message.error(rootResult?.error || '仓库目录读取失败');
      return;
    }

    let nextTree = toTreeNodes(rootResult.entries);
    const restoredKeys = [];
    const sortedExpandedKeys = [...expandedKeysRef.current].sort((left, right) => left.split('/').length - right.split('/').length);
    for (const key of sortedExpandedKeys) {
      const result = await window.agent.workspaceListDirectory(convId, key);
      if (refreshSeq !== refreshSeqRef.current) return;
      if (!result?.ok) continue;
      nextTree = replaceChildren(nextTree, key, toTreeNodes(result.entries));
      restoredKeys.push(key);
    }
    setTreeData(nextTree);
    setLoadedKeys(restoredKeys);
    setLoadingTree(false);
  }, [convId, message]);

  useEffect(() => {
    if (!active || !convId) return;
    loadRoot();
  }, [active, convId, loadRoot]);

  useEffect(() => {
    if (!active || !convId || !treeQuery.trim()) {
      searchSeqRef.current += 1;
      setSearchTreeData([]);
      setSearchExpandedKeys([]);
      setSearchingTree(false);
      setSearchTruncated(false);
      return undefined;
    }

    const searchSeq = ++searchSeqRef.current;
    const timer = window.setTimeout(async () => {
      setSearchingTree(true);
      const result = await window.agent.workspaceSearchFiles(convId, treeQuery.trim());
      if (searchSeq !== searchSeqRef.current) return;
      setSearchingTree(false);
      if (!result?.ok) {
        message.error(result?.error || '文件搜索失败');
        return;
      }
      const nextTree = buildSearchTree(result.entries);
      setSearchTreeData(nextTree);
      setSearchExpandedKeys(collectDirectoryKeys(nextTree));
      setSearchTruncated(!!result.truncated);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [active, convId, message, treeQuery]);

  const confirmDiscard = useCallback(() => {
    if (!dirty) return Promise.resolve(true);
    return new Promise((resolve) => {
      modal.confirm({
        title: '放弃未保存的修改？',
        content: `“${selectedFile}”的修改尚未保存。`,
        okText: '放弃修改',
        okType: 'danger',
        cancelText: '继续编辑',
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
  }, [dirty, modal, selectedFile]);

  const openFile = useCallback(async (filePath) => {
    if (filePath === selectedFile) return;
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
    requestAnimationFrame(() => editorRef.current?.focus());
  }, [confirmDiscard, convId, message, selectedFile]);

  const closeFile = useCallback(async () => {
    if (!(await confirmDiscard())) return;
    setSelectedFile('');
    setContent('');
    setSavedContent('');
    setSearchOpen(false);
    setSearchQuery('');
  }, [confirmDiscard]);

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

  const syncSelectedFile = useCallback(async ({ force = false } = {}) => {
    if (!active || !convId || !selectedFile || (dirty && !force)) return;
    const result = await window.agent.workspaceReadFile(convId, selectedFile);
    if (!result?.ok) {
      if (force) {
        setSelectedFile('');
        setContent('');
        setSavedContent('');
      }
      return;
    }
    if (result.file.content !== savedContent) {
      setContent(result.file.content);
      setSavedContent(result.file.content);
    }
  }, [active, convId, dirty, savedContent, selectedFile]);

  useEffect(() => {
    if (!active || !selectedFile || dirty) return undefined;
    const timer = window.setInterval(() => syncSelectedFile(), 1200);
    return () => window.clearInterval(timer);
  }, [active, dirty, selectedFile, syncSelectedFile]);

  useEffect(() => {
    const handleWorkspaceChange = (event) => {
      if (event.detail?.convId !== convId) return;
      loadRoot();
      syncSelectedFile({ force: true });
    };
    window.addEventListener('workspace-files-changed', handleWorkspaceChange);
    return () => window.removeEventListener('workspace-files-changed', handleWorkspaceChange);
  }, [convId, loadRoot, syncSelectedFile]);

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
  }, [searchQuery, matches.length, selectMatch]);

  const handleEditorKeyDown = useCallback((event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === 's') {
      event.preventDefault();
      saveFile();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === 'f') {
      event.preventDefault();
      setSearchOpen(true);
      return;
    }
    if (event.key !== 'Tab') return;
    event.preventDefault();
    const start = event.currentTarget.selectionStart;
    const end = event.currentTarget.selectionEnd;
    const nextContent = `${content.slice(0, start)}  ${content.slice(end)}`;
    setContent(nextContent);
    requestAnimationFrame(() => {
      editorRef.current.selectionStart = start + 2;
      editorRef.current.selectionEnd = start + 2;
    });
  }, [content, saveFile]);

  const handleEditorScroll = useCallback((event) => {
    if (lineNumbersRef.current) lineNumbersRef.current.scrollTop = event.currentTarget.scrollTop;
    if (highlightRef.current) {
      highlightRef.current.scrollTop = event.currentTarget.scrollTop;
      highlightRef.current.scrollLeft = event.currentTarget.scrollLeft;
    }
  }, []);

  const visibleTreeData = treeQuery.trim() ? searchTreeData : treeData;
  const visibleExpandedKeys = treeQuery.trim() ? searchExpandedKeys : expandedKeys;
  const treeBusy = loadingTree || searchingTree;

  if (!convId) return <div className="code-workspace-empty"><Empty description="请先打开一个会话" /></div>;

  return (
    <div className="code-workspace">
      <aside
        className="code-explorer"
        ref={(node) => { explorer.panelRef.current = node || null; }}
        style={{ width: explorer.width, minWidth: explorer.width, maxWidth: explorer.width, flex: `0 0 ${explorer.width}px` }}
      >
        <div className="code-explorer-header">
          <div className="code-explorer-title" title={workspace?.cwd || ''}>
            {workspace?.cwd?.split('/').pop() || '资源管理器'}
          </div>
          <Tooltip title="刷新目录">
            <Button type="text" size="small" icon={<ReloadOutlined />} loading={loadingTree} onClick={loadRoot} />
          </Tooltip>
        </div>
        <div className="code-tree-search">
          <Input
            allowClear
            size="small"
            prefix={<SearchOutlined />}
            placeholder="筛选仓库文件"
            value={treeQuery}
            onChange={(event) => setTreeQuery(event.target.value)}
          />
        </div>
        {searchTruncated && <div className="code-search-hint">仅显示前 500 个结果</div>}
        <div className="code-tree-scroll">
          <Spin spinning={treeBusy} size="small">
            {visibleTreeData.length ? (
              <Tree
                blockNode
                showIcon
                loadData={treeQuery.trim() ? undefined : loadDirectory}
                loadedKeys={treeQuery.trim() ? undefined : loadedKeys}
                onLoad={(keys) => setLoadedKeys(keys)}
                treeData={visibleTreeData}
                expandedKeys={visibleExpandedKeys}
                selectedKeys={selectedFile ? [selectedFile] : []}
                onExpand={(keys) => {
                  if (treeQuery.trim()) {
                    setSearchExpandedKeys(keys);
                  } else {
                    expandedKeysRef.current = keys;
                    setExpandedKeys(keys);
                  }
                }}
                onSelect={(_, { node }) => node.isLeaf && openFile(node.key)}
              />
            ) : !treeBusy && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={treeQuery ? '未找到文件' : '暂无文件'} />}
          </Spin>
        </div>
        <ResizeHandle dragging={explorer.dragging} {...explorer.handleProps} />
      </aside>

      <main className="code-editor-panel">
        {selectedFile ? (
          <>
            <div className="code-editor-toolbar">
              <div className="code-editor-file" title={selectedFile}>
                <FileOutlined />
                <span>{selectedFile}</span>
                {dirty && <i title="有未保存修改" />}
                <Button type="text" size="small" icon={<CloseOutlined />} onClick={closeFile} aria-label="关闭文件" />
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
                  value={searchQuery}
                  placeholder="查找"
                  onChange={(event) => setSearchQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') setSearchOpen(false);
                    if (event.key === 'Enter') selectMatch(matchIndex + (event.shiftKey ? -1 : 1));
                  }}
                />
                <span className="code-find-count">{searchQuery ? `${matches.length ? matchIndex + 1 : 0}/${matches.length}` : '0/0'}</span>
                <Button type="text" size="small" icon={<UpOutlined />} disabled={!matches.length} onClick={() => selectMatch(matchIndex - 1)} aria-label="上一个匹配" />
                <Button type="text" size="small" icon={<DownOutlined />} disabled={!matches.length} onClick={() => selectMatch(matchIndex + 1)} aria-label="下一个匹配" />
                <Button type="text" size="small" icon={<CloseOutlined />} onClick={() => setSearchOpen(false)} aria-label="关闭查找" />
              </div>
            )}

            <Spin spinning={loadingFile} wrapperClassName="code-editor-spinner">
              <div className="code-editor-body">
                <pre ref={lineNumbersRef} className="code-line-numbers" aria-hidden="true">
                  {Array.from({ length: lineCount }, (_, index) => index + 1).join('\n')}
                </pre>
                <div className="code-editor-code">
                  <pre ref={highlightRef} className="code-editor-highlight" aria-hidden="true">{highlighted}</pre>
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
              </div>
            </Spin>
            <div className="code-editor-status">
              <span>{dirty ? '已修改' : '已保存'}</span>
              <span>{lineCount} 行</span>
            </div>
          </>
        ) : (
          <div className="code-workspace-empty"><Empty description="从左侧选择文件开始编辑" /></div>
        )}
      </main>
    </div>
  );
}
