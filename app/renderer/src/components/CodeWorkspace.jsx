import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App, Button, Dropdown, Empty, Image, Input, Modal, Select, Spin, Tree, Tooltip } from 'antd';
import {
  ApartmentOutlined,
  CheckOutlined,
  CodeOutlined,
  CloseOutlined,
  CopyOutlined,
  DeleteOutlined,
  DiffOutlined,
  DownOutlined,
  EditOutlined,
  EyeOutlined,
  FileOutlined,
  FolderOpenOutlined,
  FolderOutlined,
  HistoryOutlined,
  LoadingOutlined,
  MinusOutlined,
  PaperClipOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  SaveOutlined,
  SearchOutlined,
  SwapOutlined,
  UnorderedListOutlined,
  UndoOutlined,
  UpOutlined,
} from '@ant-design/icons';
import { useResizable, useResizableHeight } from '../utils/useResizable.js';
import { fmtSize } from '../utils/format.js';
import { quickOpenKey } from '../utils/quickOpenKeys.mjs';
import { useStore } from '../store.js';
import TerminalPanel from './TerminalPanel.jsx';
import ChangeFileList from './ChangeFileList.jsx';
import MarkdownPreview from './MarkdownPreview.jsx';

const WorkspaceEditor = lazy(() => import('./WorkspaceEditor.jsx').then((module) => ({ default: module.WorkspaceEditor })));
const WorkspaceDiffEditor = lazy(() => import('./WorkspaceEditor.jsx').then((module) => ({ default: module.WorkspaceDiffEditor })));

const FILE_STATUS = Object.freeze({
  ADDED: 'A',
  MODIFIED: 'M',
  DELETED: 'D',
  RENAMED: 'R',
});

const FILE_STATUS_META = Object.freeze({
  [FILE_STATUS.ADDED]: { label: '新增', className: 'is-added' },
  [FILE_STATUS.MODIFIED]: { label: '修改', className: 'is-modified' },
  [FILE_STATUS.DELETED]: { label: '删除', className: 'is-deleted' },
  [FILE_STATUS.RENAMED]: { label: '重命名', className: 'is-renamed' },
});

const GIT_STAGE_ACTION = Object.freeze({
  STAGE_FILE: 'stage-file',
  UNSTAGE_FILE: 'unstage-file',
  STAGE_ALL: 'stage-all',
  UNSTAGE_ALL: 'unstage-all',
  DISCARD_STAGED_FILE: 'discard-staged-file',
  DISCARD_UNSTAGED_FILE: 'discard-unstaged-file',
});

const GIT_ACTION = Object.freeze({
  COMMIT: 'commit',
});

const CHANGE_FILE_MENU_ACTION = Object.freeze({
  VIEW_SOURCE: 'view-source',
  DISCARD_CHANGES: 'discard-changes',
});

const FILE_SEARCH_VIEW = Object.freeze({
  FLAT: 'flat',
  TREE: 'tree',
});
const CHANGE_VIEW_STORAGE_KEY = 'codeChangesView';

const ENTRY_ACTION = Object.freeze({
  ADD_TO_CONVERSATION: 'add-to-conversation',
  COPY_RELATIVE_PATH: 'copy-relative-path',
  COPY_ABSOLUTE_PATH: 'copy-absolute-path',
  REVEAL: 'reveal',
  RENAME: 'rename',
  DELETE: 'delete',
});

const REVEAL_LABEL = window.agent?.platform === 'darwin' ? '在 Finder 中打开' : '在文件管理器中打开';
const COMMIT_SHORTCUT = window.agent?.platform === 'darwin' ? '⌘Enter' : 'Ctrl+Enter';

function formatCommitTime(value) {
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return '';
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes}分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}天前`;
  return new Date(value).toLocaleDateString('zh-CN');
}

const MAX_UNDO_STEPS = 100;
const UNDO_GROUP_INTERVAL_MS = 750;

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

function parseUnifiedDiff(text) {
  const rows = [];
  let oldLine = 0;
  let newLine = 0;
  let removed = [];
  let added = [];

  const flushChanges = () => {
    const count = Math.max(removed.length, added.length);
    for (let index = 0; index < count; index += 1) {
      rows.push({ type: 'change', before: removed[index] || null, after: added[index] || null });
    }
    removed = [];
    added = [];
  };

  for (const line of String(text || '').split('\n')) {
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      flushChanges();
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      rows.push({ type: 'hunk', text: line });
      continue;
    }
    if (!oldLine && !newLine) continue;
    if (line.startsWith('-')) {
      removed.push({ line: oldLine, text: line.slice(1) });
      oldLine += 1;
      continue;
    }
    if (line.startsWith('+')) {
      added.push({ line: newLine, text: line.slice(1) });
      newLine += 1;
      continue;
    }
    if (line.startsWith(' ')) {
      flushChanges();
      rows.push({
        type: 'context',
        before: { line: oldLine, text: line.slice(1) },
        after: { line: newLine, text: line.slice(1) },
      });
      oldLine += 1;
      newLine += 1;
    }
  }
  flushChanges();
  return rows;
}

function DiffCell({ side, value }) {
  return (
    <div className={`code-diff-cell${value ? ` is-${side}` : ' is-empty'}`}>
      <span className="code-diff-line-number">{value?.line || ''}</span>
      <code>{value?.text || ' '}</code>
    </div>
  );
}

function DiffColumn({ rows, side, scrollRef, onScroll }) {
  const before = side === 'before';
  return (
    <div className={`code-diff-pane is-${side}`} ref={scrollRef} onScroll={onScroll}>
      <div className="code-diff-pane-content">
        {rows.map((row, index) => row.type === 'hunk' ? (
          <div className="code-diff-hunk" key={`${row.text}-${index}`}>{row.text}</div>
        ) : (
          <DiffCell
            key={`${row.before?.line || '-'}-${row.after?.line || '-'}-${index}`}
            side={row.type === 'change' ? (before ? 'removed' : 'added') : 'context'}
            value={before ? row.before : row.after}
          />
        ))}
      </div>
    </div>
  );
}

function SideBySideDiff({ text }) {
  const rows = useMemo(() => parseUnifiedDiff(text), [text]);
  const beforeScrollRef = useRef(null);
  const afterScrollRef = useRef(null);
  if (!rows.length) return <div className="code-workspace-empty"><Empty description="没有可展示的文本改动" /></div>;

  const syncScroll = (sourceRef, targetRef) => {
    if (sourceRef.current && targetRef.current) targetRef.current.scrollTop = sourceRef.current.scrollTop;
  };

  return (
    <div className="code-diff-view">
      <div className="code-diff-head"><span>修改前</span><span>修改后</span></div>
      <div className="code-diff-panes">
        <DiffColumn rows={rows} side="before" scrollRef={beforeScrollRef} onScroll={() => syncScroll(beforeScrollRef, afterScrollRef)} />
        <DiffColumn rows={rows} side="after" scrollRef={afterScrollRef} onScroll={() => syncScroll(afterScrollRef, beforeScrollRef)} />
      </div>
    </div>
  );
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

function updateEditorContext(convId, context) {
  window.__msgAgentEditorContexts ||= {};
  if (context) window.__msgAgentEditorContexts[convId] = context;
  else delete window.__msgAgentEditorContexts[convId];
  window.dispatchEvent(new CustomEvent('code-workspace:editor-context', {
    detail: { convId, context },
  }));
}

function ResizeHandle({ dragging, ...props }) {
  return <div className={`code-resize-handle${dragging ? ' is-dragging' : ''}`} {...props} />;
}

function TerminalResizeHandle({ dragging, ...props }) {
  return (
    <div
      className={`code-terminal-resize-handle${dragging ? ' is-dragging' : ''}`}
      role="separator"
      aria-label="调整终端高度"
      aria-orientation="horizontal"
      {...props}
    />
  );
}

function ExplorerSectionResizeHandle({ dragging, label, ...props }) {
  return (
    <div
      className={`code-explorer-section-resize${dragging ? ' is-dragging' : ''}`}
      role="separator"
      aria-label={label}
      aria-orientation="horizontal"
      {...props}
    />
  );
}

export default function CodeWorkspace({ active, convId, conversationSide, onToggleConversationSide, onClose, onDirtyChange }) {
  const { message, modal } = App.useApp();
  const explorer = useResizable({ storageKey: 'codeExplorerW', defaultWidth: 250, min: 180, max: 520, dir: 1 });
  const terminal = useResizableHeight({ storageKey: 'codeTerminalH', defaultHeight: 260, min: 160, maxRatio: 0.75 });
  const changesPanel = useResizableHeight({ storageKey: 'codeChangesH', defaultHeight: 230, min: 90, maxRatio: 0.6, dir: 1 });
  const historyPanel = useResizableHeight({ storageKey: 'codeHistoryH', defaultHeight: Math.max(70, Math.round(window.innerHeight * 0.2)), min: 70, maxRatio: 0.5, dir: -1 });
  const editorRef = useRef(null);
  const textSearchRef = useRef(null);
  const highlightRef = useRef(null);
  const selectionHighlightRef = useRef(null);
  const lineNumbersRef = useRef(null);
  const expandedKeysRef = useRef([]);
  const refreshSeqRef = useRef(0);
  const searchSeqRef = useRef(0);
  const textSearchSeqRef = useRef(0);
  const diffSeqRef = useRef(0);
  const undoStackRef = useRef([]);
  const lastEditAtRef = useRef(0);
  const [workspace, setWorkspace] = useState(null);
  const [repositoryCwd, setRepositoryCwd] = useState('');
  const repositories = workspace?.repositories || [];
  const activeRepository = repositories.find((item) => item.cwd === repositoryCwd) || null;
  const gitWorkspace = activeRepository || workspace;
  const [history, setHistory] = useState([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(true);
  const [collapsedChangeGroups, setCollapsedChangeGroups] = useState({});
  const [changeView, setChangeView] = useState(() => localStorage.getItem(CHANGE_VIEW_STORAGE_KEY) === FILE_SEARCH_VIEW.TREE ? FILE_SEARCH_VIEW.TREE : FILE_SEARCH_VIEW.FLAT);
  const [filesOpen, setFilesOpen] = useState(true);
  const [stageBusy, setStageBusy] = useState('');
  const [terminalOpenConvId, setTerminalOpenConvId] = useState('');
  const terminalOpen = !!convId && terminalOpenConvId === convId;
  const [treeData, setTreeData] = useState([]);
  const [expandedKeys, setExpandedKeys] = useState([]);
  const [loadedKeys, setLoadedKeys] = useState([]);
  const [treeQuery, setTreeQuery] = useState('');
  const [fileSearchOpen, setFileSearchOpen] = useState(false);
  const [textQuery, setTextQuery] = useState('');
  const [textMatches, setTextMatches] = useState([]);
  const [textSearching, setTextSearching] = useState(false);
  const [textTruncated, setTextTruncated] = useState(false);
  const [searchTreeData, setSearchTreeData] = useState([]);
  const [searchEntries, setSearchEntries] = useState([]);
  const [searchExpandedKeys, setSearchExpandedKeys] = useState([]);
  const [searchView, setSearchView] = useState(FILE_SEARCH_VIEW.FLAT);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [searchActiveIndex, setSearchActiveIndex] = useState(0);
  const activeResultRef = useRef(null);
  const [selectedFile, setSelectedFile] = useState('');
  const [openFiles, setOpenFiles] = useState([]);
  const [content, setContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [selectedFileKind, setSelectedFileKind] = useState('text');
  const [selectedFileSize, setSelectedFileSize] = useState(0);
  const [imageDataUrl, setImageDataUrl] = useState('');
  const [loadingTree, setLoadingTree] = useState(false);
  const [searchingTree, setSearchingTree] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [saving, setSaving] = useState(false);
  const [diffFile, setDiffFile] = useState('');
  const [diffContent, setDiffContent] = useState('');
  const [diffSavedContent, setDiffSavedContent] = useState('');
  const [diffOriginal, setDiffOriginal] = useState('');
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [markdownPreview, setMarkdownPreview] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [generatingCommitMessage, setGeneratingCommitMessage] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [undoDepth, setUndoDepth] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);
  const [editorSelection, setEditorSelection] = useState(null);
  const [renameTarget, setRenameTarget] = useState(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);

  const dirty = diffFile ? diffContent !== diffSavedContent : selectedFileKind !== 'image' && !!selectedFile && content !== savedContent;
  useEffect(() => { onDirtyChange?.(convId, dirty); }, [onDirtyChange, convId, dirty]);
  useEffect(() => {
    if (!onDirtyChange || (!active && !dirty)) return undefined;
    window.agent.setWorkspaceEditorOpen(convId, true);
    return () => window.agent.setWorkspaceEditorOpen(convId, false);
  }, [onDirtyChange, active || dirty, convId]);
  const isMarkdown = /\.mdx?$/i.test(selectedFile);
  const isRasterImage = selectedFileKind === 'image';
  const isSvg = selectedFileKind === 'svg';
  const [svgPreviewUrl, setSvgPreviewUrl] = useState('');
  const monacoTheme = document.documentElement.style.colorScheme === 'dark' ? 'vs-dark' : 'vs';
  const matches = useMemo(() => findOffsets(content, searchQuery), [content, searchQuery]);
  const lineCount = useMemo(() => Math.max(1, content.split('\n').length), [content]);
  const highlighted = useMemo(() => highlightedContent(content, selectedFile), [content, selectedFile]);
  const selectionHighlight = useMemo(() => {
    if (!editorSelection || editorSelection.start === editorSelection.end) return null;
    return (
      <>
        {content.slice(0, editorSelection.start)}
        <mark>{content.slice(editorSelection.start, editorSelection.end)}</mark>
        {content.slice(editorSelection.end)}
        {content.endsWith('\n') ? ' ' : null}
      </>
    );
  }, [content, editorSelection]);

  useEffect(() => {
    if (!isSvg) {
      setSvgPreviewUrl('');
      return undefined;
    }
    const objectUrl = URL.createObjectURL(new Blob([content], { type: 'image/svg+xml' }));
    setSvgPreviewUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [content, isSvg]);

  useEffect(() => {
    expandedKeysRef.current = [];
    refreshSeqRef.current += 1;
    searchSeqRef.current += 1;
    setTreeData([]);
    setHistory([]);
    setExpandedKeys([]);
    setLoadedKeys([]);
    setTreeQuery('');
    setFileSearchOpen(false);
    setTextQuery('');
    setTextMatches([]);
    setSelectedFile('');
    setOpenFiles([]);
    setContent('');
    setSavedContent('');
    setSelectedFileKind('text');
    setSelectedFileSize(0);
    setImageDataUrl('');
    setDiffFile('');
    setDiffContent('');
    setDiffSavedContent('');
    setDiffOriginal('');
    setLoadingDiff(false);
    setMarkdownPreview(false);
    setCommitMessage('');
    undoStackRef.current = [];
    lastEditAtRef.current = 0;
    setUndoDepth(0);
    setSearchOpen(false);
    setSearchQuery('');
    setTerminalOpenConvId('');
  }, [convId]);

  useEffect(() => {
    if (active || !convId) return;
    setEditorSelection(null);
    updateEditorContext(convId, null);
  }, [active, convId]);

  useEffect(() => {
    if (!active || !convId) return undefined;
    let canceled = false;
    window.agent.workspaceTerminalList().then((sessions) => {
      if (!canceled && Array.isArray(sessions) && sessions.some((session) => (session.conversationId || session.id) === convId)) setTerminalOpenConvId(convId);
    }).catch(() => {});
    return () => { canceled = true; };
  }, [active, convId]);

  useEffect(() => {
    if (!active) return undefined;
    const focusTextSearch = () => textSearchRef.current?.focus();
    const openFileSearch = () => setFileSearchOpen(true);
    const openTerminal = () => setTerminalOpenConvId(convId);
    window.addEventListener('code-workspace:focus-text-search', focusTextSearch);
    window.addEventListener('code-workspace:open-file-search', openFileSearch);
    window.addEventListener('code-workspace:open-terminal', openTerminal);
    return () => {
      window.removeEventListener('code-workspace:focus-text-search', focusTextSearch);
      window.removeEventListener('code-workspace:open-file-search', openFileSearch);
      window.removeEventListener('code-workspace:open-terminal', openTerminal);
    };
  }, [active, convId]);

  useEffect(() => {
    if (!active || !convId || !textQuery.trim()) {
      textSearchSeqRef.current += 1;
      setTextMatches([]);
      setTextSearching(false);
      setTextTruncated(false);
      return undefined;
    }
    const searchSeq = ++textSearchSeqRef.current;
    const timer = window.setTimeout(async () => {
      setTextSearching(true);
      const result = await window.agent.workspaceSearchText(convId, textQuery.trim());
      if (searchSeq !== textSearchSeqRef.current) return;
      setTextSearching(false);
      if (!result?.ok) {
        message.error(result?.error || '全文搜索失败');
        return;
      }
      setTextMatches(result.matches || []);
      setTextTruncated(!!result.truncated);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [active, convId, message, textQuery]);

  const loadRoot = useCallback(async () => {
    if (!convId) return;
    const refreshSeq = ++refreshSeqRef.current;
    setLoadingTree(true);
    const [workspaceResult, rootResult] = await Promise.all([
      window.agent.workspaceInfo(convId),
      window.agent.workspaceListDirectory(convId, ''),
    ]);
    const nextRepositoryCwd = workspaceResult.repositories?.some((item) => item.cwd === repositoryCwd)
      ? repositoryCwd : workspaceResult.repositories?.[0]?.cwd || '';
    const historyResult = await window.agent.workspaceGitHistory(convId, 50, nextRepositoryCwd || undefined);
    if (refreshSeq !== refreshSeqRef.current) return;
    setWorkspace(workspaceResult);
    setRepositoryCwd(nextRepositoryCwd);
    setHistory(Array.isArray(historyResult) ? historyResult : []);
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
  }, [convId, message, repositoryCwd]);

  useEffect(() => { setRepositoryCwd(''); }, [convId]);

  useEffect(() => {
    if (!active || !convId) return;
    loadRoot();
  }, [active, convId, loadRoot]);

  useEffect(() => {
    if (!active || !convId) return undefined;
    let disposed = false;
    const refreshChanges = async () => {
      const result = await window.agent.workspaceInfo(convId);
      if (!disposed) setWorkspace(result);
    };
    const timer = window.setInterval(refreshChanges, 1600);
    window.addEventListener('focus', refreshChanges);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshChanges);
    };
  }, [active, convId]);

  useEffect(() => {
    if (!active || !convId || !treeQuery.trim()) {
      searchSeqRef.current += 1;
      setSearchTreeData([]);
      setSearchEntries([]);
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
    setSearchEntries(result.entries);
    setSearchActiveIndex(0);   // 每次出新结果都默认选中第一个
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
      content: `“${diffFile || selectedFile}”的修改尚未保存。`,
        okText: '放弃修改',
        okType: 'danger',
        cancelText: '继续编辑',
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
  }, [diffFile, dirty, modal, selectedFile]);

  const revealFileInTree = useCallback(async (filePath) => {
    const parts = String(filePath || '').split('/').filter(Boolean);
    const directories = parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/'));
    for (const directory of directories) {
      const result = await window.agent.workspaceListDirectory(convId, directory);
      if (!result?.ok) break;
      setTreeData((nodes) => replaceChildren(nodes, directory, toTreeNodes(result.entries)));
    }
    setLoadedKeys((keys) => [...new Set([...keys, ...directories])]);
    setExpandedKeys((keys) => {
      const nextKeys = [...new Set([...keys, ...directories])];
      expandedKeysRef.current = nextKeys;
      return nextKeys;
    });
  }, [convId]);

  const workspaceFilePath = useCallback((filePath) => {
    if (!activeRepository || !workspace?.cwd) return filePath;
    const root = workspace.cwd.replace(/\\/g, '/').replace(/\/$/, '');
    const repository = activeRepository.cwd.replace(/\\/g, '/').replace(/\/$/, '');
    const prefix = repository.startsWith(`${root}/`) ? repository.slice(root.length + 1) : '';
    return prefix ? `${prefix}/${filePath}` : filePath;
  }, [activeRepository, workspace?.cwd]);
  const activeWorkspaceFile = diffFile ? workspaceFilePath(diffFile) : selectedFile;

  const openDiff = useCallback(async (file, force = false) => {
    const filePath = typeof file === 'string' ? file : file?.path;
    if (!filePath || !window.agent) return;
    if (filePath === diffFile && dirty && !force) return;
    if (!force && !(await confirmDiscard())) return;
    if (!diffFile && selectedFile && content !== savedContent) {
      setContent(savedContent);
      undoStackRef.current = [];
      lastEditAtRef.current = 0;
      setUndoDepth(0);
    }
    const oldPath = typeof file === 'string'
      ? gitWorkspace?.files?.find((item) => item.path === filePath)?.oldPath
      : file.oldPath;
    const requestSeq = ++diffSeqRef.current;
    setSelectedFile('');
    setOpenFiles([]);
    setContent('');
    setSavedContent('');
    setSelectedFileKind('text');
    setSelectedFileSize(0);
    setImageDataUrl('');
    setDiffFile(filePath);
    setDiffContent('');
    setDiffSavedContent('');
    setDiffOriginal('');
    setLoadingDiff(true);
    const result = await window.agent.workspaceFileContents(convId, filePath, oldPath, activeRepository?.cwd);
    if (requestSeq !== diffSeqRef.current) return;
    if (!result?.ok) {
      message.error(result?.error || '文件对比读取失败');
      setDiffFile('');
      setLoadingDiff(false);
      return;
    }
    setDiffFile(result.path);
    setDiffContent(result.modified);
    setDiffSavedContent(result.modified);
    setDiffOriginal(result.original);
    setMarkdownPreview(false);
    revealFileInTree(workspaceFilePath(result.path));
    setLoadingDiff(false);
  }, [activeRepository, confirmDiscard, content, convId, diffFile, dirty, gitWorkspace?.files, message, revealFileInTree, savedContent, selectedFile, workspaceFilePath]);

  const changeStage = useCallback(async (action, file = null) => {
    if (!convId || stageBusy) return;
    const busyKey = file ? `${action}:${file.path}` : action;
    const discard = action === GIT_STAGE_ACTION.DISCARD_STAGED_FILE || action === GIT_STAGE_ACTION.DISCARD_UNSTAGED_FILE;
    setStageBusy(busyKey);
    try {
      const result = await window.agent.workspaceGitStage(convId, action, file?.path, file?.oldPath, activeRepository?.cwd);
      if (!result?.ok) {
        message.error(result?.error || (discard ? '放弃更改失败' : '暂存操作失败'));
        return;
      }
      const nextWorkspace = await window.agent.workspaceInfo(convId);
      setWorkspace(nextWorkspace);
      if (diffFile && (!discard || file?.path === diffFile)) openDiff(diffFile, discard);
    } catch (error) {
      message.error(error?.message || (discard ? '放弃更改失败' : '暂存操作失败'));
    } finally {
      setStageBusy('');
    }
  }, [activeRepository, convId, diffFile, message, openDiff, stageBusy]);

  const publishEditorSelection = useCallback((value, start, end) => {
    if (!selectedFile && !value) return;
    const startLine = value.slice(0, start).split('\n').length;
    const endLine = value.slice(0, end).split('\n').length - (end > start && value[end - 1] === '\n' ? 1 : 0);
    const selectedText = start === end ? '' : value.slice(start, end).slice(0, 4000);
    setEditorSelection(selectedText ? { start, end } : null);
    updateEditorContext(convId, {
      path: selectedFile,
      ...(selectedText ? { startLine, endLine, selectedText } : {}),
    });
  }, [convId, selectedFile]);

  const handleWorkspaceSelection = useCallback(({ startLine, endLine, selectedText }) => {
    updateEditorContext(convId, {
      path: activeWorkspaceFile,
      ...(selectedText ? { startLine, endLine, selectedText } : {}),
    });
  }, [activeWorkspaceFile, convId]);

  const openFile = useCallback(async (filePath, location = null, skipDiscard = false, revealInTree = true) => {
    if (filePath === selectedFile && !diffFile) {
      if (revealInTree) revealFileInTree(filePath);
      if (location) editorRef.current?.revealLocation(location);
      return;
    }
    if (!skipDiscard && !(await confirmDiscard())) return;
    setLoadingFile(true);
    const result = await window.agent.workspaceReadFile(convId, filePath);
    setLoadingFile(false);
    if (!result?.ok) {
      message.error(result?.error || '文件读取失败');
      return;
    }
    setSelectedFile(result.file.path);
    setDiffFile('');
    setDiffContent('');
    setDiffSavedContent('');
    setOpenFiles((files) => files.includes(result.file.path) ? files : [...files, result.file.path]);
    setSelectedFileKind(result.file.kind || 'text');
    setSelectedFileSize(result.file.size || 0);
    setImageDataUrl(result.file.dataUrl || '');
    setContent(result.file.content || '');
    setSavedContent(result.file.content || '');
    setMarkdownPreview(false);
    if (revealInTree) revealFileInTree(result.file.path);
    undoStackRef.current = [];
    lastEditAtRef.current = 0;
    setUndoDepth(0);
    setSearchQuery('');
    requestAnimationFrame(() => {
      editorRef.current?.focus();
      if (location) editorRef.current?.revealLocation(location);
    });
  }, [confirmDiscard, convId, diffFile, message, revealFileInTree, selectedFile]);

  useEffect(() => {
    activeResultRef.current?.scrollIntoView({ block: 'nearest' });
  }, [searchActiveIndex, searchEntries]);

  // 搜索文件弹窗里选中一个文件：关弹窗、清关键词、打开它。三个入口(回车、点列表、点树节点)共用。
  const openSearchResult = useCallback((filePath) => {
    setFileSearchOpen(false);
    setTreeQuery('');
    openFile(filePath);
  }, [openFile]);

  useEffect(() => {
    if (!active && onDirtyChange) return undefined;
    const handleOpenFile = (event) => {
      if (event.detail?.convId && event.detail.convId !== convId) return;
      if (!event.detail?.filePath) return;
      openFile(event.detail.filePath, event.detail.location || null);
    };
    window.addEventListener('code-workspace:open-file', handleOpenFile);
    return () => window.removeEventListener('code-workspace:open-file', handleOpenFile);
  }, [active, convId, onDirtyChange, openFile]);

  const closeFile = useCallback(async (filePath = selectedFile, event) => {
    event?.stopPropagation?.();
    if (filePath === selectedFile && !(await confirmDiscard())) return;
    const remaining = openFiles.filter((path) => path !== filePath);
    setOpenFiles(remaining);
    if (filePath !== selectedFile) return;
    const nextFile = remaining[Math.max(0, openFiles.indexOf(filePath) - 1)] || remaining[0];
    if (nextFile) {
      await openFile(nextFile, null, true);
      return;
    }
    setSelectedFile('');
    setContent('');
    setSavedContent('');
    setSelectedFileKind('text');
    setSelectedFileSize(0);
    setImageDataUrl('');
    setSearchOpen(false);
    setSearchQuery('');
  }, [confirmDiscard, openFile, openFiles, selectedFile]);

  const closeDiff = useCallback(async (event) => {
    event?.stopPropagation?.();
    if (!(await confirmDiscard())) return;
    setDiffFile('');
    setDiffContent('');
    setDiffSavedContent('');
    setDiffOriginal('');
  }, [confirmDiscard]);

  const changeRepository = useCallback(async (value) => {
    if (value === repositoryCwd || !(await confirmDiscard())) return;
    if (!diffFile && selectedFile) setContent(savedContent);
    setDiffFile('');
    setDiffContent('');
    setDiffSavedContent('');
    setDiffOriginal('');
    setRepositoryCwd(value);
  }, [confirmDiscard, diffFile, repositoryCwd, savedContent, selectedFile]);

  const loadDirectory = useCallback(async (node) => {
    if (node.children) return;
    const result = await window.agent.workspaceListDirectory(convId, node.key);
    if (!result?.ok) {
      message.error(result?.error || '目录读取失败');
      return;
    }
    setTreeData((current) => replaceChildren(current, node.key, toTreeNodes(result.entries)));
  }, [convId, message]);

  const toggleDirectory = useCallback(async (node) => {
    const isExpanded = expandedKeysRef.current.includes(node.key);
    const nextExpandedKeys = isExpanded
      ? expandedKeysRef.current.filter((key) => key !== node.key)
      : [...expandedKeysRef.current, node.key];
    expandedKeysRef.current = nextExpandedKeys;
    setExpandedKeys(nextExpandedKeys);
    if (!isExpanded && !loadedKeys.includes(node.key)) {
      await loadDirectory(node);
      setLoadedKeys((keys) => keys.includes(node.key) ? keys : [...keys, node.key]);
    }
  }, [loadDirectory, loadedKeys]);

  const saveFile = useCallback(async () => {
    const filePath = diffFile || selectedFile;
    const nextContent = diffFile ? diffContent : content;
    if (!filePath || !dirty || saving) return;
    setSaving(true);
    const result = await window.agent.workspaceWriteFile(convId, activeWorkspaceFile, nextContent);
    setSaving(false);
    if (!result?.ok) {
      message.error(result?.error || '文件保存失败');
      return;
    }
    if (diffFile) setDiffSavedContent(nextContent);
    else setSavedContent(nextContent);
    const nextWorkspace = await window.agent.workspaceInfo(convId);
    setWorkspace(nextWorkspace);
    message.success('文件已保存');
  }, [activeWorkspaceFile, content, convId, diffContent, diffFile, dirty, message, saving, selectedFile]);

  const handleGenerateCommitMessage = useCallback(async () => {
    if (!convId || generatingCommitMessage) return;
    if (!gitWorkspace?.stagedFiles?.length) {
      message.warning('请先暂存需要提交的改动');
      return;
    }
    setGeneratingCommitMessage(true);
    try {
      const result = await window.agent.workspaceGenerateCommitMessage(convId, activeRepository?.cwd);
      if (!result?.ok) {
        message.error(result?.error || '生成提交信息失败');
        return;
      }
      setCommitMessage(result.message);
      message.success('提交信息已生成');
    } finally {
      setGeneratingCommitMessage(false);
    }
  }, [activeRepository, convId, generatingCommitMessage, gitWorkspace?.stagedFiles?.length, message]);

  const handleCommit = useCallback(async () => {
    const value = commitMessage.trim();
    if (!convId || !value || committing) return;
    if (!gitWorkspace?.stagedFiles?.length) {
      message.warning('请先暂存需要提交的改动');
      return;
    }
    setCommitting(true);
    try {
      const result = await window.agent.workspaceGitAction(convId, GIT_ACTION.COMMIT, { message: value }, activeRepository?.cwd);
      if (!result?.ok) {
        message.error(result?.error || '提交失败');
        return;
      }
      setCommitMessage('');
      setWorkspace(await window.agent.workspaceInfo(convId));
      const nextHistory = await window.agent.workspaceGitHistory(convId, 80, activeRepository?.cwd);
      setHistory(Array.isArray(nextHistory) ? nextHistory : []);
      message.success('提交成功');
      if (result?.warning) message.warning(result.warning);
    } finally {
      setCommitting(false);
    }
  }, [activeRepository, commitMessage, committing, convId, gitWorkspace?.stagedFiles?.length, message]);

  const syncSelectedFile = useCallback(async ({ force = false } = {}) => {
    if (!active || !convId || !selectedFile || (dirty && !force)) return;
    const result = await window.agent.workspaceReadFile(convId, selectedFile);
    if (!result?.ok) {
      if (force) {
        setSelectedFile('');
        setContent('');
        setSavedContent('');
        setSelectedFileKind('text');
        setSelectedFileSize(0);
        setImageDataUrl('');
      }
      return;
    }
    if (result.file.kind === 'image') {
      setSelectedFileKind('image');
      setSelectedFileSize(result.file.size || 0);
      setImageDataUrl(result.file.dataUrl || '');
      return;
    }
    setSelectedFileKind(result.file.kind || 'text');
    setSelectedFileSize(result.file.size || 0);
    setImageDataUrl('');
    if (result.file.content !== savedContent) {
      setContent(result.file.content);
      setSavedContent(result.file.content);
      undoStackRef.current = [];
      lastEditAtRef.current = 0;
      setUndoDepth(0);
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
      if (!active && onDirtyChange) return;
      loadRoot();
      if (onDirtyChange && dirty) return;
      syncSelectedFile({ force: true });
      if (diffFile) openDiff(diffFile);
    };
    window.addEventListener('workspace-files-changed', handleWorkspaceChange);
    return () => window.removeEventListener('workspace-files-changed', handleWorkspaceChange);
  }, [active, convId, diffFile, dirty, loadRoot, onDirtyChange, openDiff, syncSelectedFile]);

  useEffect(() => {
    const activeFile = activeWorkspaceFile;
    if (activeFile) {
      if (window.__msgAgentEditorContexts[convId]?.path !== activeFile) {
        setEditorSelection(null);
        updateEditorContext(convId, { path: activeFile });
      }
    } else {
      setEditorSelection(null);
      updateEditorContext(convId, null);
    }
    return () => {
      if (window.__msgAgentEditorContexts?.[convId]?.path === activeFile) {
        updateEditorContext(convId, null);
      }
    };
  }, [activeWorkspaceFile, convId]);

  const handleEditorSelection = useCallback((event) => {
    if (!selectedFile) return;
    const value = event.currentTarget.value;
    const start = event.currentTarget.selectionStart;
    const end = event.currentTarget.selectionEnd;
    publishEditorSelection(value, start, end);
  }, [publishEditorSelection, selectedFile]);

  const handleEditorSelectionDrag = useCallback((event) => {
    if ((event.buttons & 1) === 0) return;
    const editor = event.currentTarget;
    window.requestAnimationFrame(() => {
      publishEditorSelection(editor.value, editor.selectionStart, editor.selectionEnd);
    });
  }, [publishEditorSelection]);

  const selectMatch = useCallback((nextIndex) => {
    if (!matches.length || !editorRef.current) return;
    const normalized = (nextIndex + matches.length) % matches.length;
    const start = matches[normalized];
    const end = start + searchQuery.length;
    setMatchIndex(normalized);
    requestAnimationFrame(() => {
      const editor = editorRef.current;
      if (!editor) return;
      const line = content.slice(0, start).split('\n').length;
      const lineHeight = Number.parseFloat(window.getComputedStyle(editor).lineHeight) || 21;
      const scrollTop = Math.max(0, (line - 1) * lineHeight - (editor.clientHeight - lineHeight) / 2);
      editor.focus();
      editor.setSelectionRange(start, end);
      editor.scrollTop = scrollTop;
      if (lineNumbersRef.current) lineNumbersRef.current.scrollTop = scrollTop;
      if (highlightRef.current) highlightRef.current.scrollTop = scrollTop;
      if (selectionHighlightRef.current) selectionHighlightRef.current.scrollTop = scrollTop;
      publishEditorSelection(content, start, end);
    });
  }, [content, matches, publishEditorSelection, searchQuery.length]);

  useEffect(() => {
    setMatchIndex(0);
    if (searchQuery && matches.length) selectMatch(0);
  }, [searchQuery, matches.length, selectMatch]);

  const updateContent = useCallback((nextContent, selectionStart, selectionEnd = selectionStart, startUndoStep = false) => {
    if (nextContent === content) return;
    const editor = editorRef.current;
    const now = Date.now();
    if (startUndoStep || !undoStackRef.current.length || now - lastEditAtRef.current > UNDO_GROUP_INTERVAL_MS) {
      undoStackRef.current.push({
        content,
        selectionStart: editor?.selectionStart || 0,
        selectionEnd: editor?.selectionEnd || 0,
      });
    }
    lastEditAtRef.current = startUndoStep ? 0 : now;
    if (undoStackRef.current.length > MAX_UNDO_STEPS) undoStackRef.current.shift();
    setUndoDepth(undoStackRef.current.length);
    setContent(nextContent);
    if (Number.isInteger(selectionStart)) {
      requestAnimationFrame(() => {
        editorRef.current?.focus();
        editorRef.current?.setSelectionRange(selectionStart, selectionEnd);
      });
    }
  }, [content]);

  const undoEditorChange = useCallback(() => {
    const previous = undoStackRef.current.pop();
    if (!previous) return;
    lastEditAtRef.current = 0;
    setUndoDepth(undoStackRef.current.length);
    setContent(previous.content);
    requestAnimationFrame(() => {
      editorRef.current?.focus();
      editorRef.current?.setSelectionRange(previous.selectionStart, previous.selectionEnd);
    });
  }, []);

  const handleEditorKeyDown = useCallback((event) => {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLocaleLowerCase() === 'z') {
      event.preventDefault();
      undoEditorChange();
      return;
    }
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
    updateContent(nextContent, start + 2, start + 2, true);
  }, [content, saveFile, undoEditorChange, updateContent]);

  const handleEditorScroll = useCallback((event) => {
    if (lineNumbersRef.current) lineNumbersRef.current.scrollTop = event.currentTarget.scrollTop;
    if (highlightRef.current) {
      highlightRef.current.scrollTop = event.currentTarget.scrollTop;
      highlightRef.current.scrollLeft = event.currentTarget.scrollLeft;
    }
    if (selectionHighlightRef.current) {
      selectionHighlightRef.current.scrollTop = event.currentTarget.scrollTop;
      selectionHighlightRef.current.scrollLeft = event.currentTarget.scrollLeft;
    }
  }, []);

  const addFileToConversation = (filePath) => {
    if (!workspace?.cwd || !convId || useStore.getState().currentConvId !== convId) return;
    const absolutePath = `${workspace.cwd.replace(/[\\/]+$/, '')}/${filePath}`;
    const state = useStore.getState();
    const pending = state.pendingAttachmentsByConv[convId] || [];
    if (pending.some((attachment) => attachment.path === absolutePath)) {
      message.info('该文件已在待发送附件中');
      return;
    }
    state.setPendingAttachments(convId, [...pending, { name: filePath.split('/').pop(), path: absolutePath }]);
    if (dirty && filePath === activeWorkspaceFile) {
      message.warning('已添加附件；发送前请保存修改，否则附件不含未保存内容');
    } else {
      message.success('已添加到当前会话的待发送附件');
    }
  };

  const fileMenu = (filePath) => ({
    items: [
      { key: ENTRY_ACTION.ADD_TO_CONVERSATION, icon: <PaperClipOutlined />, label: '添加到当前会话' },
      { type: 'divider' },
      { key: ENTRY_ACTION.COPY_RELATIVE_PATH, icon: <CopyOutlined />, label: '拷贝相对路径' },
      { key: ENTRY_ACTION.COPY_ABSOLUTE_PATH, icon: <CopyOutlined />, label: '拷贝绝对路径' },
      { key: ENTRY_ACTION.REVEAL, icon: <FolderOpenOutlined />, label: REVEAL_LABEL },
    ],
    onClick: async ({ key, domEvent }) => {
      domEvent?.stopPropagation?.();
      if (key === ENTRY_ACTION.ADD_TO_CONVERSATION) addFileToConversation(filePath);
      else if (key === ENTRY_ACTION.COPY_RELATIVE_PATH) await copyEntryPath(filePath, false);
      else if (key === ENTRY_ACTION.COPY_ABSOLUTE_PATH) await copyEntryPath(filePath, true);
      else if (key === ENTRY_ACTION.REVEAL) {
        const result = await window.agent.workspaceRevealEntry(convId, filePath);
        if (!result?.ok) message.error(result?.error || '无法在文件管理器中打开');
      }
    },
  });

  const isSameOrInside = (value, prefix) => !!value && (value === prefix || value.startsWith(`${prefix}/`));

  const absolutePathOf = (relativePath) => {
    const cwd = String(workspace?.cwd || '').replace(/[\\/]+$/, '');
    return cwd ? `${cwd}/${relativePath}` : relativePath;
  };

  const copyEntryPath = async (relativePath, absolute) => {
    const text = absolute ? absolutePathOf(relativePath) : relativePath;
    const result = await window.agent.copyText(text);
    if (result?.ok === false) {
      message.error(result.error || '复制失败');
      return;
    }
    message.success(absolute ? `已复制绝对路径：${text}` : `已复制相对路径：${text}`);
  };

  const clearEditorAfterDelete = () => {
    setSelectedFile('');
    setContent('');
    setSavedContent('');
    setSelectedFileKind('text');
    setSelectedFileSize(0);
    setImageDataUrl('');
    setSearchOpen(false);
    setSearchQuery('');
    undoStackRef.current = [];
    lastEditAtRef.current = 0;
    setUndoDepth(0);
  };

  // 重命名会让已打开标签和对比页的路径失效，按前缀一起改名，保持当前编辑内容不丢。
  const moveOpenPaths = (from, to) => {
    const nextPath = (value) => isSameOrInside(value, from) ? `${to}${value.slice(from.length)}` : value;
    setOpenFiles((files) => files.map(nextPath));
    setSelectedFile((value) => nextPath(value));
    setDiffFile((value) => {
      const workspacePath = workspaceFilePath(value);
      if (!isSameOrInside(workspacePath, from)) return value;
      const moved = `${to}${workspacePath.slice(from.length)}`;
      const prefix = workspaceFilePath('');
      return prefix && moved.startsWith(prefix) ? moved.slice(prefix.length) : moved;
    });
  };

  const dropOpenPaths = (target) => {
    setOpenFiles((files) => files.filter((value) => !isSameOrInside(value, target)));
    if (isSameOrInside(activeWorkspaceFile, target)) {
      if (!diffFile) clearEditorAfterDelete();
      setDiffFile('');
      setDiffContent('');
      setDiffSavedContent('');
      setDiffOriginal('');
    }
  };

  const openRenameModal = (node) => {
    setRenameTarget(node);
    setRenameValue(node.name);
  };

  const submitRename = async () => {
    if (!renameTarget || renameBusy) return;
    const name = renameValue.trim();
    if (!name) {
      message.warning('名称不能为空');
      return;
    }
    if (name === renameTarget.name) {
      setRenameTarget(null);
      return;
    }
    setRenameBusy(true);
    const result = await window.agent.workspaceRenameEntry(convId, renameTarget.key, name);
    setRenameBusy(false);
    if (!result?.ok) {
      message.error(result?.error || '重命名失败');
      return;
    }
    moveOpenPaths(renameTarget.key, result.path);
    setRenameTarget(null);
    message.success(`已重命名为 ${result.name}`);
    await loadRoot();
  };

  const requestDeleteEntry = async (node) => {
    if (isSameOrInside(activeWorkspaceFile, node.key) && !(await confirmDiscard())) return;
    modal.confirm({
      title: node.isLeaf ? '删除文件' : '删除文件夹',
      content: `“${node.key}”将被移到废纸篓。`,
      okText: '移到废纸篓',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        const result = await window.agent.workspaceDeleteEntry(convId, node.key);
        if (!result?.ok) {
          message.error(result?.error || '删除失败');
          return;
        }
        dropOpenPaths(node.key);
        message.success('已移到废纸篓');
        await loadRoot();
      },
    });
  };

  const entryMenu = (node) => {
    const items = [
      ...(node.isLeaf ? [{ key: ENTRY_ACTION.ADD_TO_CONVERSATION, icon: <PaperClipOutlined />, label: '添加到当前会话' }, { type: 'divider' }] : []),
      { key: ENTRY_ACTION.COPY_RELATIVE_PATH, icon: <CopyOutlined />, label: '拷贝相对路径' },
      { key: ENTRY_ACTION.COPY_ABSOLUTE_PATH, icon: <CopyOutlined />, label: '拷贝绝对路径' },
      { key: ENTRY_ACTION.REVEAL, icon: <FolderOpenOutlined />, label: REVEAL_LABEL },
      { type: 'divider' },
      { key: ENTRY_ACTION.RENAME, icon: <EditOutlined />, label: '重命名' },
      { key: ENTRY_ACTION.DELETE, icon: <DeleteOutlined />, label: '删除', danger: true },
    ];
    const onMenuClick = async ({ key, domEvent }) => {
      domEvent?.stopPropagation?.();
      if (key === ENTRY_ACTION.ADD_TO_CONVERSATION) addFileToConversation(node.key);
      else if (key === ENTRY_ACTION.COPY_RELATIVE_PATH) await copyEntryPath(node.key, false);
      else if (key === ENTRY_ACTION.COPY_ABSOLUTE_PATH) await copyEntryPath(node.key, true);
      else if (key === ENTRY_ACTION.REVEAL) {
        const result = await window.agent.workspaceRevealEntry(convId, node.key);
        if (!result?.ok) message.error(result?.error || '无法在文件管理器中打开');
      } else if (key === ENTRY_ACTION.RENAME) openRenameModal(node);
      else if (key === ENTRY_ACTION.DELETE) await requestDeleteEntry(node);
    };
    return { items, onClick: onMenuClick };
  };

  const renderFileTitle = (node) => (
    <Dropdown menu={entryMenu(node)} trigger={['contextMenu']}>
      {node.title}
    </Dropdown>
  );

  const visibleTreeData = treeData;
  const visibleExpandedKeys = expandedKeys;
  const treeBusy = loadingTree;
  const stagedFiles = gitWorkspace?.stagedFiles || [];
  const unstagedFiles = gitWorkspace?.unstagedFiles || gitWorkspace?.files || [];
  const changeCount = stagedFiles.length + unstagedFiles.length;
  const requestDiscardChange = useCallback((file) => {
    if (!file || stageBusy) return;
    const hasStagedCopy = stagedFiles.some((item) => item.path === file.path);
    let content = `“${file.path}”尚未暂存的更改会被丢弃。`;
    if (file.staged) content = `“${file.path}”的暂存更改和工作区更改都会恢复到上次提交。`;
    else if (file.status === FILE_STATUS.ADDED) content = `未跟踪文件“${file.path}”将从磁盘删除。`;
    else if (hasStagedCopy) content = `“${file.path}”尚未暂存的更改会被丢弃，已暂存的内容会保留。`;
    const action = file.staged
      ? GIT_STAGE_ACTION.DISCARD_STAGED_FILE
      : GIT_STAGE_ACTION.DISCARD_UNSTAGED_FILE;
    modal.confirm({
      title: '放弃更改？',
      content,
      okText: '放弃更改',
      okType: 'danger',
      cancelText: '取消',
      onOk: () => changeStage(action, file),
    });
  }, [changeStage, modal, stageBusy, stagedFiles]);
  const changeFileMenu = (file) => ({
    items: [
      {
        key: CHANGE_FILE_MENU_ACTION.VIEW_SOURCE,
        icon: <FileOutlined />,
        label: '查看源文件',
        disabled: file.status === FILE_STATUS.DELETED,
      },
      { type: 'divider' },
      {
        key: CHANGE_FILE_MENU_ACTION.DISCARD_CHANGES,
        icon: <UndoOutlined />,
        label: '放弃更改',
        danger: true,
        disabled: !!stageBusy,
      },
    ],
    onClick: ({ key }) => {
      if (key === CHANGE_FILE_MENU_ACTION.DISCARD_CHANGES) requestDiscardChange(file);
      else if (key === CHANGE_FILE_MENU_ACTION.VIEW_SOURCE) openFile(workspaceFilePath(file.path));
    },
  });
  const changeFingerprint = [
    ...stagedFiles.map((file) => `staged:${file.status}:${file.path}:${file.added}:${file.deleted}`),
    ...unstagedFiles.map((file) => `unstaged:${file.status}:${file.path}:${file.added}:${file.deleted}`),
  ].join('|');
  const selectChangeView = (view) => {
    setChangeView(view);
    localStorage.setItem(CHANGE_VIEW_STORAGE_KEY, view);
  };
  const toggleChangeGroup = (key) => {
    setCollapsedChangeGroups((value) => ({ ...value, [key]: !value[key] }));
  };
  const commitPlaceholder = gitWorkspace?.branch
    ? `消息（按 ${COMMIT_SHORTCUT} 在 "${gitWorkspace.branch}" 上提交）`
    : `消息（按 ${COMMIT_SHORTCUT} 提交）`;

  useEffect(() => {
    setCommitMessage('');
  }, [changeFingerprint]);

  if (!active && onDirtyChange) return null;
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
            {workspace?.label || workspace?.cwd?.split('/').pop() || '资源管理器'}
          </div>
          <Tooltip title={`将会话区切换到${conversationSide === 'left' ? '右侧' : '左侧'}`}>
            <Button className="code-explorer-action" type="text" size="small" icon={<SwapOutlined />} onClick={onToggleConversationSide} />
          </Tooltip>
          <Tooltip title="刷新目录">
            <Button className="code-explorer-action" type="text" size="small" icon={<ReloadOutlined />} loading={loadingTree} onClick={loadRoot} />
          </Tooltip>
          <Tooltip title={terminalOpen ? '隐藏终端' : '打开终端'}>
            <Button
              className={`code-explorer-action${terminalOpen ? ' is-active' : ''}`}
              type="text"
              size="small"
              icon={<CodeOutlined />}
              onClick={() => setTerminalOpenConvId((value) => value === convId ? '' : convId)}
            />
          </Tooltip>
          <Tooltip title="关闭内置编辑器">
            <Button className="code-explorer-action" type="text" size="small" icon={<CloseOutlined />} onClick={onClose} />
          </Tooltip>
        </div>
        {repositories.length > 0 && <div className="code-repository-picker">
          <Select
            aria-label="当前 Git 仓库"
            size="small"
            style={{ width: '100%' }}
            value={activeRepository?.cwd}
            onChange={changeRepository}
            options={repositories.map((item) => ({
              value: item.cwd,
              label: `${item.name} · ${item.branch || '无分支'} · ${(item.stagedFiles?.length || 0) + (item.unstagedFiles?.length || item.files?.length || 0)} 项改动`,
            }))}
          />
        </div>}
      {gitWorkspace?.isRepo && changeCount > 0 ? (
          <section
          className={`code-changes${changesOpen ? ' is-open' : ''}`}
            ref={changesPanel.panelRef}
          style={changesOpen ? { height: changesPanel.height, flex: `0 0 ${changesPanel.height}px` } : undefined}
          >
          <div className="code-explorer-section-title code-changes-header">
            <button type="button" className="code-explorer-section-toggle" onClick={() => setChangesOpen((value) => !value)}>
              <span>
                <DownOutlined />
                <span>更改</span>
                <span className="code-change-count">{changeCount}</span>
              </span>
            </button>
            <span className="code-change-header-tools">
              <Tooltip title="平铺展示">
                <Button aria-label="更改列表平铺展示" className={`code-change-view-button${changeView === FILE_SEARCH_VIEW.FLAT ? ' is-active' : ''}`} type="text" size="small" icon={<UnorderedListOutlined />} onClick={() => selectChangeView(FILE_SEARCH_VIEW.FLAT)} />
              </Tooltip>
              <Tooltip title="树形展示">
                <Button aria-label="更改列表树形展示" className={`code-change-view-button${changeView === FILE_SEARCH_VIEW.TREE ? ' is-active' : ''}`} type="text" size="small" icon={<ApartmentOutlined />} onClick={() => selectChangeView(FILE_SEARCH_VIEW.TREE)} />
              </Tooltip>
            </span>
          </div>
          {changesOpen ? <>
            <div className="code-commit-box">
              <textarea
                aria-label="提交信息"
                className="code-commit-input"
                value={commitMessage}
                rows={2}
                placeholder={commitPlaceholder}
                spellCheck={false}
                disabled={committing}
                onChange={(event) => setCommitMessage(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
                  event.preventDefault();
                  handleCommit();
                }}
              />
              <Tooltip title="根据当前改动生成提交信息">
                <button
                  type="button"
                  className="code-commit-generate"
                  aria-label="根据当前改动生成提交信息"
                  disabled={generatingCommitMessage}
                  onClick={handleGenerateCommitMessage}
                >
                  {generatingCommitMessage ? <LoadingOutlined spin /> : <RobotOutlined />}
                </button>
              </Tooltip>
            </div>
            <Button
              className="code-commit-button"
              type="primary"
              icon={<CheckOutlined />}
              disabled={!commitMessage.trim() || !stagedFiles.length}
              loading={committing}
              onClick={handleCommit}
            >提交</Button>
            {[
              { key: 'staged', title: '暂存的更改', files: stagedFiles, action: GIT_STAGE_ACTION.UNSTAGE_FILE, allAction: GIT_STAGE_ACTION.UNSTAGE_ALL, actionTitle: '取消暂存', icon: <MinusOutlined /> },
              { key: 'unstaged', title: '更改', files: unstagedFiles, action: GIT_STAGE_ACTION.STAGE_FILE, allAction: GIT_STAGE_ACTION.STAGE_ALL, actionTitle: '暂存', icon: <PlusOutlined /> },
            ].map((group) => {
              const collapsed = !!collapsedChangeGroups[group.key];
              return (
                <div className={`code-change-group${collapsed ? ' is-collapsed' : ''}`} key={group.key}>
                  <div className="code-change-group-title">
                    <button
                      type="button"
                      className="code-change-group-toggle"
                      aria-expanded={!collapsed}
                      onClick={() => toggleChangeGroup(group.key)}
                    >
                      <DownOutlined />
                      <span className="code-change-group-name">
                        {group.title}
                        <span className="code-change-group-count">{group.files.length}</span>
                      </span>
                    </button>
                    <Tooltip title={`${group.actionTitle}全部更改`}>
                      <Button
                        className="code-change-stage-all"
                        type="text"
                        size="small"
                        icon={group.icon}
                        disabled={!group.files.length || !!stageBusy}
                        loading={stageBusy === group.allAction}
                        onClick={() => changeStage(group.allAction)}
                      />
                    </Tooltip>
                  </div>
                  {collapsed ? null : <ChangeFileList
                    files={group.files}
                    tree={changeView === FILE_SEARCH_VIEW.TREE}
                    activePath={diffFile || selectedFile}
                    action={group.action}
                    actionTitle={group.actionTitle}
                    actionIcon={group.icon}
                    stageBusy={stageBusy}
                    getStatus={(file) => FILE_STATUS_META[file.status] || FILE_STATUS_META[FILE_STATUS.MODIFIED]}
                    getFileMenu={changeFileMenu}
                    onOpen={openDiff}
                    onStage={changeStage}
                  />}
                </div>
              );
            })}</> : null}
          </section>
        ) : null}
      {gitWorkspace?.isRepo && changeCount > 0 && changesOpen ? (
        <ExplorerSectionResizeHandle
            dragging={changesPanel.dragging}
            label="调整文件改动区域高度"
            {...changesPanel.handleProps}
          />
        ) : null}
      <section className={`code-files-panel${filesOpen ? ' is-open' : ''}`}>
        <button type="button" className="code-history-title code-files-title" onClick={() => setFilesOpen((value) => !value)}>
          <span><DownOutlined />文件</span>
        </button>
        {filesOpen ? <>
        <div className="code-tree-search">
          <Input
            ref={textSearchRef}
            allowClear
            size="small"
            prefix={<SearchOutlined />}
            placeholder="全文搜索 (⌘⇧F)"
            value={textQuery}
            onChange={(event) => setTextQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              event.stopPropagation();
              setTextQuery('');
            }}
          />
        </div>
        {textTruncated && <div className="code-search-hint">仅显示前 500 个结果</div>}
        <div className="code-tree-scroll">
          <Spin spinning={textQuery.trim() ? textSearching : treeBusy} size="small">
            {textQuery.trim() ? (
              textMatches.length ? (
                <div className="code-text-results">
                  {textMatches.map((match, index) => (
                    <button
                      type="button"
                      className={`code-text-result${match.ignored ? ' is-ignored' : ''}`}
                      key={`${match.path}:${match.line}:${match.column}:${index}`}
                      onClick={() => openFile(match.path, { line: match.line, column: match.column, length: textQuery.trim().length })}
                    >
                      <strong title={match.path}>{match.path}</strong>
                      <span>{match.line}:{match.column} {match.preview}</span>
                    </button>
                  ))}
                </div>
              ) : !textSearching && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未找到内容" />
            ) : visibleTreeData.length ? (
              <Tree
                blockNode
                showIcon
                className="code-file-tree"
                loadData={loadDirectory}
                loadedKeys={loadedKeys}
                onLoad={(keys) => setLoadedKeys(keys)}
                treeData={visibleTreeData}
                titleRender={renderFileTitle}
                expandedKeys={visibleExpandedKeys}
                selectedKeys={activeWorkspaceFile ? [activeWorkspaceFile] : []}
                onExpand={(keys) => {
                  expandedKeysRef.current = keys;
                  setExpandedKeys(keys);
                }}
                onSelect={(_, { node }) => node.isLeaf ? openFile(node.key, null, false, false) : toggleDirectory(node)}
              />
            ) : !treeBusy && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无文件" />}
          </Spin>
        </div>
        </> : null}
      </section>
        {gitWorkspace?.isRepo ? (
          <>
        {historyOpen && filesOpen ? (
            <ExplorerSectionResizeHandle
              dragging={historyPanel.dragging}
              label="调整文件树和提交记录区域高度"
              {...historyPanel.handleProps}
            />
          ) : null}
          <section
            className={`code-history${historyOpen ? ' is-open' : ''}`}
            ref={historyPanel.panelRef}
            style={historyOpen ? { height: historyPanel.height, flex: `0 0 ${historyPanel.height}px` } : undefined}
          >
            <button type="button" className="code-history-title" onClick={() => setHistoryOpen((value) => !value)}>
              <span><DownOutlined /><HistoryOutlined /> 提交记录</span>
              <span>{history.length}</span>
            </button>
            {historyOpen ? (
              <div className="code-history-list">
                {history.map((commit) => (
                  <div className="code-history-item" key={commit.hash} title={`${commit.hash}\n${commit.author} <${commit.email}>\n${commit.date}`}>
                    <span className="code-history-graph" />
                    <span className="code-history-content">
                      <strong>{commit.subject}</strong>
                      <span><code>{commit.shortHash}</code> · {commit.author} · {formatCommitTime(commit.date)}</span>
                    </span>
                    {commit.refs ? <span className="code-history-ref">{commit.refs.split(',')[0].replace('HEAD -> ', '')}</span> : null}
                  </div>
                ))}
                {!history.length ? <div className="code-history-empty">暂无提交记录</div> : null}
              </div>
            ) : null}
          </section>
          </>
        ) : null}
        <ResizeHandle dragging={explorer.dragging} {...explorer.handleProps} />
      </aside>

      <main className="code-editor-panel">
        {diffFile ? (
          <>
            <div className="code-editor-toolbar">
              <div className="code-editor-tabs">
            <Dropdown menu={fileMenu(activeWorkspaceFile)} trigger={['contextMenu']}>
              <button type="button" className="code-editor-tab is-active" title={activeWorkspaceFile}>
                <DiffOutlined />
                <span>{activeWorkspaceFile}</span>
                {dirty ? <i title="有未保存修改" /> : null}
                <CloseOutlined onClick={closeDiff} aria-label={`关闭 ${diffFile} 对比`} />
              </button>
            </Dropdown>
          </div>
        </div>
          <Spin spinning={loadingDiff} classNames={{ root: 'code-editor-spinner' }}>
            {!loadingDiff ? <Suspense fallback={<div className="code-editor-loading"><Spin size="small" /></div>}>
              <WorkspaceDiffEditor
                key={`${repositoryCwd}:${diffFile}`}
                filePath={activeWorkspaceFile}
                original={diffOriginal}
                modified={diffContent}
                theme={monacoTheme}
                onChange={setDiffContent}
                onSave={saveFile}
                onSelectionChange={handleWorkspaceSelection}
              />
            </Suspense> : null}
          </Spin>
            <div className="code-editor-status">
              <span>改动对比</span>
            <span>完整文件 · 右侧可编辑</span>
            </div>
          </>
        ) : selectedFile ? (
          <>
            <div className="code-editor-toolbar">
              <div className="code-editor-tabs">
                {openFiles.map((filePath) => (
                  <Dropdown key={filePath} menu={fileMenu(filePath)} trigger={['contextMenu']}>
                    <button
                      type="button"
                      className={`code-editor-tab${filePath === selectedFile ? ' is-active' : ''}`}
                      title={filePath}
                      onClick={() => openFile(filePath)}
                    >
                      <FileOutlined />
                      <span>{filePath}</span>
                      {filePath === selectedFile && dirty && <i title="有未保存修改" />}
                      <CloseOutlined onClick={(event) => closeFile(filePath, event)} aria-label={`关闭 ${filePath}`} />
                    </button>
                  </Dropdown>
                ))}
              </div>
              {!isRasterImage ? (
                <div className="code-editor-actions">
                  <Tooltip title="撤销上一步修改 (⌘/Ctrl+Z)">
                    <Button type="text" size="small" icon={<UndoOutlined />} onClick={() => editorRef.current?.undo()} />
                  </Tooltip>
                  <Tooltip title="查找文本 (⌘/Ctrl+F)">
                    <Button type="text" size="small" icon={<SearchOutlined />} onClick={() => editorRef.current?.openFind()} />
                  </Tooltip>
                  {isMarkdown ? (
                    <Tooltip title={markdownPreview ? '返回 Markdown 源文件' : '预览 Markdown'}>
                      <Button
                        type={markdownPreview ? 'primary' : 'text'}
                        size="small"
                        icon={<EyeOutlined />}
                        onClick={() => setMarkdownPreview((value) => !value)}
                      />
                    </Tooltip>
                  ) : null}
                  <Tooltip title="保存 (⌘/Ctrl+S)">
                    <Button type="text" size="small" icon={<SaveOutlined />} disabled={!dirty} loading={saving} onClick={saveFile} />
                  </Tooltip>
                </div>
              ) : null}
            </div>

          <Spin spinning={loadingFile} classNames={{ root: 'code-editor-spinner' }}>
            {isRasterImage ? (
              <div className="code-image-preview">
                <Image src={imageDataUrl} alt={selectedFile} preview={{ scaleStep: 0.25 }} />
              </div>
            ) : isSvg ? (
              <div className="code-svg-workspace">
                <div className="code-svg-source">
                  <Suspense fallback={<div className="code-editor-loading"><Spin size="small" /></div>}>
                    <WorkspaceEditor
                      ref={editorRef}
                      filePath={selectedFile}
                      value={content}
                      theme={monacoTheme}
                      onChange={setContent}
                      onSave={saveFile}
                      onSelectionChange={handleWorkspaceSelection}
                    />
                  </Suspense>
                </div>
                <div className="code-svg-preview">
                  {svgPreviewUrl ? <Image src={svgPreviewUrl} alt={`${selectedFile} 预览`} preview={{ scaleStep: 0.25 }} /> : null}
                </div>
              </div>
            ) : markdownPreview ? (
              <MarkdownPreview content={content} theme={monacoTheme} />
            ) : (
              <Suspense fallback={<div className="code-editor-loading"><Spin size="small" /></div>}>
                <WorkspaceEditor
                  ref={editorRef}
                  filePath={selectedFile}
                  value={content}
                  theme={monacoTheme}
                  onChange={setContent}
                  onSave={saveFile}
                  onSelectionChange={handleWorkspaceSelection}
                />
              </Suspense>
            )}
          </Spin>
            <div className="code-editor-status">
              <span>{isRasterImage ? '图片预览' : dirty ? '已修改' : '已保存'}</span>
              <span>{isRasterImage ? fmtSize(selectedFileSize) : `${lineCount} 行`}</span>
            </div>
          </>
        ) : (
          <div className="code-workspace-empty"><Empty description="从左侧选择文件开始编辑" /></div>
        )}
        {terminalOpen ? <TerminalResizeHandle dragging={terminal.dragging} {...terminal.handleProps} /> : null}
        <TerminalPanel
          key={convId}
          convId={convId}
          open={terminalOpen}
          onClose={() => setTerminalOpenConvId('')}
          panelRef={terminal.panelRef}
          height={terminal.height}
        />
      </main>
      <Modal
        title={<div className="code-file-search-title"><span>搜索文件</span><span>
          <Tooltip title="平铺展示"><Button type={searchView === FILE_SEARCH_VIEW.FLAT ? 'primary' : 'text'} size="small" icon={<UnorderedListOutlined />} onClick={() => setSearchView(FILE_SEARCH_VIEW.FLAT)} /></Tooltip>
          <Tooltip title="树形展示"><Button type={searchView === FILE_SEARCH_VIEW.TREE ? 'primary' : 'text'} size="small" icon={<ApartmentOutlined />} onClick={() => setSearchView(FILE_SEARCH_VIEW.TREE)} /></Tooltip>
        </span></div>}
        open={fileSearchOpen}
        footer={null}
        width={640}
        destroyOnHidden
        onCancel={() => {
          setFileSearchOpen(false);
          setTreeQuery('');
          setSearchEntries([]);
          setSearchTreeData([]);
          setSearchActiveIndex(0);
        }}
      >
        <Input
          autoFocus
          allowClear
          prefix={<SearchOutlined />}
          placeholder="输入文件名或路径 (⌘P)"
          value={treeQuery}
          onChange={(event) => setTreeQuery(event.target.value)}
          onKeyDown={(event) => {
            // 焦点始终留在输入框：边改关键词边用上下键选、回车打开，不用去点列表。
            const action = quickOpenKey(event.key, searchActiveIndex, searchEntries.length);
            if (!action) return;
            event.preventDefault();
            if (action.open) openSearchResult(searchEntries[searchActiveIndex].path);
            else setSearchActiveIndex(action.index);
          }}
        />
        {searchTruncated && <div className="code-search-hint">仅显示前 500 个结果</div>}
        <div className="code-file-search-results">
          <Spin spinning={searchingTree} size="small">
            {treeQuery.trim() && searchEntries.length ? (
              searchView === FILE_SEARCH_VIEW.FLAT ? (
                <div className="code-file-search-flat">
                  {searchEntries.map((entry, index) => (
                    <button
                      type="button"
                      key={entry.path}
                      className={[entry.ignored ? 'is-ignored' : '', index === searchActiveIndex ? 'is-active' : ''].filter(Boolean).join(' ')}
                      ref={index === searchActiveIndex ? activeResultRef : null}
                      onClick={() => openSearchResult(entry.path)}
                    >
                      <FileOutlined /><span>{entry.path}</span>
                    </button>
                  ))}
                </div>
              ) : <Tree
                blockNode
                showIcon
                className="code-file-search-tree"
                treeData={searchTreeData}
                titleRender={renderFileTitle}
                expandedKeys={searchExpandedKeys}
                onExpand={setSearchExpandedKeys}
              selectedKeys={searchEntries[searchActiveIndex] ? [searchEntries[searchActiveIndex].path] : []}
              onSelect={(_, { node }) => {
                if (!node.isLeaf) {
                  setSearchExpandedKeys((keys) => keys.includes(node.key)
                    ? keys.filter((key) => key !== node.key)
                    : [...keys, node.key]);
                  return;
                }
                openSearchResult(node.key);
              }}
              />
            ) : treeQuery.trim() && !searchingTree ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未找到文件" />
            ) : (
              <div className="code-search-hint">支持按文件名或完整路径搜索</div>
            )}
          </Spin>
        </div>
      </Modal>
      <Modal
        title={renameTarget?.isLeaf ? '重命名文件' : '重命名文件夹'}
        open={!!renameTarget}
        okText="重命名"
        cancelText="取消"
        width={420}
        confirmLoading={renameBusy}
        destroyOnHidden
        onOk={submitRename}
        onCancel={() => setRenameTarget(null)}
      >
        <div className="code-search-hint">{renameTarget?.key}</div>
        <Input
          autoFocus
          value={renameValue}
          placeholder="输入新的名称"
          onChange={(event) => setRenameValue(event.target.value)}
          onPressEnter={submitRename}
        />
      </Modal>
    </div>
  );
}
