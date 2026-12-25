import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Input, Button, Flex, Tag, Dropdown, Tooltip, Popconfirm, App, Image, Select, Segmented, Modal, Alert } from 'antd';
import { PaperClipOutlined, SendOutlined, CloseCircleOutlined, PlusOutlined, FolderOpenOutlined, CodeOutlined, CopyOutlined, RedoOutlined, BranchesOutlined, ThunderboltFilled, ArrowRightOutlined, ArrowUpOutlined, ArrowDownOutlined, SafetyCertificateOutlined, CheckOutlined, DownOutlined, ApartmentOutlined, EyeOutlined, EditOutlined, AimOutlined, SearchOutlined, CompressOutlined, DesktopOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import TaskCard from './TaskCard.jsx';
import GlobalAssistantMessage from './GlobalAssistantMessage.jsx';
import ConversationSearch from './ConversationSearch.jsx';
import ContextRing from './ContextRing.jsx';
import WorkspacePanel from './WorkspacePanel.jsx';
import RequirementSetupProgress from './RequirementSetupProgress.jsx';
import { NewProjectModal } from './ProjectSettings.jsx';
import ExternalSessionImportModal from './ExternalSessionImportModal.jsx';
import { ENGINE_CAPABILITIES_PENDING, ENGINE_LABEL, MULTI_AGENT_MODE, MULTI_AGENT_MODE_LABEL, REASONING_EFFORT_LABEL, effortForEngine, effortsForEngine, engineModelCatalog, isEngineAvailable, modelChoicesForEngine, modelLabel, modelForEngine, multiAgentModeForEngine, multiAgentModesForEngine, normalizeEngine } from '../constants/engines.js';
import { DELIVERY_MODE, deliveryModeForTaskStage } from '../constants/deliveryModes.js';
import { ensureRuntime } from '../utils/runtimeInstall.jsx';
import { quickMessageLabel } from '../utils/quickMessage.mjs';
import { hasPendingQueueItemDeliveryStarted } from '../utils/pendingQueue.mjs';
import { SLASH_COMMAND, SLASH_COMMANDS, matchingSlashCommands, parseSlashCommand } from '../utils/slashCommands.mjs';
import { navigateMessageHistory, sentMessageHistory } from '../utils/composerHistory.mjs';

const DEFAULT_MODEL_OPTION = '__default_model__';
const QUICK_PROFILE_KEY_PREFIX = 'quick-profile:';
const EMPTY_QUEUE = Object.freeze([]);
const EMPTY_ATTACHMENTS = Object.freeze([]);
const SCROLL_TOP_THRESHOLD = 24;
const SCROLL_BOTTOM_THRESHOLD = 60;

function queueDeliveryLabel(item, globalEntry = false) {
  if (item.sendError) return `⚠️ ${item.sendError}`;
  if (item.stopping) return '正在停止…';
  const deliveryStarted = hasPendingQueueItemDeliveryStarted(item);
  if (globalEntry) {
    if (item.sending) return '↗ 已发送，正在处理';
    return deliveryStarted ? '⏳ 正在重新发送' : '⏳ 待发送';
  }
  if (item.deliveryMode === DELIVERY_MODE.SUPPLEMENT) {
    return deliveryStarted ? '↗ 正在补充当前任务' : '⏳ 等待补充当前任务';
  }
  if (item.deliveryMode === DELIVERY_MODE.BATCH) {
    return deliveryStarted ? '↗ 正在加入当前批次' : '⏳ 等待加入当前批次';
  }
  return null;
}

const WORKSPACE_MODE = Object.freeze({ AUTO: 'auto', MAIN: 'main', BACKUP: 'backup' });
const BOARD_CONVERSATION_MODE = Object.freeze({ DISCUSSION: 'discussion', DEVELOPMENT: 'development' });
const REQUIREMENT_BRANCH_MODE = Object.freeze({ NEW: 'new', EXISTING: 'existing' });
const boardRequirementBranch = (title) => `feature/${String(title || '').trim().replace(/[\s~^:?*[\\/]+/g, '-')}`;
const boardRepositoryLabel = (item) => String(item.relativePath || '').replace(/\/\.$/, '') || item.name;
const PERMISSION_OPTIONS = [
  { value: 'plan', label: '只读', menuLabel: '只读（仅分析）', icon: EyeOutlined },
  { value: 'acceptEdits', label: '工作区写入', menuLabel: '工作区写入', icon: EditOutlined },
  { value: 'bypassPermissions', label: '完全访问', menuLabel: '完全访问（高风险）', icon: SafetyCertificateOutlined },
];
const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|bmp|svg|ico)$/i;
// 电脑操作依赖 macOS 辅助功能/屏幕录制与原生 helper，其他平台不展示该斜杠命令。
const IS_MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || '');
const SLASH_COMMAND_ICONS = Object.freeze({
  [SLASH_COMMAND.GOAL]: AimOutlined,
  [SLASH_COMMAND.PLAN]: ApartmentOutlined,
  [SLASH_COMMAND.COMPUTER]: DesktopOutlined,
  [SLASH_COMMAND.REVIEW]: SearchOutlined,
  [SLASH_COMMAND.COMPACT]: CompressOutlined,
});

function isImageAttachment(attachment) {
  return String(attachment?.type || '').startsWith('image/') || IMAGE_EXTENSIONS.test(String(attachment?.name || attachment?.path || ''));
}

function selectedPageText(container) {
  const selection = window.getSelection();
  const text = selection?.toString() || '';
  if (!text.trim() || !selection?.anchorNode || !selection?.focusNode) return '';
  if (!container.contains(selection.anchorNode) || !container.contains(selection.focusNode)) return '';
  return text;
}

// 消息气泡里标出这条消息是通过哪个 / 快捷命令发起的
function SlashCommandTag({ id, queued }) {
  if (!id) return null;
  const command = SLASH_COMMANDS.find((item) => item.id === id);
  const Icon = SLASH_COMMAND_ICONS[id];
  return (
    <span
      className="message-slash-command"
      title="本条消息通过快捷命令发起"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        marginRight: 6,
        padding: '0 6px',
        borderRadius: 6,
        fontSize: 11,
        lineHeight: '18px',
        background: queued ? 'rgba(0,0,0,.06)' : 'rgba(255,255,255,.22)',
      }}
    >
      {Icon ? <Icon /> : null}
      {command ? command.name : `/${id}`}
    </span>
  );
}

function userMessageCopyText(message) {
  const command = SLASH_COMMANDS.find((item) => item.id === message?.slashCommand);
  if (!command) return message?.text || '';
  return message.text ? `${command.name} ${message.text}` : command.name;
}

// 用户消息气泡（右键菜单：复制/重发/分支）
function UserMsg({ text, slashCommand, commandOnly, attachments, editorContext, source, queued, queueLabel, cancelable = true, onCancel, onStop, onCopy, onResend, onBranch, onOpenAttachment, onDeleteAttachment }) {
  const [selectedText, setSelectedText] = useState('');
  const bubble = (
    <div className={queued ? undefined : 'message-context-menu'} onContextMenu={(event) => setSelectedText(selectedPageText(event.currentTarget))} style={{ position: 'relative', background: queued ? 'var(--ant-color-fill-secondary)' : 'var(--ant-color-primary)', color: queued ? 'var(--ant-color-text)' : '#fff', padding: '8px 12px', borderRadius: 12, borderTopRightRadius: 4, maxWidth: 640, whiteSpace: 'pre-wrap', wordBreak: 'break-word', border: queued ? '1px dashed var(--ant-color-border)' : 'none' }}><SlashCommandTag id={slashCommand} queued={queued} />{text}</div>
  );
  return (
    <Flex vertical align="flex-end" data-conversation-message style={{ marginBottom: 12 }}>
      {source === 'joyanywhere' ? <Tag color="blue" style={{ marginBottom: 4, marginInlineEnd: 0 }}>JoyAnywhere 移动端</Tag> : null}
      {queued ? bubble : (
        <Dropdown
          trigger={['contextMenu']}
          menu={{
            items: [
              ...(selectedText ? [{ key: 'copy-selection', icon: <CopyOutlined />, label: '复制选中文字' }] : []),
              { key: 'copy', icon: <CopyOutlined />, label: '复制整条消息', disabled: !text },
              ...(commandOnly ? [] : [{ key: 'resend', icon: <RedoOutlined />, label: '重发' }]),
              { key: 'branch', icon: <BranchesOutlined />, label: '从此消息分支' },
            ],
            onClick: ({ key }) => {
              if (key === 'copy-selection') onCopy?.(selectedText);
              else if (key === 'copy') onCopy?.();
              else if (key === 'resend') onResend?.();
              else if (key === 'branch') onBranch?.();
            },
          }}
        >
          {bubble}
        </Dropdown>
      )}
      {attachments?.length || editorContext?.selectedText ? (
        <div className="message-attachments">{(attachments || []).map((attachment, index) => (
          <Tag
            className="message-attachment"
            key={attachment.path || index}
            closable={!!onDeleteAttachment}
            onClose={(event) => { event.preventDefault(); onDeleteAttachment?.(attachment); }}
          >
            <button type="button" onClick={(event) => onOpenAttachment?.(attachment, event)} title={`打开 ${attachment.name}`}>📎 {attachment.name}</button>
          </Tag>
        ))}
          {editorContext?.selectedText ? (
            <details className="message-editor-selection">
              <summary title={editorContext.path}>
                <CodeOutlined /> <span>{editorContext.path} · 第{editorContext.startLine === editorContext.endLine
                  ? editorContext.startLine
                  : `${editorContext.startLine}-${editorContext.endLine}`}行</span>
              </summary>
              <pre>{editorContext.selectedText}</pre>
            </details>
          ) : null}
        </div>
      ) : null}
      {queued ? (
        <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--ant-color-text-tertiary)' }}>
          <span>{queueLabel || '⏳ 暂未能加入当前任务，完成后自动发送'}</span>
          {cancelable ? <a onClick={onCancel} style={{ fontSize: 11 }}>取消</a> : null}
          {onStop ? <a onClick={onStop} style={{ fontSize: 11 }}>停止</a> : null}
        </div>
      ) : null}
    </Flex>
  );
}

const StableTaskCard = memo(TaskCard);

function BranchableTaskCard({ msg, onBranch, onCopy }) {
  const [selectedText, setSelectedText] = useState('');
  return (
    <Dropdown
      trigger={['contextMenu']}
      menu={{
        items: [
          ...(selectedText ? [{ key: 'copy-selection', icon: <CopyOutlined />, label: '复制选中文字' }] : []),
          { key: 'branch', icon: <BranchesOutlined />, label: '从此消息分支' },
        ],
        onClick: ({ key }) => {
          if (key === 'copy-selection') onCopy(selectedText);
          else onBranch();
        },
      }}
    >
      <div className="branchable-task-card" data-conversation-message onContextMenu={(event) => setSelectedText(selectedPageText(event.currentTarget))}><StableTaskCard msg={msg} /></div>
    </Dropdown>
  );
}

export default function Chat({ projectsRevision = 0, onProjectsChange }) {
  const { message, modal } = App.useApp();
  const conv = useStore((s) => s.currentConv);
  const cfg = useStore((s) => s.cfg);
  const codexCurrentModel = useStore((s) => s.codexCurrentModel);
  const cliDefaults = useStore((s) => s.cliDefaults);
  const refreshCodexCurrentModel = useStore((s) => s.refreshCodexCurrentModel);
  const currentConvId = useStore((s) => s.currentConvId);
  const branchConv = useStore((s) => s.branchConv);
  const liveProgress = useStore((s) => s.liveProgress);
  const runningByConv = useStore((s) => s.runningByConv);
  const taskStageById = useStore((s) => s.taskStageById);
  const queue = useStore((s) => s.queueByConv[currentConvId] || EMPTY_QUEUE);
  const dequeue = useStore((s) => s.dequeue);
  const stopGlobalRouting = useStore((s) => s.stopGlobalRouting);
  const sendError = useStore((s) => s.sendErrorByConv[currentConvId] || '');
  const clearSendError = useStore((s) => s.clearSendError);
  const inputValue = useStore((s) => s.draftByConv[s.currentConvId || ''] || '');
  const setInputValue = useStore((s) => s.setInputValue);
  const focusRequest = useStore((s) => s.focusRequest);
  const sendTick = useStore((s) => s.sendTick);
  const pendingAttachments = useStore((s) => s.pendingAttachmentsByConv[currentConvId || ''] || EMPTY_ATTACHMENTS);
  const setPendingAttachments = useStore((s) => s.setPendingAttachments);
  const pendingEditorContext = useStore((s) => s.pendingEditorContextByConv[currentConvId || '']);
  const setPendingEditorContext = useStore((s) => s.setPendingEditorContext);
  // 空会话(currentConvId=null)时切的引擎/模型/推理强度/协同模式暂存在这，发消息建会话后应用
  const pendingEngine = useStore((s) => s.pendingEngine);
  const pendingModel = useStore((s) => s.pendingModel);
  const pendingEffort = useStore((s) => s.pendingEffort);
  const pendingMultiAgentMode = useStore((s) => s.pendingMultiAgentMode);
  const pendingPermissionMode = useStore((s) => s.pendingPermissionMode);
  const pendingProjectId = useStore((s) => s.pendingProjectId);
  const pendingProjectIds = useStore((s) => s.pendingProjectIds);
  const setPendingEngine = useStore((s) => s.setPendingEngine);
  const setPendingModel = useStore((s) => s.setPendingModel);
  const setPendingEffort = useStore((s) => s.setPendingEffort);
  const setPendingMultiAgentMode = useStore((s) => s.setPendingMultiAgentMode);
  const setPendingPermissionMode = useStore((s) => s.setPendingPermissionMode);
  const externalSessionOpen = useStore((s) => s.externalSessionImportOpen);
  const closeExternalSessionImport = useStore((s) => s.closeExternalSessionImport);
  const clearSelfDev = useStore((s) => s.clearSelfDev);
  const clearGlobalEntry = useStore((s) => s.clearGlobalEntry);
  const scrollRef = useRef(null);
  const composerRef = useRef(null);
  const composerHistoryIndexRef = useRef(-1);
  const composerHistoryDraftRef = useRef('');
  const slashMenuRef = useRef(null);
  const [fileDragging, setFileDragging] = useState(false);
  const [conversationSearchOpen, setConversationSearchOpen] = useState(false);
  const [conversationSearchQuery, setConversationSearchQuery] = useState('');
  const [conversationSearchSeq, setConversationSearchSeq] = useState(0);
  const pendingConversationSearch = useStore((s) => s.pendingConversationSearch);
  const [scrollButtons, setScrollButtons] = useState({ atTop: true, atBottom: true, scrollable: false });
  const [attachmentPreview, setAttachmentPreview] = useState(null);
  const [engineModelOpen, setEngineModelOpen] = useState(false);
  const [slashCommandIndex, setSlashCommandIndex] = useState(0);
  const [dismissedSlashValue, setDismissedSlashValue] = useState(null);
  const [liveEditorContext, setEditorContext] = useState(null);
  const editorContext = pendingEditorContext || liveEditorContext;
  const [capabilities, setCapabilities] = useState(ENGINE_CAPABILITIES_PENDING);
  const stickRef = useRef(true);        // 是否"贴底跟随":用户滚到接近底部时 true，往上翻查看历史时 false
  const composingRef = useRef(false);   // 输入法组合中(拼中文/选候选词)，此时回车是确认而非发送

  useEffect(() => {
    window.agent?.getCapabilities?.().then(setCapabilities).catch(() => {});
  }, []);
  useEffect(() => {
    if (!sendError || !currentConvId) return;
    message.error(sendError);
    clearSendError(currentConvId);
  }, [clearSendError, currentConvId, message, sendError]);
  useEffect(() => {
    if (focusRequest.target !== 'composer') return;
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [focusRequest]);
  // 会话内搜索：全局 Cmd+F 仍然搜收件箱，这里只搜当前会话正文。
  useEffect(() => {
    const openConversationSearch = () => {
      if (!useStore.getState().currentConvId) return;
      setConversationSearchQuery('');
      setConversationSearchOpen(true);
    };
    window.addEventListener('conversation:search', openConversationSearch);
    return () => window.removeEventListener('conversation:search', openConversationSearch);
  }, []);
  useEffect(() => {
    setConversationSearchOpen(false);
    setConversationSearchQuery('');
    setConversationSearchSeq(0);
  }, [currentConvId]);
  // 从收件箱搜索结果点进会话：等新会话内容渲染后再打开会话内搜索并定位到关键词。
  useEffect(() => {
    if (!pendingConversationSearch || pendingConversationSearch.convId !== currentConvId) return undefined;
    const timer = requestAnimationFrame(() => {
      setConversationSearchQuery(pendingConversationSearch.query);
      setConversationSearchSeq(pendingConversationSearch.seq);
      setConversationSearchOpen(true);
      useStore.getState().clearPendingConversationSearch();
    });
    return () => cancelAnimationFrame(timer);
  }, [currentConvId, pendingConversationSearch]);
  useEffect(() => {
    composerHistoryIndexRef.current = -1;
    composerHistoryDraftRef.current = '';
  }, [currentConvId]);
  const [orchestrate, setOrchestrate] = useState(false);   // "拆分执行"开关：把大任务拆成子任务逐个 fresh worker 执行

  const [projects, setProjects] = useState([]);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [selectedProjectIds, setSelectedProjectIds] = useState([]);
  const selectedProjectId = selectedProjectIds[0];
  const [selectedWorkspace, setSelectedWorkspace] = useState(WORKSPACE_MODE.AUTO);
  const [boardConversation, setBoardConversation] = useState(null);
  const [boardConversationBusy, setBoardConversationBusy] = useState(false);
  const [boardSetupProgress, setBoardSetupProgress] = useState(null);
  const selectableProjects = projects.filter((project) => !project.selfDev);
  const boardRepositoryConfigs = (boardConversation?.repositoryPaths || []).map((repoPath) => ({
    repoPath,
    branch: boardConversation.branch,
    mode: boardConversation.branchMode,
    ...boardConversation.repositorySettings[repoPath],
  }));
  const boardRepositoryPickerVisible = Boolean(boardConversation)
    && boardConversation.repositories.length !== boardConversation.projectIds.length;
  const boardDevelopmentValid = boardRepositoryConfigs.length > 0 && boardRepositoryConfigs.every((item) => item.branch?.trim());

  async function createBoardConversation(task, projectId, title, permissionMode, mode, configs, projectIds) {
    if (!projectId || !projectIds?.length || !String(title || '').trim() || boardConversationBusy) return;
    if (mode === BOARD_CONVERSATION_MODE.DEVELOPMENT && (!configs.length || configs.some((item) => !item.branch?.trim()))) return;
    setBoardConversationBusy(true);
    setBoardSetupProgress(null);
    try {
      let record = await window.agent.createRequirementFromTask(projectId, task, title, undefined, projectIds);
      if (mode === BOARD_CONVERSATION_MODE.DEVELOPMENT) {
        setBoardConversation((current) => ({ ...current, requirementId: record.id }));
        record = await window.agent.startRequirement(projectId, record.id, undefined, undefined, configs);
        if (record.overviewWarning) message.warning(record.overviewWarning);
      }
      const conversationId = record.activatedConversationIds?.[0]
        || (await window.agent.createConversation(projectId, undefined, permissionMode, record.id)).id;
      await useStore.getState().openConv(conversationId);
      await useStore.getState().refreshConvs();
      setBoardConversation(null);
      setSelectedProjectIds([]);
      setSelectedWorkspace(WORKSPACE_MODE.AUTO);
      message.success(record.ready ? '已创建开发会话并带入看板资料' : '已创建需求讨论会话并带入看板资料，可在需求管理中开始开发');
    } catch (failure) {
      message.error(failure.message || '创建需求会话失败');
    } finally {
      setBoardConversationBusy(false);
    }
  }

  async function selectProjectFolder() {
    const folder = await window.agent.pickProjectDir();
    if (!folder) return;
    const existing = projects.find((project) => project.path === folder);
    if (existing) {
      if (existing.selfDev) return message.warning('不能将本产品目录作为业务项目');
      setSelectedProjectIds((current) => current.includes(existing.id) ? current : [...current, existing.id]);
    } else {
      const base = folder.split(/[\\/]+/).filter(Boolean).pop() || 'project';
      const prefix = base.replace(/[^a-zA-Z0-9_-]/g, '') || 'project';
      const used = new Set(projects.map((project) => project.id));
      let id = prefix;
      for (let suffix = 2; used.has(id); suffix += 1) id = `${prefix}-${suffix}`;
      const result = await window.agent.addProject({ id, path: folder, name: base });
      if (!result?.ok) return message.error(result?.error || '添加目录失败');
      setProjects(result.projects);
      setSelectedProjectIds((current) => current.includes(id) ? current : [...current, id]);
      onProjectsChange?.();
    }
    setSelectedWorkspace(WORKSPACE_MODE.AUTO);
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  useEffect(() => {
    setEditorContext(window.__msgAgentEditorContexts?.[currentConvId] || null);
    const handleEditorContext = (event) => {
      if (event.detail?.convId !== currentConvId) return;
      setEditorContext(event.detail.context || null);
      if (event.detail.context?.selectedText) setPendingEditorContext(currentConvId, null);
    };
    window.addEventListener('code-workspace:editor-context', handleEditorContext);
    return () => window.removeEventListener('code-workspace:editor-context', handleEditorContext);
  }, [currentConvId, setPendingEditorContext]);

  useEffect(() => {
    if (currentConvId) return;
    const nextProjectIds = pendingProjectIds?.length
      ? pendingProjectIds
      : (pendingProjectId ? [pendingProjectId] : []);
    if (!nextProjectIds.length) return;
    setSelectedProjectIds(nextProjectIds);
    setSelectedWorkspace(WORKSPACE_MODE.AUTO);
    if (pendingProjectIds?.length) useStore.getState().setPendingProjectIds(undefined);
    if (pendingProjectId) useStore.getState().setPendingProjectId(undefined);
  }, [pendingProjectId, pendingProjectIds, currentConvId]);

  useEffect(() => {
    if (currentConvId || !window.agent) return;
    window.agent.listProjects()
      .then(({ projects: list }) => setProjects(list || []))
      .catch(() => setProjects([]));
  }, [currentConvId, projectsRevision]);

  useEffect(() => {
    if (!window.agent?.onRequirementSetupProgress) return undefined;
    return window.agent.onRequirementSetupProgress(setBoardSetupProgress);
  }, []);

  useEffect(() => {
    const handleBoardConversation = async (event) => {
      const task = event.detail?.task;
      if (!task) return;
      try {
        const result = await window.agent.listProjects();
        const list = (result.projects || []).filter((project) => !project.selfDev);
        setProjects(result.projects || []);
        const taskNames = [task.projectName, task.systemName].map((value) => String(value || '').trim().toLowerCase()).filter(Boolean);
        const matches = list.filter((project) => {
          const descriptionName = String(project.description || '').match(/^【([^】]+)】/)?.[1];
          const pathName = String(project.path || '').split(/[\\/]+/).filter(Boolean).pop();
          const labels = [project.name, project.id, descriptionName, pathName, ...(project.keywords || [])]
            .map((value) => String(value || '').trim().toLowerCase()).filter(Boolean);
          return labels.some((label) => taskNames.includes(label));
        });
        const currentProjectId = selectedProjectId || useStore.getState().currentConv?.initialProjectId;
        setBoardSetupProgress(null);
        const primaryProjectId = matches[0]?.id || (list.some((project) => project.id === currentProjectId) ? currentProjectId : list[0]?.id);
        setBoardConversation({
          task,
          title: task.requirementName,
          permissionMode: currentPermissionMode,
          mode: BOARD_CONVERSATION_MODE.DEVELOPMENT,
          branchMode: REQUIREMENT_BRANCH_MODE.NEW,
          branch: boardRequirementBranch(task.requirementName),
          repositories: [],
          repositoryPaths: [],
          repositorySettings: {},
          repositoryLoading: true,
          repositoryError: '',
          projectId: primaryProjectId,
          projectIds: primaryProjectId ? [primaryProjectId] : [],
          projects: list,
        });
      } catch (failure) {
        message.error(failure.message || '读取项目列表失败');
      }
    };
    window.addEventListener('task-board:create-conversation', handleBoardConversation);
    return () => window.removeEventListener('task-board:create-conversation', handleBoardConversation);
  }, [message, selectedProjectId, boardConversationBusy]);

  useEffect(() => {
    const projectIds = boardConversation?.projectIds || [];
    if (!projectIds.length) return undefined;
    let cancelled = false;
    setBoardConversation((current) => current?.projectIds?.join(',') === projectIds.join(',') ? {
      ...current, repositories: [], repositoryPaths: [], repositorySettings: {}, repositoryLoading: true, repositoryError: '',
    } : current);
    window.agent.listRequirementRepositories(projectIds).then((items) => {
      if (cancelled) return;
      setBoardConversation((current) => current?.projectIds?.join(',') === projectIds.join(',') ? {
        ...current, repositories: items, repositoryPaths: items.map((item) => item.path), repositoryLoading: false,
      } : current);
    }).catch((failure) => {
      if (cancelled) return;
      setBoardConversation((current) => current?.projectIds?.join(',') === projectIds.join(',') ? { ...current, repositoryLoading: false, repositoryError: failure.message } : current);
    });
    return () => { cancelled = true; };
  }, [boardConversation?.projectIds?.join(',')]);

  function changeBoardTitle(title) {
    setBoardConversation((current) => {
      const previousDefault = boardRequirementBranch(current.title);
      const branch = boardRequirementBranch(title);
      return {
        ...current,
        title,
        branch: current.branch === previousDefault ? branch : current.branch,
        repositorySettings: Object.fromEntries(Object.entries(current.repositorySettings).map(([repoPath, setting]) => [repoPath, {
          ...setting, branch: setting.branch === previousDefault ? branch : setting.branch,
        }])),
      };
    });
  }

  function changeBoardRepositories(repositoryPaths) {
    setBoardConversation((current) => ({
      ...current,
      repositoryPaths,
      repositorySettings: Object.fromEntries(repositoryPaths.map((repoPath) => [repoPath, current.repositorySettings[repoPath] || { branch: current.branch, mode: current.branchMode }])),
    }));
  }

  function updateBoardRepository(repoPath, patch) {
    setBoardConversation((current) => ({
      ...current,
      repositorySettings: {
        ...current.repositorySettings,
        [repoPath]: { branch: current.branch, mode: current.branchMode, ...current.repositorySettings[repoPath], ...patch },
      },
    }));
  }

  // 新任务里选的项目/工作区属于「新任务草稿」：切到别的会话再切回来要保留，
  // 只在真正发出消息、建出新会话后复位（见 doSend）。

  const liveIds = Object.keys(liveProgress).filter((tid) => liveProgress[tid].convId === currentConvId);
  const liveMsgIds = new Set(liveIds.map((tid) => liveProgress[tid].msgId));
  const running = currentConvId && runningByConv[currentConvId];
  const currentTaskStage = running ? taskStageById[running] : null;

  // 引擎/模型选择器的当前值：空会话读暂存(pending，未设为 undefined)，有会话读 conv。
  // '' 是合法值(claude 的"CLI默认")，故用 undefined 区分"未选择"；?? '' 归一成选中 key。
  const curEngineSel = (currentConvId ? conv?.engine : pendingEngine) ?? '';
  const curModelSel = (currentConvId ? conv?.model : pendingModel) ?? '';
  // 实际生效引擎(用于取模型下拉列表和算模型标签)：选了就用选的，没选则全局默认。
  const effEngineSel = normalizeEngine(curEngineSel || cfg?.defaultEngine || 'claude');
  const availableEngineModels = engineModelCatalog(cfg?.modelCatalog);
  const effectiveModelSel = curEngineSel
    ? modelForEngine(effEngineSel, curModelSel, cfg?.modelCatalog)
    : modelForEngine(effEngineSel, cfg?.defaultModel || '', cfg?.modelCatalog);
  const availableEngineEntries = Object.keys(availableEngineModels)
    .filter((engine) => isEngineAvailable(capabilities, engine))
    .map((engine) => [engine, modelChoicesForEngine(
      engine,
      cfg?.modelCatalog,
      cliDefaults?.[engine]?.model || (engine === 'codex' ? codexCurrentModel : ''),
      engine === effEngineSel ? effectiveModelSel : '',
    )]);
  const availableEfforts = effortsForEngine(effEngineSel);
  const currentEffort = currentConvId
    ? conv?.effort
    : (pendingEffort !== undefined ? pendingEffort : cfg?.defaultEffort);
  const cliEffort = effortForEngine(effEngineSel, cliDefaults?.[effEngineSel]?.effort);
  const effectiveEffortSel = effortForEngine(effEngineSel, currentEffort) || cliEffort || availableEfforts[0] || '';
  const availableMultiAgentModes = multiAgentModesForEngine(effEngineSel);
  const currentMultiAgentMode = currentConvId ? conv?.multiAgentMode : pendingMultiAgentMode;
  const effectiveMultiAgentMode = multiAgentModeForEngine(effEngineSel, currentMultiAgentMode)
    || multiAgentModeForEngine(effEngineSel, cliDefaults?.[effEngineSel]?.multiAgentMode)
    || MULTI_AGENT_MODE.STANDARD;
  const selectedEngineModelKey = `${effEngineSel}:${effectiveModelSel || DEFAULT_MODEL_OPTION}`;
  const selectedEffortKey = `effort:${effectiveEffortSel}`;
  const selectedMultiAgentModeKey = `multi-agent:${effectiveMultiAgentMode}`;
  const engineModelChoices = availableEngineEntries.flatMap(([engine, models]) => (
    models.map((model) => ({
      key: `${engine}:${model.value || DEFAULT_MODEL_OPTION}`,
      engine,
      model: model.value || '',
      label: model.label,
    }))
  ));
  const modelMenuItems = availableEngineEntries.map(([engine, models]) => ({
    key: `engine-menu:${engine}`,
    label: ENGINE_LABEL[engine],
    popupClassName: 'composer-engine-model-popup composer-engine-model-popup--models',
    children: models.map((model) => {
      const key = `${engine}:${model.value || DEFAULT_MODEL_OPTION}`;
      const label = model.label;
      return {
        key,
        className: selectedEngineModelKey === key ? 'composer-engine-model-popup__selected' : '',
        label: (
          <span className="composer-engine-model-popup__option">
            <span>{label}</span>
            {selectedEngineModelKey === key ? <CheckOutlined /> : null}
          </span>
        ),
      };
    }),
  }));
  const currentEngineLabel = ENGINE_LABEL[effEngineSel] || effEngineSel;
  const currentModelLabel = modelLabel(
    effEngineSel,
    effectiveModelSel,
    cfg?.modelCatalog,
    cliDefaults?.[effEngineSel]?.model || (effEngineSel === 'codex' ? codexCurrentModel : ''),
  );
  const currentEffortLabel = REASONING_EFFORT_LABEL[effectiveEffortSel];
  const currentMultiAgentModeLabel = MULTI_AGENT_MODE_LABEL[effectiveMultiAgentMode];
  const engineModelMenuItems = [
    {
      key: 'model-menu',
      popupClassName: 'composer-engine-model-popup',
      label: (
        <span className="composer-engine-model-popup__setting">
          <span>模型</span>
          <span>{currentModelLabel}</span>
        </span>
      ),
      children: modelMenuItems,
    },
    ...(availableEfforts.length ? [{
      key: 'effort-menu',
      label: (
        <span className="composer-engine-model-popup__setting">
          <span>推理强度</span>
          <span>{currentEffortLabel}</span>
        </span>
      ),
      children: availableEfforts.map((effort) => {
        const key = `effort:${effort}`;
        return {
          key,
          className: selectedEffortKey === key ? 'composer-engine-model-popup__selected' : '',
          label: (
            <span className="composer-engine-model-popup__option">
              <span>{REASONING_EFFORT_LABEL[effort]}</span>
              {selectedEffortKey === key ? <CheckOutlined /> : null}
            </span>
          ),
        };
      }),
    }] : []),
    ...(availableMultiAgentModes.length ? [{
      key: 'multi-agent-menu',
      label: (
        <span className="composer-engine-model-popup__setting">
          <span>协同模式</span>
          <span>{currentMultiAgentModeLabel}</span>
        </span>
      ),
      children: availableMultiAgentModes.map((mode) => {
        const key = `multi-agent:${mode}`;
        return {
          key,
          className: selectedMultiAgentModeKey === key ? 'composer-engine-model-popup__selected' : '',
          label: (
            <span className="composer-engine-model-popup__option">
              <span>{MULTI_AGENT_MODE_LABEL[mode]}</span>
              {selectedMultiAgentModeKey === key ? <CheckOutlined /> : null}
            </span>
          ),
        };
      }),
    }] : []),
  ];
  const quickProfileMenuItems = (cfg?.quickProfiles || []).map((profile, index) => {
    if (!isEngineAvailable(capabilities, profile.engine)) return null;
    const model = availableEngineModels[profile.engine]?.find((item) => item.value === profile.model);
    if (!model) return null;
    const selected = effEngineSel === profile.engine && effectiveModelSel === profile.model
      && (currentEffort || '') === (profile.effort || '');
    return {
      key: `${QUICK_PROFILE_KEY_PREFIX}${index}`,
      className: selected ? 'composer-engine-model-popup__selected' : '',
      label: (
        <span className="composer-engine-model-popup__option">
          <span>{ENGINE_LABEL[profile.engine]} · {modelLabel(profile.engine, profile.model, cfg?.modelCatalog, cliDefaults?.[profile.engine]?.model || (profile.engine === 'codex' ? codexCurrentModel : ''))} · {REASONING_EFFORT_LABEL[profile.effort] || '跟随引擎默认'}</span>
          {selected ? <CheckOutlined /> : null}
        </span>
      ),
    };
  }).filter(Boolean);

  const fixedFullAccess = conv?.selfDev || conv?.globalEntry;
  const currentPermissionMode = fixedFullAccess
    ? 'bypassPermissions'
    : (currentConvId ? (conv?.permissionMode || 'acceptEdits') : (pendingPermissionMode || cfg?.defaultPermissionMode || 'acceptEdits'));
  const currentPermission = PERMISSION_OPTIONS.find((option) => option.value === currentPermissionMode)
    || PERMISSION_OPTIONS[1];
  const slashCommands = useMemo(() => matchingSlashCommands(inputValue)
    .filter((command) => command.id !== SLASH_COMMAND.COMPUTER || IS_MAC)
    .map((command) => ({
      ...command,
      icon: SLASH_COMMAND_ICONS[command.id],
    })), [inputValue]);
  const visibleSlashCommands = dismissedSlashValue === inputValue ? [] : slashCommands;

  useEffect(() => {
    if (!visibleSlashCommands.length) return undefined;
    const handlePointerDown = (event) => {
      const composerElement = composerRef.current?.nativeElement || composerRef.current?.resizableTextArea?.textArea;
      if (composerElement?.contains(event.target) || slashMenuRef.current?.contains(event.target)) return;
      setDismissedSlashValue(inputValue);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [inputValue, visibleSlashCommands.length]);

  async function selectEngineModel(key) {
    const selected = engineModelChoices.find((choice) => choice.key === key);
    if (!selected) return;

    const nextEngine = selected?.engine || '';
    const effectiveEngine = normalizeEngine(nextEngine || cfg?.defaultEngine || 'claude');
    const nextModel = modelForEngine(effectiveEngine, selected?.model || '', cfg?.modelCatalog);

    if (!currentConvId) {
      setPendingEngine(nextEngine);
      setPendingModel(nextModel);
      if (currentEffort !== undefined) setPendingEffort(effortForEngine(effectiveEngine, currentEffort));
      if (currentMultiAgentMode !== undefined) setPendingMultiAgentMode(multiAgentModeForEngine(effectiveEngine, currentMultiAgentMode));
    } else {
      await window.agent.setConvEngine(currentConvId, nextEngine || null);
      await window.agent.setConvModel(currentConvId, nextModel || null);
      await useStore.getState().reloadCurrent();
    }

  }

  async function selectQuickProfile(key) {
    const profile = cfg?.quickProfiles?.[Number(key.slice(QUICK_PROFILE_KEY_PREFIX.length))];
    if (!profile || !isEngineAvailable(capabilities, profile.engine)
      || !availableEngineModels[profile.engine]?.some((model) => model.value === profile.model)) return;
    const effort = effortForEngine(profile.engine, profile.effort);
    if (!currentConvId) {
      setPendingEngine(profile.engine);
      setPendingModel(profile.model);
      setPendingEffort(effort);
      if (currentMultiAgentMode !== undefined) setPendingMultiAgentMode(multiAgentModeForEngine(profile.engine, currentMultiAgentMode));
      return;
    }
    await window.agent.setConvEngine(currentConvId, profile.engine);
    await window.agent.setConvModel(currentConvId, profile.model || null);
    await window.agent.setConvEffort(currentConvId, effort || null);
    await useStore.getState().reloadCurrent();
  }

  async function selectReasoningEffort(key) {
    const rawEffort = key.slice('effort:'.length);
    const nextEffort = effortForEngine(effEngineSel, rawEffort);
    if (!currentConvId) {
      setPendingEffort(nextEffort);
      return;
    }
    await window.agent.setConvEffort(currentConvId, nextEffort || null);
    await useStore.getState().reloadCurrent();
  }

  async function selectMultiAgentMode(key) {
    const rawMode = key.slice('multi-agent:'.length);
    const nextMode = multiAgentModeForEngine(effEngineSel, rawMode);
    if (!currentConvId) {
      setPendingMultiAgentMode(nextMode);
      return;
    }
    await window.agent.setConvMultiAgentMode(currentConvId, nextMode || null);
    await useStore.getState().reloadCurrent();
  }

  async function selectPermissionMode(permissionMode, notify = true) {
    if (fixedFullAccess || running) return false;
    if (!currentConvId) {
      setPendingPermissionMode(permissionMode);
      return true;
    }
    const result = await window.agent.setConvPermission(currentConvId, permissionMode);
    if (!result?.ok) {
      message.error(result?.error || '权限设置失败');
      return false;
    }
    await useStore.getState().reloadCurrent();
    const permission = PERMISSION_OPTIONS.find((option) => option.value === permissionMode);
    if (notify) message.success(`当前会话已设为${permission?.label || '指定权限'}`);
    return true;
  }

  const messages = (conv && conv.messages) || [];
  const messageHistory = useMemo(() => sentMessageHistory(messages), [messages]);
  const quickMessages = Array.isArray(cfg?.quickMessages) ? cfg.quickMessages.filter(Boolean) : [];

  const syncScrollState = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickRef.current = distanceToBottom < SCROLL_BOTTOM_THRESHOLD;
    const next = {
      atTop: el.scrollTop <= SCROLL_TOP_THRESHOLD,
      atBottom: distanceToBottom <= SCROLL_BOTTOM_THRESHOLD,
      scrollable: el.scrollHeight - el.clientHeight > SCROLL_BOTTOM_THRESHOLD,
    };
    setScrollButtons((prev) => (prev.atTop === next.atTop && prev.atBottom === next.atBottom && prev.scrollable === next.scrollable ? prev : next));
  }, []);

  const scrollToEdge = useCallback((edge) => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = edge === 'bottom';
    el.scrollTo({ top: edge === 'bottom' ? el.scrollHeight : 0, behavior: 'smooth' });
  }, []);

  const scrollToBottom = useCallback(() => {
    stickRef.current = true;
    requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
      syncScrollState();
    });
  }, [syncScrollState]);

  // 内容更新(新消息/进度流/排队)：只有用户当前贴在底部才自动跟随滚动；
  // 往上翻看历史时(stickRef=false)不打扰——即便别的会话在跑刷新了 liveProgress 也不强拉到底。
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
    syncScrollState();
  }, [conv, liveProgress, queue.length, syncScrollState]);

  // 切换会话：强制跳到最新并重置为贴底跟随。
  useEffect(() => {
    stickRef.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    syncScrollState();
  }, [currentConvId, syncScrollState]);

  // 消息区尺寸变化(窗口缩放/分栏切换)后，滚动按钮的显示条件要跟着更新。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => syncScrollState());
    observer.observe(el);
    return () => observer.disconnect();
  }, [syncScrollState]);

  // 挂载时读取 Claude/Codex CLI 当前模型和推理强度，供选择器展示。
  useEffect(() => { refreshCodexCurrentModel(); }, []);

  // 监听用户滚动，实时更新"是否贴底"以及顶部/底部快捷按钮的显示。
  function onScroll() {
    syncScrollState();
  }

  // 所有斜杠命令都在消息流里留下带命令标识的记录；/computer 的记录由真实任务消息承载。
  async function recordSlashCommand(commandId, text) {
    if (!currentConvId || !window.agent?.appendSlashCommand) return;
    await window.agent.appendSlashCommand(currentConvId, { command: commandId, text }).catch(() => {});
    await useStore.getState().reloadCurrent();
  }

  async function executeSlashCommand(parsed) {
    const { command, argument } = parsed;
    if (!currentConvId && command.id !== SLASH_COMMAND.COMPUTER) {
      message.warning('请先创建或打开一个会话');
      return;
    }
    if (running && command.id !== SLASH_COMMAND.GOAL && command.id !== SLASH_COMMAND.COMPUTER) {
      message.warning('任务运行中暂不能执行该命令');
      return;
    }

    if (command.id === SLASH_COMMAND.COMPUTER) {
      if (!argument) {
        setInputValue('/computer ');
        message.info(cfg?.computerUse?.enabled
          ? '请在 /computer 后输入要操作的桌面任务'
          : '电脑操作未开启；输入任务后会先确认开启');
        return;
      }
      if (!currentConvId && !selectedProjectIds.length) {
        message.warning('请先选择项目，再发起新任务');
        return;
      }
      if (cfg?.computerUse?.enabled !== true) {
        const confirmed = await new Promise((resolve) => {
          modal.confirm({
            title: '开启电脑操作并执行？',
            content: '电脑操作是全局能力：Agent 只能操作你授权过的应用，首次操作会弹窗确认；终端、系统设置、密码管理和 msg-agent 自身始终禁止。开启后还需在系统设置中授予辅助功能与屏幕录制权限。',
            okText: '开启并执行',
            cancelText: '取消',
            onOk: () => resolve(true),
            onCancel: () => resolve(false),
          });
        });
        if (!confirmed) return;
        try {
          const nextCfg = await window.agent.setConfig({
            computerUse: { ...(cfg?.computerUse || {}), enabled: true },
          });
          if (nextCfg) useStore.getState().setCfg(nextCfg);
        } catch (error) {
          message.error(`开启电脑操作失败：${error.message}`);
          return;
        }
        message.success('已开启电脑操作');
      }
      await doSend(DELIVERY_MODE.QUEUE, { message: argument, skipSlash: true, computerUse: true, slashCommand: SLASH_COMMAND.COMPUTER });
      return;
    }

    if (command.id === SLASH_COMMAND.COMPACT) {
      const hide = message.loading('正在压缩上下文…', 0);
      try {
        const result = await window.agent.compactConversation(currentConvId);
        if (!result?.ok) throw new Error(result?.error || '压缩失败');
        await recordSlashCommand(SLASH_COMMAND.COMPACT, '已压缩当前会话上下文');
        message.success(result.mode === 'summary' && result.note
          ? `上下文压缩完成：${result.note}`
          : '上下文压缩完成');
      } catch (error) {
        message.error(`压缩失败：${error.message}`);
      } finally {
        hide();
      }
      return;
    }

    if (command.id === SLASH_COMMAND.PLAN) {
      if (conv?.selfDev) {
        message.warning('selfDev 会话固定为完全访问，不能切换规划模式');
        return;
      }
      const defaultMode = cfg?.defaultPermissionMode === 'plan' ? 'acceptEdits' : (cfg?.defaultPermissionMode || 'acceptEdits');
      const nextMode = currentPermissionMode === 'plan' ? defaultMode : 'plan';
      if (await selectPermissionMode(nextMode, false)) {
        await recordSlashCommand(SLASH_COMMAND.PLAN, nextMode === 'plan' ? '已进入只读规划模式' : '已退出只读规划模式');
        message.info(nextMode === 'plan' ? '已进入只读规划模式' : '已退出只读规划模式');
      }
      return;
    }

    if (command.id === SLASH_COMMAND.REVIEW) {
      const target = [...messages].reverse().find((item) => item.role === 'agent' && !item.assistantKind && item.status === 'executed');
      if (!target) {
        message.warning('当前会话没有可验收的已完成任务');
        return;
      }
      await recordSlashCommand(SLASH_COMMAND.REVIEW, '验收最近完成的任务');
      const result = await window.agent.runTaskReview(currentConvId, target.id);
      if (!result?.ok) message.error(result?.error || '代码审查失败');
      else message.success('代码审查完成');
      return;
    }

    if (command.id === SLASH_COMMAND.GOAL) {
      if (!argument) {
        setInputValue('/goal ');
        message.info('请在 /goal 后输入目标内容');
        return;
      }
      const clearGoal = ['clear', '取消', '清除'].includes(argument.toLowerCase());
      const result = await window.agent.setConversationGoal(currentConvId, clearGoal ? null : argument);
      if (!result?.ok) {
        message.error(result?.error || '目标设置失败');
        return;
      }
      await recordSlashCommand(SLASH_COMMAND.GOAL, clearGoal ? '已清除持续目标' : argument);
      message.success(clearGoal ? '已清除持续目标' : '已设置持续目标');
    }
  }

  async function doSend(deliveryMode = running
    ? deliveryModeForTaskStage(DELIVERY_MODE.BATCH, currentTaskStage)
    : DELIVERY_MODE.QUEUE, options = {}) {
    const msg = String(options.message ?? inputValue).trim();
    if (!msg && !pendingAttachments.length) return;
    composerHistoryIndexRef.current = -1;
    composerHistoryDraftRef.current = '';
    const slashCommand = (pendingAttachments.length || options.skipSlash) ? null : parseSlashCommand(msg);
    if (slashCommand) {
      setInputValue('');
      await executeSlashCommand(slashCommand);
      return;
    }
    if (!currentConvId && !selectedProjectIds.length) {
      message.warning('请先选择项目，再发起新任务');
      return;
    }
    if (!await ensureRuntime(effEngineSel, { modal, message })) return;
    scrollToBottom();
    setInputValue('');   // 先清空来源会话的草稿（未选中会话时清 '' key），避免下面切到新会话后误清新会话草稿
    let cid = currentConvId;
    if (!cid) {
      const c = await window.agent.createConversation(
        selectedProjectIds[0],
        selectedWorkspace,
        currentPermissionMode,
        undefined,
        selectedProjectIds,
      );
      cid = c.id;
      // 项目/工作区只是新任务草稿，已用于建会话后复位，下次新任务重新选择。
      setSelectedProjectIds([]);
      setSelectedWorkspace(WORKSPACE_MODE.AUTO);
      // 应用空会话期间暂存的引擎/模型/推理强度(必须在 openConv 前写盘，openConv 读回的 conv 才带上；
      // 且 openConv 会清 pending)。undefined=未暂存则不动，沿用全局默认。
      if (pendingEngine !== undefined) await window.agent.setConvEngine(cid, pendingEngine || null);
      if (pendingModel !== undefined) await window.agent.setConvModel(cid, pendingModel || null);
      if (pendingEffort !== undefined) await window.agent.setConvEffort(cid, pendingEffort || null);
      if (pendingMultiAgentMode !== undefined) await window.agent.setConvMultiAgentMode(cid, pendingMultiAgentMode || null);
      await useStore.getState().openConv(cid);
      await useStore.getState().refreshConvs();
    }
    const atts = pendingAttachments.slice();
    setPendingAttachments(currentConvId, []);
    // 排队串行:入队并触发泵。运行中会自动排在后面,不再是"停止"。
    const effectiveOrchestrate = !options.computerUse && deliveryMode === DELIVERY_MODE.QUEUE ? orchestrate : false;
    useStore.getState().submitMessage(cid, msg, atts, effectiveOrchestrate, null, deliveryMode, editorContext, { computerUse: options.computerUse === true, slashCommand: options.slashCommand || null });
    setPendingEditorContext(currentConvId, null);
  }

  function selectSlashCommand(command) {
    if (!command) return;
    const nextValue = `${command.name}${command.acceptsArgument ? ' ' : ''}`;
    setInputValue(nextValue);
    setDismissedSlashValue(nextValue);
    setSlashCommandIndex(0);
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  function handleComposerKeyDown(event) {
    if (visibleSlashCommands.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const offset = event.key === 'ArrowDown' ? 1 : -1;
        setSlashCommandIndex((index) => (index + offset + visibleSlashCommands.length) % visibleSlashCommands.length);
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault();
        selectSlashCommand(visibleSlashCommands[slashCommandIndex] || visibleSlashCommands[0]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setDismissedSlashValue(inputValue);
        return;
      }
    }

    if (!event.nativeEvent.isComposing && !composingRef.current && !event.altKey && !event.metaKey && !event.ctrlKey
      && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      const input = event.currentTarget;
      const atFirstLine = !input.value.slice(0, input.selectionStart).includes('\n');
      const atLastLine = !input.value.slice(input.selectionEnd).includes('\n');
      const direction = event.key === 'ArrowUp' ? -1 : 1;
      if ((direction < 0 && atFirstLine) || (direction > 0 && atLastLine)) {
        if (composerHistoryIndexRef.current < 0) composerHistoryDraftRef.current = inputValue;
        const next = navigateMessageHistory(messageHistory, composerHistoryIndexRef.current, composerHistoryDraftRef.current, direction);
        if (next.index !== composerHistoryIndexRef.current) {
          event.preventDefault();
          composerHistoryIndexRef.current = next.index;
          setInputValue(next.value);
          requestAnimationFrame(() => {
            const element = composerRef.current?.nativeElement || composerRef.current?.resizableTextArea?.textArea;
            element?.setSelectionRange(next.value.length, next.value.length);
          });
          return;
        }
      }
    }

    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !composingRef.current) {
      event.preventDefault();
      if (running && event.altKey) doSend(DELIVERY_MODE.SUPPLEMENT);
      else if (running && (event.metaKey || event.ctrlKey)) doSend(DELIVERY_MODE.QUEUE);
      else doSend();
    }
  }

  useEffect(() => { if (sendTick > 0) doSend(); /* eslint-disable-next-line */ }, [sendTick]);

  async function pickFiles() {
    const picked = await window.agent.pickFiles();
    if (picked && picked.length) appendAttachments(picked);
  }
  function appendAttachments(files) {
    const current = useStore.getState().pendingAttachmentsByConv[currentConvId || ''] || [];
    const existingPaths = new Set(current.map((attachment) => attachment.path));
    const additions = files.filter((file) => file?.path && !existingPaths.has(file.path));
    if (additions.length) setPendingAttachments(currentConvId, [...current, ...additions]);
  }

  async function openAttachment(attachment, event) {
    if (!attachment?.path) return;
    if (event?.metaKey || event?.ctrlKey) {
      const result = await window.agent.showItemInFolder(attachment.path);
      if (!result?.ok) message.error(`定位文件失败：${result?.error || '未知错误'}`);
      return;
    }
    if (isImageAttachment(attachment)) {
      const result = await window.agent.readAttachmentImage(attachment.path);
      if (result?.ok) {
        setAttachmentPreview({ name: attachment.name || '图片预览', dataUrl: result.dataUrl });
        return;
      }
      message.warning(result?.error || '图片预览失败，将使用系统应用打开');
    }
    const error = await window.agent.openFile(attachment.path);
    if (error) message.error(`打开文件失败：${error}`);
  }

  async function removePendingAttachment(attachment) {
    const current = useStore.getState().pendingAttachmentsByConv[currentConvId || ''] || [];
    setPendingAttachments(currentConvId, current.filter((item) => item.path !== attachment.path));
    await window.agent.discardTemporaryAttachment(attachment.path);
  }

  function deleteSentAttachment(msgId, attachment) {
    modal.confirm({
      title: '删除附件？',
      content: `将从此会话中永久删除「${attachment.name}」。`,
      okText: '删除',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        const result = await window.agent.deleteAttachment({ convId: currentConvId, msgId, filePath: attachment.path });
        if (!result?.ok) throw new Error(result?.error || '删除失败');
        await useStore.getState().reloadCurrent();
        message.success('附件已删除');
      },
    });
  }
  async function handlePaste(event) {
    const clipboardData = event.clipboardData;
    if (!clipboardData) return;
    const pastedFiles = Array.from(clipboardData.files || [])
      .map((file) => ({
        name: file.name || '粘贴图片',
        path: window.agent.getPathForFile(file),
        size: file.size,
        type: file.type,
      }))
      .filter((file) => file.path);
    if (pastedFiles.length) appendAttachments(pastedFiles);

    const hasRawImage = Array.from(clipboardData.items || [])
      .some((item) => item.kind === 'file' && item.type.startsWith('image/'));
    if (hasRawImage && !pastedFiles.length) {
      if (!clipboardData.getData('text/plain')) event.preventDefault();
      try {
        const image = await window.agent.saveClipboardImage();
        if (image) appendAttachments([image]);
      } catch {
        message.error('粘贴图片失败');
      }
    }
  }

  function isFileDrag(event) {
    return Array.from(event.dataTransfer?.types || []).includes('Files');
  }

  function handleFileDragEnter(event) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    setFileDragging(true);
  }

  function handleFileDragOver(event) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }

  function handleFileDragLeave(event) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    const nextTarget = event.relatedTarget;
    if (!nextTarget || !(nextTarget instanceof Node) || !event.currentTarget.contains(nextTarget)) {
      setFileDragging(false);
    }
  }

  function handleFileDrop(event) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    setFileDragging(false);

    const dropped = Array.from(event.dataTransfer.files || [])
      .map((file) => ({ name: file.name, path: window.agent.getPathForFile(file), size: file.size }))
      .filter((file) => file.path);
    if (dropped.length) appendAttachments(dropped);
  }

  async function copyUserMessage(text) {
    try {
      await window.agent.copyText(text);
      message.success('已复制');
    } catch {
      message.error('复制失败');
    }
  }

  function resendUserMessage(userMessage) {
    if (userMessage.slashCommand === SLASH_COMMAND.COMPUTER) {
      doSend(DELIVERY_MODE.QUEUE, {
        message: userMessage.text || '',
        skipSlash: true,
        computerUse: true,
        slashCommand: SLASH_COMMAND.COMPUTER,
      });
      return;
    }
    useStore.getState().submitMessage(
      currentConvId,
      userMessage.text || '',
      userMessage.attachments || [],
      false,
    );
  }

  async function branchFromMessage(messageId) {
    if (!currentConvId || !messageId) return;
    try {
      const branched = await branchConv(currentConvId, messageId);
      if (branched) message.success('已从此消息分支到新聊天');
    } catch (error) {
      message.error(error?.message || '分支失败');
    }
  }

  const isEmpty = !messages.length && !queue.length && !running && !conv?.selfDev && !liveIds.length;
  const composerPlaceholder = conv?.selfDev
    ? '说需求改 msg-agent 自身…'
    : conv?.globalEntry
      ? '告诉助理要查询、补充或分发什么…'
    : (running ? (currentTaskStage === 'reviewing'
      ? '任务验收中：回车将在验收结束后发送…'
      : '任务执行中：回车加入当前批次；⌥回车补充当前任务…')
      : (conv && messages.length ? '继续追问（自动接着这个项目对话）…' : '输入消息，回车发送…'));

  return (
    <Flex
      className="chat-surface"
      vertical
      onDragEnter={handleFileDragEnter}
      onDragOver={handleFileDragOver}
      onDragLeave={handleFileDragLeave}
      onMouseLeave={() => { if (fileDragging) setFileDragging(false); }}
      onDrop={handleFileDrop}
      style={{ height: '100%', position: 'relative' }}
    >
      {fileDragging ? (
        <div style={{
          position: 'absolute', inset: 8, zIndex: 20, pointerEvents: 'none',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          border: '2px dashed var(--ant-color-primary)', borderRadius: 10,
          background: 'var(--ant-color-primary-bg)', color: 'var(--ant-color-primary)',
          fontSize: 16, fontWeight: 600,
        }}>
          松开鼠标添加文件
        </div>
      ) : null}
      {!conv?.globalEntry && !conv?.discussionOnly && (conv?.requirementId || !isEmpty
        ? <WorkspacePanel convId={currentConvId} />
        : selectedProjectIds.length
          ? <WorkspacePanel projectId={selectedProjectId} projectIds={selectedProjectIds} workspaceMode={selectedWorkspace} />
          : null)}
      {conv?.discussionOnly && !conv.selfDev && !conv.globalEntry && (
        <Flex align="center" gap={8} style={{ padding: '4px 16px' }}>
          <Tag>需求讨论 · {currentPermission.label}</Tag>
        </Flex>
      )}
      {conversationSearchOpen ? (
        <ConversationSearch
          key={`${currentConvId || 'empty'}:${conversationSearchSeq}:${conversationSearchQuery}`}
          containerRef={scrollRef}
          initialQuery={conversationSearchQuery}
          onClose={() => setConversationSearchOpen(false)}
        />
      ) : null}
      <div className="chat-scroll-shell">
      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll} style={{ flex: 1, overflow: 'auto', padding: '18px 16px' }}>
        {conv?.selfDev ? (
          <Banner
            html="🛠 开发 <b>msg-agent</b> 自身：直接说需求即可改这个 app 的功能（默认可写）。改完到「设置 → 版本与更新」检查更新并一键更新生效。"
          />
        ) : null}

        {isEmpty ? (
          <div className="empty-workspace">
            <div className="empty-orbit" aria-hidden="true">
              <span className="empty-orbit-dot" />
              <span className="empty-core"><ThunderboltFilled /></span>
            </div>
            <div className="empty-eyebrow"><SafetyCertificateOutlined /> 多项目任务智能路由</div>
            <h1>{conv?.globalEntry ? '我是你的全局助理' : conv?.importedSession ? '继续这个外部会话' : '今天想推进什么？'}</h1>
            <p>{conv?.importedSession
              ? `已关联 ${conv.importedSession.engine === 'codex' ? 'Codex' : 'Claude Code'} Session，发送下一条消息即可从原上下文继续。`
              : conv?.globalEntry
                ? '可以直接问问题、查询或补充任务看板，也可以让我把工作分发到对应项目会话。'
                : '选择项目并描述目标，我会在该项目中规划步骤并启动 Agent 执行。'}</p>
            <div className="prompt-grid">
              {[
                ['排查线上问题', '分析报错与日志，定位根因'],
                ['实现一个需求', '从需求拆解到代码验证'],
                ['评审现有代码', '检查风险、性能与可维护性'],
              ].map(([title, description]) => (
                <button key={title} type="button" className="prompt-card" onClick={() => setInputValue(`${title}：`)}>
                  <span><strong>{title}</strong><small>{description}</small></span>
                  <ArrowRightOutlined />
                </button>
              ))}
            </div>
            <span className="empty-hint">{conv?.globalEntry ? '查询看板 · 分发任务 · 跟踪状态' : '支持文件拖入 · 按项目执行 · 全程可打断'}</span>
          </div>
        ) : null}

        {messages.map((m) => {
          if (m.role === 'user') return (
            <UserMsg
              key={m.id}
              text={m.text}
              slashCommand={m.slashCommand}
              commandOnly={m.commandOnly}
              source={m.source}
              attachments={m.attachments}
              editorContext={m.editorContext}
            onCopy={(selectedText) => copyUserMessage(selectedText || userMessageCopyText(m))}
            onResend={() => resendUserMessage(m)}
            onBranch={() => branchFromMessage(m.id)}
            onOpenAttachment={openAttachment}
            onDeleteAttachment={(attachment) => deleteSentAttachment(m.id, attachment)}
            />
          );
          if (m.id && liveMsgIds.has(m.id)) return null;   // 正在 live 的，用下方进度卡渲染
          if (conv?.globalEntry || m.assistantKind) return <GlobalAssistantMessage key={m.id} msg={m} />;
          return (
            <BranchableTaskCard
              key={m.id}
              msg={m}
              onCopy={copyUserMessage}
              onBranch={() => branchFromMessage(m.id)}
            />
          );
        })}

        {liveIds.map((tid) => conv?.globalEntry
          ? <GlobalAssistantMessage key={tid} taskId={tid} live={liveProgress[tid]} />
          : <TaskCard key={tid} taskId={tid} live={liveProgress[tid]} />)}

        {queue.map((item, i) => (
          <UserMsg
            key={item.id || `q-${i}`}
            text={item.message}
            slashCommand={item.slashCommand}
            attachments={item.attachments}
            editorContext={item.editorContext}
            queued
            queueLabel={queueDeliveryLabel(item, conv?.globalEntry)}
            cancelable={!hasPendingQueueItemDeliveryStarted(item)}
            onCancel={() => dequeue(currentConvId, item.id)}
            onStop={conv?.globalEntry && item.sending && !item.stopping ? async () => {
              try {
                if (!await stopGlobalRouting(currentConvId, item.id)) message.info('当前阶段无法停止，请等待处理完成');
              } catch (error) {
                message.error(error?.message || '停止失败');
              }
            } : null}
            onOpenAttachment={openAttachment}
          />
        ))}
      </div>
      {scrollButtons.scrollable && !scrollButtons.atBottom ? (
        <Tooltip title="回到底部">
          <button
            type="button"
            className="chat-scroll-fab chat-scroll-fab--bottom"
            aria-label="回到底部"
            onClick={() => scrollToEdge('bottom')}
          >
            <ArrowDownOutlined />
          </button>
        </Tooltip>
      ) : null}
      {scrollButtons.scrollable && !scrollButtons.atTop ? (
        <Tooltip title="回到顶部">
          <button
            type="button"
            className="chat-scroll-fab chat-scroll-fab--top"
            aria-label="回到顶部"
            onClick={() => scrollToEdge('top')}
          >
            <ArrowUpOutlined />
          </button>
        </Tooltip>
      ) : null}
      </div>

      {pendingAttachments.length ? (
        <div style={{ padding: '6px 16px 0' }}>
          {pendingAttachments.map((attachment, index) => (
            <Tag
              className="message-attachment"
              key={attachment.path || index}
              closable
              onClose={(event) => { event.preventDefault(); removePendingAttachment(attachment); }}
            >
              <button type="button" onClick={(event) => openAttachment(attachment, event)} title={`打开 ${attachment.name}`}>📎 {attachment.name}</button>
            </Tag>
          ))}
        </div>
      ) : null}

      <div className="composer-wrap" style={{ padding: '12px 16px', borderTop: '1px solid var(--ant-color-border)' }}>
        {editorContext?.selectedText ? (
          <div className="composer-editor-context" title={`${editorContext.path} 第${editorContext.startLine}-${editorContext.endLine}行`}>
            <CodeOutlined />
            <span>
              已选择 <strong>{editorContext.path}</strong> 第{editorContext.startLine === editorContext.endLine
                ? editorContext.startLine
                : `${editorContext.startLine}-${editorContext.endLine}`}行
            </span>
          </div>
        ) : null}
        {!currentConvId ? (
          <div className="composer-context-bar" style={{
            display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, padding: '5px 8px',
            border: '1px solid var(--ant-color-border-secondary)', borderRadius: 10,
            background: 'var(--ant-color-fill-quaternary)',
          }}>
            <FolderOpenOutlined style={{ color: 'var(--ant-color-text-tertiary)', marginLeft: 2 }} />
            <Select
              allowClear
              mode="multiple"
              showSearch
              variant="borderless"
              optionFilterProp="label"
              placeholder="请选择项目（可多选）"
              value={selectedProjectIds}
              maxTagCount="responsive"
              onChange={(projectIds) => {
                setSelectedProjectIds(projectIds);
                setSelectedWorkspace(WORKSPACE_MODE.AUTO);
              }}
              options={selectableProjects.map((project) => ({
                value: project.id,
                label: project.name || project.id,
                title: project.path,
              }))}
              popupRender={(menu) => (
                <div>
                  {menu}
                  <Button
                    type="text"
                    block
                    icon={<FolderOpenOutlined />}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={selectProjectFolder}
                    style={{ justifyContent: 'flex-start' }}
                  >
                    选择文件夹作为项目
                  </Button>
                  <Button
                    type="text"
                    block
                    icon={<PlusOutlined />}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setNewProjectOpen(true)}
                    style={{ justifyContent: 'flex-start', borderTop: '1px solid var(--ant-color-border-secondary)', borderRadius: 0 }}
                  >
                    新建项目
                  </Button>
                </div>
              )}
              style={{ flex: 1, minWidth: 160 }}
            />
            {selectedProjectId ? (
              <Segmented
                size="small"
                value={selectedWorkspace}
                onChange={setSelectedWorkspace}
                options={[
                  { label: '自动', value: WORKSPACE_MODE.AUTO },
                  { label: '主目录', value: WORKSPACE_MODE.MAIN },
                  {
                    label: '项目副本',
                    value: WORKSPACE_MODE.BACKUP,
                    disabled: !projects.find((project) => project.id === selectedProjectId)?.backupPath,
                  },
                ]}
              />
            ) : (
              <span style={{ color: 'var(--ant-color-text-quaternary)', fontSize: 12, paddingRight: 4 }}>发送前必须选择项目</span>
            )}
            </div>
      ) : null}
      <div className="composer-card">
        {visibleSlashCommands.length ? (
          <div ref={slashMenuRef} className="slash-command-menu" role="listbox" aria-label="斜杠命令">
            {visibleSlashCommands.map((command, index) => {
              const CommandIcon = command.icon;
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={index === slashCommandIndex}
                  className={`slash-command-item${index === slashCommandIndex ? ' is-active' : ''}`}
                  key={command.name}
                  onMouseEnter={() => setSlashCommandIndex(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectSlashCommand(command)}
                >
                  <CommandIcon />
                  <strong>{command.name}</strong>
                  <span>{command.description}</span>
                </button>
              );
            })}
          </div>
        ) : null}
        <Input.TextArea
              id={`composer-input-${currentConvId}`}
              ref={composerRef}
              className="composer-input"
            value={inputValue}
          onChange={(e) => {
            setInputValue(e.target.value);
            composerHistoryIndexRef.current = -1;
            composerHistoryDraftRef.current = e.target.value;
            setDismissedSlashValue(null);
            setSlashCommandIndex(0);
          }}
            onPaste={handlePaste}
              autoSize={{ minRows: 2, maxRows: 6 }}
            placeholder={composerPlaceholder}
            style={{ minWidth: 0 }}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
          onKeyDown={handleComposerKeyDown}
        />
          <div className="composer-toolbar">
            <div className="composer-toolbar__left">
              {conv?.selfDev || conv?.globalEntry ? (
                <Tooltip title={running ? '任务执行中，暂不能新开会话' : '新开会话：清空当前对话并丢弃上下文'}>
                  <span className="composer-action-tooltip-anchor">
                    <Popconfirm
                      title="新开会话"
                      description="将清空当前对话并丢弃上下文，重新开始。此操作不可撤销。"
                      okText="新开"
                      cancelText="取消"
                      okButtonProps={{ danger: true }}
                      disabled={!!running}
                      onConfirm={async () => {
                        if (conv?.globalEntry) await clearGlobalEntry();
                        else await clearSelfDev();
                        message.success('已新开会话，上下文已丢弃');
                      }}
                    >
                      <Button
                        className="composer-state-button composer-new-conversation is-available"
                        icon={<PlusOutlined />}
                        disabled={!!running}
                        aria-label={running ? '任务执行中，暂不能新开会话' : '新开会话，清空当前对话并丢弃上下文'}
                        aria-disabled={!!running}
                      />
                    </Popconfirm>
                  </span>
                </Tooltip>
              ) : (
                <ContextRing />
              )}
              <Tooltip title="添加附件：支持图片、文档及其他任意格式文件">
                <Button icon={<PaperClipOutlined />} onClick={pickFiles} aria-label="添加附件" />
              </Tooltip>
              <Tooltip title={fixedFullAccess ? `${conv?.selfDev ? 'selfDev' : '全局助理'}会话固定为完全访问` : (running ? '任务运行中不可切换权限' : `${currentConvId ? '当前会话' : '新会话'}权限：${currentPermission.label}`)}>
                  <span className="composer-action-tooltip-anchor">
                    <Dropdown
                      trigger={['click']}
                      placement="topLeft"
                      disabled={fixedFullAccess || running}
                      menu={{
                        items: PERMISSION_OPTIONS.map((option) => ({
                          key: option.value,
                          icon: React.createElement(option.icon),
                          label: option.menuLabel,
                        })),
                        selectedKeys: [currentPermissionMode],
                        onClick: ({ key }) => selectPermissionMode(key),
                      }}
                    >
                      <Button
                        icon={React.createElement(currentPermission.icon)}
                        disabled={fixedFullAccess || running}
                        aria-label={`切换${currentConvId ? '当前会话' : '新会话'}权限，当前为${currentPermission.label}`}
                      />
                    </Dropdown>
                  </span>
            </Tooltip>
              {!conv?.selfDev && !conv?.discussionOnly ? (
                <Tooltip title={orchestrate ? '拆分执行已开启：点击关闭；发送时会先拆成子任务，再逐个用全新会话执行' : '拆分执行已关闭：点击开启；适合需要拆成多个子任务的大任务'}>
                  <Button
                    className={`composer-state-button composer-orchestrate-button ${orchestrate ? 'is-active' : 'is-available'}`}
                    icon={<ApartmentOutlined />}
                    onClick={() => setOrchestrate((value) => !value)}
                    aria-label={orchestrate ? '关闭拆分执行，当前已开启' : '开启拆分执行，当前已关闭'}
                    aria-pressed={orchestrate}
                  />
                </Tooltip>
              ) : null}
            </div>
            <div className="composer-toolbar__right">
              <Dropdown
                trigger={['contextMenu']}
                placement="topRight"
                classNames={{ root: 'composer-engine-model-popup' }}
                menu={{
                  items: quickProfileMenuItems.length ? quickProfileMenuItems : [{ key: 'empty', label: '暂无常用组合，请在设置 → 执行中添加', disabled: true }],
                  onClick: ({ key }) => selectQuickProfile(key),
                }}
              >
                <span className="composer-engine-model-trigger">
                  <Dropdown
                    trigger={['click']}
                    placement="topRight"
                    open={engineModelOpen}
                    onOpenChange={(open) => {
                      setEngineModelOpen(open);
                      if (open) refreshCodexCurrentModel();
                    }}
                    classNames={{ root: 'composer-engine-model-popup' }}
                    menu={{
                      items: engineModelMenuItems,
                      onClick: ({ key }) => key.startsWith('effort:')
                        ? selectReasoningEffort(key)
                        : key.startsWith('multi-agent:')
                          ? selectMultiAgentMode(key)
                          : selectEngineModel(key),
                    }}
                  >
                    <Button
                      className="composer-engine-model"
                      type="text"
                      title={`引擎：${currentEngineLabel}；模型：${currentModelLabel}${availableEfforts.length ? `；推理强度：${currentEffortLabel}` : ''}${effectiveMultiAgentMode === MULTI_AGENT_MODE.ULTRA ? '；协同模式：Ultra' : ''}（点击切换；右键常用组合）`}
                      aria-label={`切换引擎、模型、推理强度和协同模式，当前为${currentEngineLabel}，${currentModelLabel}${availableEfforts.length ? `，${currentEffortLabel}` : ''}${effectiveMultiAgentMode === MULTI_AGENT_MODE.ULTRA ? '，Ultra 多智能体协同' : ''}`}
                    >
                      <span className="composer-engine-model__text">{currentEngineLabel} · {currentModelLabel}{availableEfforts.length ? `  ${currentEffortLabel}` : ''}{effectiveMultiAgentMode === MULTI_AGENT_MODE.ULTRA ? '  Ultra' : ''}</span>
                      <DownOutlined className={`composer-engine-model__arrow${engineModelOpen ? ' is-open' : ''}`} />
                    </Button>
                  </Dropdown>
                </span>
              </Dropdown>
              <div className="composer-send-actions">
                {running ? (
                  <Tooltip title="补充当前任务（⌥ Enter）">
                    <Button
                      className="composer-delivery-action"
                      icon={<EditOutlined />}
                      onClick={() => doSend(DELIVERY_MODE.SUPPLEMENT)}
                      aria-label="补充当前任务"
                    />
                  </Tooltip>
                ) : null}
                <Dropdown
                  trigger={running || (currentConvId && quickMessages.length) ? ['contextMenu'] : []}
                  menu={{
                    items: [
                      ...(running ? [{ key: 'delivery:queue', icon: <ArrowRightOutlined />, label: '排队为新任务' }] : []),
                      ...(running && quickMessages.length ? [{ type: 'divider' }] : []),
                      ...quickMessages.map((quickMessage, index) => ({
                        key: `quick:${index}`,
                      label: quickMessageLabel(quickMessage),
                      })),
                    ],
                    onClick: ({ key }) => {
                      if (key === 'delivery:queue') {
                        doSend(DELIVERY_MODE.QUEUE);
                        return;
                      }
                      const quickMessage = quickMessages[Number(key.replace('quick:', ''))];
                      if (quickMessage) useStore.getState().submitMessage(currentConvId, quickMessage, [], false);
                    },
                  }}
                >
                  <Button
                    className="composer-send"
                    type="primary"
                    icon={<SendOutlined />}
                    onClick={() => doSend()}
                    title={running ? '立即加入当前批次；右键可排队为新任务' : (currentConvId && quickMessages.length ? '右键选择快捷发送' : '发送')}
                    aria-label={running ? '加入当前批次任务' : '发送消息'}
                  />
                </Dropdown>
              </div>
            </div>
          </div>
        </div>
      </div>
      {attachmentPreview ? (
        <Image.PreviewGroup
          items={[{ src: attachmentPreview.dataUrl, alt: attachmentPreview.name }]}
          preview={{
            open: true,
            scaleStep: 0.25,
            minScale: 0.25,
            maxScale: 8,
            onOpenChange: (open) => { if (!open) setAttachmentPreview(null); },
          }}
        />
      ) : null}
      <NewProjectModal
        open={newProjectOpen}
        existingIds={projects.map((project) => project.id)}
        onClose={() => setNewProjectOpen(false)}
        onCreated={(list, projectId) => {
          setProjects(list);
          setSelectedProjectIds((current) => current.includes(projectId) ? current : [...current, projectId]);
          setSelectedWorkspace(WORKSPACE_MODE.AUTO);
          onProjectsChange?.();
        }}
      />
      {boardConversation && <Modal
        open
        title="创建需求会话"
        okText={boardConversation.mode === BOARD_CONVERSATION_MODE.DEVELOPMENT ? '开始开发' : '创建讨论会话'}
        cancelText="取消"
        confirmLoading={boardConversationBusy}
        okButtonProps={{ disabled: !boardConversation.projectIds?.length || !boardConversation.title.trim() || (boardConversation.mode === BOARD_CONVERSATION_MODE.DEVELOPMENT && (!boardDevelopmentValid || boardConversation.repositoryLoading)) }}
        onCancel={() => { if (!boardConversationBusy) setBoardConversation(null); }}
        onOk={() => createBoardConversation(boardConversation.task, boardConversation.projectId, boardConversation.title, boardConversation.permissionMode, boardConversation.mode, boardRepositoryConfigs, boardConversation.projectIds)}
        width={640}
      >
        <Flex vertical gap={12}>
          <Input
            aria-label="需求会话名称"
            maxLength={120}
            value={boardConversation.title}
            onChange={(event) => changeBoardTitle(event.target.value)}
            placeholder="需求名称"
          />
          <Select
            aria-label="需求会话关联项目"
            mode="multiple"
            showSearch
            optionFilterProp="label"
            value={boardConversation.projectIds}
            onChange={(projectIds) => setBoardConversation((current) => ({ ...current, projectIds, projectId: projectIds[0] }))}
            options={boardConversation.projects.map((project) => ({ value: project.id, label: project.name || project.id }))}
            placeholder="选择一个或多个关联项目"
          />
          <Select
            aria-label="需求会话权限"
            value={boardConversation.permissionMode}
            onChange={(permissionMode) => setBoardConversation((current) => ({ ...current, permissionMode }))}
            options={PERMISSION_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
          />
          <Segmented
            aria-label="需求会话方式"
            block
            value={boardConversation.mode}
            onChange={(mode) => setBoardConversation((current) => ({ ...current, mode }))}
            options={[
              { value: BOARD_CONVERSATION_MODE.DISCUSSION, label: '讨论需求（不创建分支）' },
              { value: BOARD_CONVERSATION_MODE.DEVELOPMENT, label: '开始开发（配置仓库和分支）' },
            ]}
          />
          {boardConversation.mode === BOARD_CONVERSATION_MODE.DEVELOPMENT && <>
            <RequirementSetupProgress progress={boardSetupProgress?.requirementId === boardConversation.requirementId ? boardSetupProgress : null} />
            {boardConversation.repositoryError && <Alert type="error" title={boardConversation.repositoryError} />}
            {!boardConversation.repositoryLoading && !boardConversation.repositoryError && boardConversation.repositories.length === 0
              ? <Alert type="warning" title="关联项目没有可用的 Git 仓库，无法开始开发" />
              : boardRepositoryPickerVisible ? <Select
                aria-label="目标仓库"
                mode="multiple"
                loading={boardConversation.repositoryLoading}
                value={boardConversation.repositoryPaths}
                onChange={changeBoardRepositories}
                placeholder="选择一个或多个涉及仓库"
                options={boardConversation.repositories.map((item) => ({ value: item.path, label: boardRepositoryLabel(item) }))}
              /> : null}
            {boardRepositoryConfigs.map((item) => {
              const repository = boardConversation.repositories.find((repo) => repo.path === item.repoPath);
              const label = repository ? boardRepositoryLabel(repository) : item.repoPath;
              return <Flex key={item.repoPath} vertical gap={6} style={{ border: '1px solid rgba(128,128,128,.25)', borderRadius: 6, padding: 10 }}>
                <div>{label}</div>
                <Segmented
                  size="small"
                  value={item.mode}
                  onChange={(mode) => updateBoardRepository(item.repoPath, { mode })}
                  options={[{ value: REQUIREMENT_BRANCH_MODE.NEW, label: '新分支（基于 origin/master）' }, { value: REQUIREMENT_BRANCH_MODE.EXISTING, label: '已有本地分支' }]}
                />
                <Input aria-label={`${label}分支名称`} value={item.branch} onChange={(event) => updateBoardRepository(item.repoPath, { branch: event.target.value })} placeholder="输入该仓库的分支名称" />
              </Flex>;
            })}
          </>}
          <div style={{ color: 'var(--ant-color-text-secondary)' }}>创建后会自动带入看板中的需求文档、接口文档、高保真链接和备注等资料。</div>
        </Flex>
      </Modal>}
      <ExternalSessionImportModal
        open={externalSessionOpen}
        onCancel={closeExternalSessionImport}
        onImported={async (imports, failures = []) => {
          closeExternalSessionImport();
          const first = imports[0];
          await useStore.getState().openConv(first.conversation.id);
          await useStore.getState().refreshConvs();
          if (failures.length) message.warning(`已导入 ${imports.length} 个会话，${failures.length} 个失败`);
          else if (imports.length > 1) message.success(`已导入 ${imports.length} 个外部会话`);
          else message.success(first.reused ? '已打开导入过的会话' : '外部会话已导入，可以继续发送消息');
        }}
      />
    </Flex>
  );
}

function Banner({ html, extra }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, background: 'var(--ant-color-info-bg)', border: '1px solid var(--ant-color-info-border)', borderRadius: 8, padding: '8px 12px', marginBottom: 12, fontSize: 13 }}>
      <div style={{ flex: 1, minWidth: 0 }} dangerouslySetInnerHTML={{ __html: html }} />
      {extra ? <div style={{ flexShrink: 0 }}>{extra}</div> : null}
    </div>
  );
}
