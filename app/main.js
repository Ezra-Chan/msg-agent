'use strict';
const { app, BrowserWindow, Menu, Notification, ipcMain, shell, dialog, clipboard, nativeImage, safeStorage, globalShortcut, protocol, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { createHash } = require('crypto');
const { createCapabilities, engineAvailabilityError, JOYCODE_INTEL_MAC_DISABLED_REASON } = require('./capabilities');
const { attachSelectionCopyMenu } = require('./selection-copy-menu');
const { registerAppPreviewScheme } = require('./browser/app-preview-protocol');
const { registerMarkdownIpc } = require('./markdown-ipc');
const { findMarkdownFilesInArgv, isMarkdownFile } = require('../lib/markdown-doc');

const APP_OPEN_CONVERSATIONS_CHANNEL = 'app:open-conversations';

registerAppPreviewScheme(protocol);

// 开发模式(Vite HMR 需 unsafe-eval,必然触发 Electron 的 CSP 安全警告)关掉这个开发者警告。
// 打包版不用 unsafe-eval,本就无此警告,不受影响。
if (process.env.MSG_AGENT_DEV) process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

// 1) 修复 PATH（必须在任何 spawn 之前）——Finder 启动拿不到 shell PATH
const { fixPath } = require('./fix-path');
const pathInfo = fixPath();

// 2) 项目注册表始终存到 userData；打包环境的其他可写数据也存到 userData
//    必须在 require lib 模块之前设置(paths.js 和 projects-store.js 会读 env)
const CODE_ROOT = path.join(__dirname, '..');
const capabilities = createCapabilities({
  isPackaged: app.isPackaged,
  runningUnderARM64Translation: app.runningUnderARM64Translation,
});
const runtimeSetupOptions = Object.freeze({
  arch: capabilities.arch,
  disabledRuntimes: Object.freeze(capabilities.engines.joycode
    ? {}
    : { joycode: JOYCODE_INTEL_MAC_DISABLED_REASON }),
});
process.env.MSG_AGENT_JOYCODE_ARCH = capabilities.arch;
if (!capabilities.engines.joycode) {
  process.env.MSG_AGENT_DISABLE_JOYCODE = '1';
  process.env.MSG_AGENT_JOYCODE_DISABLED_REASON = JOYCODE_INTEL_MAC_DISABLED_REASON;
} else {
  delete process.env.MSG_AGENT_DISABLE_JOYCODE;
  delete process.env.MSG_AGENT_JOYCODE_DISABLED_REASON;
}
function requireEngineAvailable(engine) {
  const error = engineAvailabilityError(capabilities, engine);
  if (error) throw new Error(error);
  return engine;
}
{
  const dataDir = app.getPath('userData');
  process.env.MSG_AGENT_PROJECTS_FILE = path.join(dataDir, 'projects.json');
  if (app.isPackaged) process.env.MSG_AGENT_DATA = dataDir;
  // projects.json 同步：首次直接拷贝；已存在则增量合并——
  // 把包内新增的项目补进用户副本(按 id 去重)，并刷新顶层元数据(runAccessTypes/platforms/scaffolding 等)，
  // 但保留用户对已有项目的编辑及 backupWorkspaces 副本路径。
  try {
    const dst = process.env.MSG_AGENT_PROJECTS_FILE;
    const templatePath = path.join(CODE_ROOT, 'resources', 'projects.template.json');
    const legacyPath = path.join(CODE_ROOT, 'projects.json');
    const srcRaw = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
    if (!fs.existsSync(dst)) {
      const initialPath = !app.isPackaged && fs.existsSync(legacyPath) ? legacyPath : templatePath;
      fs.copyFileSync(initialPath, dst);
    } else {
      const cur = JSON.parse(fs.readFileSync(dst, 'utf8'));
      const { mergeProjectRegistry } = require('../lib/project-registry-sync');
      const { registry: merged, added } = mergeProjectRegistry(srcRaw, cur);
      // 顶层元数据以包内为准(用户一般不编辑这些)，项目列表用合并后的
      if (added > 0 || !Array.isArray(cur)) {
        fs.writeFileSync(dst, JSON.stringify(merged, null, 2), 'utf8');
      }
    }
  } catch (e) {}
  // 建好可写子目录
  for (const d of ['logs', 'inbox', path.join('inbox', 'processed')]) {
    try { fs.mkdirSync(path.join(dataDir, d), { recursive: true }); } catch (e) {}
  }
}

// 3) 复用现有核心逻辑（此时 paths.js 已能读到 MSG_AGENT_DATA）
const { processMessage, runOrchestration, runLightReview } = require('../lib/pipeline');
const { callEngine } = require('../lib/dispatcher');
const { withGlobalAssistantBridge, canUseGlobalAssistant } = require('./global-assistant-bridge');
const { generateCommitMessage } = require('../lib/commit-message');
const { createJoyAnywhereBridge } = require('../lib/joyanywhere/bridge');
const { installJoyAnywherePackages } = require('../lib/joyanywhere/installer');
const { inspectDeliveryRecovery } = require('../lib/joyanywhere/recovery');
const { audit } = require('../lib/logger');
const { CODEX_MCP_BRIDGE_VERSION, resolveCodex } = require('../lib/codex');
const { ensureCodexModelCatalog } = require('../lib/codex-model-catalog');
const { ENGINE, isCodexProtocolEngine } = require('../lib/engines');
const { codebuddyEffort, resolveCodebuddy } = require('../lib/codebuddy');
const { PERMISSION_MODE, DEFAULT_PERMISSION_MODE, LEGACY_PERMISSION_MODE, normalizePermissionMode, codexPermissionOptions } = require('../lib/permissions');
const { normalizeReasoningEffort } = require('../lib/reasoning-effort');
const { normalizeMultiAgentMode, codexReasoningEffort, codexMultiAgentArgs } = require('../lib/multi-agent-mode');
const { readCliDefaults } = require('../lib/cli-defaults');
const {
  collectAttachedSessionKeys,
  findExternalSession,
  listExternalSessions,
  parseResumeInput,
} = require('../lib/external-sessions');
const {
  PROJECT_BINDING_MODE,
  WORKSPACE_MODE,
  normalizeWorkspaceMode,
  pinnedWorkspaceMode,
  projectBindingMode,
  resolvePinnedWorkdir,
} = require('../lib/conversation-project-binding');
const {
  buildGlobalDispatchExecutionMessage,
  buildPinnedProjectDispatch,
  createConversationForGlobalTask,
  isGlobalConversation,
  isRoutableProjectDecision,
  pinConversationToProject,
} = require('../lib/global-conversation');
const {
  ASSISTANT_KIND,
  GENERAL_PROJECT_ID,
  buildBoardAnalysisPrompt,
  buildBoardDispatchPrompt,
  buildBoardTaskPrompt,
  fieldLabel,
  formatDispatchedStatus,
  isBoardUpdateConfirmation,
  isDispatchConfirmation,
  matchBoardTaskConversations,
  matchBoardTasks,
  parseBoardUpdate,
  pendingBatchDispatch,
  pendingBoardChoice,
  pendingBoardUpdate,
  pendingProjectDispatch,
  recentBoardQuery,
  resolveBoardChoice,
  resolveBoardUpdate,
  resolveDispatchBoardTask,
  resolveStatusBoardTasks,
  todayStartTasks,
} = require('../lib/global-assistant');
const { createScheduler } = require('../lib/scheduler');
const { loadConfig, saveConfig, DEFAULTS, CONFIG_PATH } = require('./config');
const { electronAccelerator, isModifierShortcut } = require('../lib/modifier-shortcuts');
const { createModifierShortcutMonitor } = require('./modifier-shortcut-monitor');
const { resolveConfiguredModel, resolveModelRuntime } = require('../lib/model-config');
const { syncCodexProviderConfig } = require('../lib/codex-provider-config');
const { setProviderApiKey, getProviderApiKey, getProviderSecretStatus } = require('./provider-secrets');
const {
  JD_GATEWAY_SOURCE,
  buildManagedCatalog,
  fetchAuthorizedModels,
  mergeManagedCatalog,
} = require('./jd-model-gateway');
const {
  buildJoyCodeGatewayCatalog,
  loginJoyCodeGateway,
  mergeJoyCodeGatewayCatalog,
} = require('../lib/joycode-gateway-config');
const {
  extractLogin,
  readJoyCodeState,
  JOYCODE_AUTH_ERROR,
  setJoyCodeAuthPath,
  joyCodeAuthPathInfo,
} = require('../lib/joycode-gateway');
const joycodeTerminal = require('../scripts/joycode-gateway-term');
const { JOYCODE_TERMINAL_ACTION } = require('../lib/joycode-terminal-constants');
const { dataPath, ensureDir } = require('../lib/paths');
const { PendingMessageQueue, reconcileQueue } = require('./pending-message-queue');
const { ComposerDrafts } = require('./composer-drafts');
const store = require('../lib/store');
const { checkedOutBranch, createRequirementStore, verifyWorkspace, workspacesOf } = require('../lib/requirement-workspaces');
const requirements = createRequirementStore(path.join(app.getPath('userData'), 'requirement-workspaces'), {
  worktreeRoot: () => loadConfig().requirementWorkspaceDir,
  backgroundSetup: true,
});
const pendingMessageQueue = new PendingMessageQueue(dataPath('pending-message-queue.json'));
const composerDrafts = new ComposerDrafts(dataPath('composer-drafts.json'));
setJoyCodeAuthPath(loadConfig().joycodeAuthPath);
const { buildConversationContext } = require('../lib/conversation-context');
const {
  buildCompactionPrompt,
  estimateCompactedTokens,
  normalizeCompactionSummary,
  selectCompactionSource,
} = require('../lib/context-compaction');
const { TASK_TYPE, resolveFollowUpTaskType, isProjectTurnWrite } = require('../lib/task-types');
const {
  normalizeQuestions,
  continueTask,
  recordDecision,
  applyTaskResult,
  findPendingQuestion,
  buildTaskAnchor,
} = require('../lib/task-context');
const { DELIVERY_MODE, buildImmediateMessage, normalizeDeliveryMode } = require('../lib/message-delivery');
const { resolveContextMode, sessionResumeReason, canResumeSession } = require('../lib/session-context');
const projectsStore = require('../lib/projects-store');
const { discardClipboardTemp, registerFileIpc } = require('./file-ipc');
const { recordRouteCorrection, registerProjectIpc } = require('./project-ipc');
const { registerWorkspaceIpc } = require('./workspace-ipc');
const updater = require('../lib/updater');
const runtimeSetup = require('../lib/runtime-setup');
const headroom = require('../lib/headroom');
const { ensureGlobalGitIgnore } = require('../lib/git-global-ignore');
const { createNotchController } = require('./notch-window');
const { createBrowserController } = require('./browser/browser-controller');
const { createBrowserBridgeServer } = require('./browser/browser-bridge-server');
const { ComputerUseService } = require('../lib/computer-use-service');
const {
  setComputerUseMcpAuthorized,
  setComputerUseMcpConnection,
} = require('../lib/computer-use-mcp-config');

const TASK_STAGE = Object.freeze(require('../lib/task-stages.json'));

// 一次性迁移：把旧 projects.json 里的 project.dev(单需求↔分支手填) 转成项目「需求」类记忆，
// 之后需求↔分支改由对话自动沉淀。幂等，跑多次无副作用。
try {
  const mem = require('../lib/memory');
  const pf = fs.existsSync(dataPath('projects.json')) ? dataPath('projects.json') : path.join(CODE_ROOT, 'projects.json');
  mem.migrateDevToMemory(pf);
  mem.removeLegacyDecisionPreferences();
  mem.pruneTransientMemories();
  mem.migrateRepositoryMemories(requirements.list());
} catch (e) {}

let mainWindow = null;
let registeredShowAppShortcut = '';

// ---- 用 msg-agent 打开 .md 文件（Finder「打开方式」/ 命令行）----
// macOS 走 open-file 事件（启动中也会触发），因此监听必须尽早注册；
// 文件先入队，等渲染进程挂载并完成 markdown:ready 握手后再推送，避免首屏还没挂载就丢事件。
const pendingMarkdownFiles = [];
let markdownRendererReady = false;

function queueMarkdownFile(filePath) {
  if (!isMarkdownFile(filePath)) return false;
  const normalized = String(filePath || '');
  if (!pendingMarkdownFiles.includes(normalized)) pendingMarkdownFiles.push(normalized);
  return true;
}

function flushMarkdownFiles() {
  if (!markdownRendererReady || !pendingMarkdownFiles.length) return;
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoadingMainFrame()) return;
  const files = pendingMarkdownFiles.splice(0, pendingMarkdownFiles.length);
  showMainWindow();
  for (const filePath of files) mainWindow.webContents.send('markdown:open-file', filePath);
}

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (queueMarkdownFile(filePath)) flushMarkdownFiles();
});

const modifierShortcutMonitor = createModifierShortcutMonitor({ app, onTrigger: toggleMainWindow });
let notchController = null;
const browserController = createBrowserController({ ipcMain });
const computerUseService = new ComputerUseService({
  helperPath: app.isPackaged
    ? path.join(process.resourcesPath, 'computer-use-helper')
    : path.join(__dirname, 'native', 'bin', 'computer-use-helper'),
  getConfig: loadConfig,
  saveConfig,
  authorizeApp: async (appInfo) => {
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const result = await dialog.showMessageBox(parent, {
      type: 'question',
      title: '允许电脑操作？',
      message: `msg-agent 想操作「${appInfo.name || appInfo.bundleId}」`,
      detail: '仅在你确认后才会读取该应用的界面并发起点击或输入。选择“始终允许”会记住这个应用，可在设置中移除。终端、系统设置、密码管理和 msg-agent 自身始终禁止操作。',
      buttons: ['拒绝', '仅本次', '始终允许'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return ['deny', 'once', 'always'][result.response] || 'deny';
  },
});
const computerUseBridge = createBrowserBridgeServer(computerUseService);
let scheduler = null;         // 全局唯一调度器（聊天与 inbox 共用，统一并发）
let inboxWatcher = null;      // fs.watch 句柄
let joyAnywhereBridge = null;
const INBOX = dataPath('inbox');
const PROCESSED = path.join(INBOX, 'processed');
const VALID_EXT = new Set(['.txt', '.md', '.message']);
const inboxDone = new Set();
const running = new Map();     // msgId -> AbortController（用于打断）
const globalRouting = new Map(); // pendingQueueId -> AbortController（全局助理路由阶段）
const GLOBAL_ROUTE_TIMEOUT_MS = 60 * 1000;
const GLOBAL_ROUTE_TIMEOUT_REASON = 'global-route-timeout';

function getScheduler() {
  const cfg = loadConfig();
  if (!scheduler) scheduler = createScheduler({ maxConcurrent: cfg.concurrent, isReservedDir: requirements.reserves });
  else scheduler.setConcurrency(cfg.concurrent);
  return scheduler;
}

// 向渲染进程推事件
function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
  if (notchController) notchController.handleTaskEvent(channel, payload);
  if (joyAnywhereBridge && !channel.startsWith('joyanywhere:')) {
    joyAnywhereBridge.handleTaskEvent(channel, payload).catch((error) => console.warn(`[joyanywhere] 事件上报失败：${error.message}`));
  }
}

function loadMainRenderer() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.__showingRecovery = false;
  if (process.env.MSG_AGENT_DEV) {
    mainWindow.loadURL('http://localhost:5173/index.html');
    mainWindow.webContents.openDevTools({ mode: 'right' });
  } else {
    mainWindow.loadFile(path.join(__dirname, 'renderer', 'dist', 'index.html'));
  }
}

function loadRecoveryPage(error = {}) {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.__showingRecovery) return;
  mainWindow.__showingRecovery = true;
  mainWindow.loadFile(path.join(__dirname, 'recovery.html'), {
    query: {
      code: String(error.code || ''),
      description: String(error.description || '系统页面加载失败'),
      url: String(error.url || ''),
    },
  }).catch((loadError) => {
    console.error('恢复页面加载失败:', loadError);
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 780,
    title: 'msg-agent',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 12, y: 14 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  attachSelectionCopyMenu(mainWindow.webContents, {
    Menu,
    getWindow: () => mainWindow,
    shouldSkipNonEditable: ({ x, y }) => mainWindow.webContents.executeJavaScript(
      `Boolean(document.elementFromPoint(${Number(x) || 0}, ${Number(y) || 0})?.closest('.message-context-menu, .branchable-task-card'))`,
    ),
  });
  browserController.setMainWindow(mainWindow);
  if (process.platform === 'win32') mainWindow.setMenu(null);

  // 页面真正跳转（刷新/重新加载）后要重新等渲染进程握手；SPA 内部的 in-place 导航不算。
  mainWindow.webContents.on('did-start-navigation', (event, url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) markdownRendererReady = false;
  });
  mainWindow.webContents.on('did-finish-load', () => flushMarkdownFiles());

  mainWindow.webContents.on('did-fail-load', (event, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || mainWindow.__showingRecovery) return;
    console.error(`系统页面加载失败: ${code} ${description} ${url}`);
    loadRecoveryPage({ code, description, url });
  });
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    console.error('渲染进程异常退出:', details);
    mainWindow.__showingRecovery = false;
    loadRecoveryPage({
      code: details.exitCode,
      description: `渲染进程异常退出：${details.reason}`,
    });
  });
  // 渲染进程加载：
  // - 开发(MSG_AGENT_DEV=1)：连 Vite dev server，热更新 + 打开 devtools
  // - 生产：加载 vite build 产物 app/renderer/dist/index.html(file://)
  if (process.env.MSG_AGENT_DEV) {
    mainWindow.loadURL('http://localhost:5173/index.html');
    mainWindow.webContents.openDevTools({ mode: 'right' });
  } else {
    mainWindow.loadFile(path.join(__dirname, 'renderer', 'dist', 'index.html'));
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function showConversationWorkspace() {
  showMainWindow();
  const openConversations = () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(APP_OPEN_CONVERSATIONS_CHANNEL);
  };
  if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', openConversations);
  else openConversations();
}

function toggleMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) {
    mainWindow.hide();
    return;
  }
  showMainWindow();
}

function syncShowAppShortcut(config = loadConfig()) {
  const shortcuts = config.shortcuts || {};
  const accelerator = Object.prototype.hasOwnProperty.call(shortcuts, 'showApp')
    ? shortcuts.showApp
    : DEFAULTS.shortcuts.showApp;
  if (accelerator === registeredShowAppShortcut) return;

  const previousShortcut = registeredShowAppShortcut;
  if (previousShortcut) {
    if (process.platform === 'darwin' && isModifierShortcut(previousShortcut)) modifierShortcutMonitor.setShortcut('');
    else globalShortcut.unregister(electronAccelerator(previousShortcut));
  }
  registeredShowAppShortcut = '';
  if (!accelerator) return;

  try {
    const registered = process.platform === 'darwin' && isModifierShortcut(accelerator)
      ? modifierShortcutMonitor.setShortcut(accelerator)
      : globalShortcut.register(electronAccelerator(accelerator), toggleMainWindow);
    if (registered) {
      registeredShowAppShortcut = accelerator;
      return;
    }
    console.warn(`[shortcut] 全局快捷键注册失败：${accelerator}`);
  } catch (error) {
    console.warn(`[shortcut] 全局快捷键无效：${accelerator}，${error.message}`);
  }

  if (previousShortcut) {
    const restored = process.platform === 'darwin' && isModifierShortcut(previousShortcut)
      ? modifierShortcutMonitor.setShortcut(previousShortcut)
      : globalShortcut.register(electronAccelerator(previousShortcut), toggleMainWindow);
    if (restored) registeredShowAppShortcut = previousShortcut;
  }
}

// 从项目注册表取中文名(description 开头的【xxx】)，无则回落 projectId
function projectLabel(projectId) {
  try {
    const { loadProjects } = require('../lib/router');
    const p = loadProjects().find((x) => x.id === projectId);
    const m = ((p && p.description) || '').match(/^【([^】]+)】/);
    return (m && m[1]) || projectId;
  } catch (e) { return projectId; }
}

// 处理一条消息：路由 → (粘性)续接执行 → 存储 → 阶段/流式事件实时推给渲染进程。
// 收件箱模型：一个 conv = 一个收件箱条目(消息串)，无父子。agent turn 自带 projectId/sessionId，
// 同条目内可跨轮续接不同项目(projectSessions)。
let msgSeq = 0;

function appendEditorContext(message, editorContext) {
  if (!editorContext?.path) return message;
  const lines = [`当前用户正在内置编辑器中查看文件：${editorContext.path}`];
  if (editorContext.startLine) {
    const range = editorContext.endLine && editorContext.endLine !== editorContext.startLine
      ? `${editorContext.startLine}-${editorContext.endLine}`
      : String(editorContext.startLine);
    lines.push(`用户选中了第 ${range} 行`);
  }
  if (editorContext.selectedText) lines.push(`选中内容：\n${editorContext.selectedText}`);
  return `${message}\n\n【内置编辑器上下文】\n${lines.join('\n')}`;
}

function resolvePendingReply(pendingQuestion, replyContext = {}) {
  if (!pendingQuestion) return { selectedQuestion: null, answeredQuestionIds: [] };
  const knownQuestionIds = new Set(pendingQuestion.questions.map((question) => question.id));
  const submittedQuestionIds = [
    replyContext.questionId,
    ...(Array.isArray(replyContext.answers) ? replyContext.answers.map((answer) => answer && answer.questionId) : []),
  ].filter(Boolean);
  const invalidQuestionId = submittedQuestionIds.find((questionId) => !knownQuestionIds.has(questionId));
  if (invalidQuestionId) throw new Error('待确认问题已失效，请刷新会话后重试');
  const selectedQuestion = pendingQuestion.questions.find((question) => question.id === replyContext.questionId)
    || pendingQuestion.questions[0]
    || null;
  return {
    selectedQuestion,
    answeredQuestionIds: Array.from(new Set(submittedQuestionIds.length
      ? submittedQuestionIds
      : selectedQuestion ? [selectedQuestion.id] : [])),
  };
}

function getGlobalConversation() {
  const cfg = loadConfig();
  return store.getOrCreateGlobalConversation({
    engine: cfg.defaultEngine,
    model: cfg.defaultModel,
    effort: normalizeReasoningEffort(cfg.defaultEngine, cfg.defaultEffort),
    permissionMode: PERMISSION_MODE.FULL_ACCESS,
  });
}

function appendGlobalExchange(entryConversation, message, source, reply, assistantKind, assistantData = null, options = {}) {
  if (!options.skipUserMessage) {
    store.appendMessage(entryConversation.id, {
      role: 'user',
      text: message,
      source,
      remoteDeliveryId: options.remoteDeliveryId || null,
      pendingQueueId: options.pendingQueueId || null,
    });
  }
  const agentMessage = store.appendMessage(entryConversation.id, {
    role: 'agent',
    text: reply,
    result: reply,
    status: options.status || 'executed',
    assistantKind,
    assistantData,
  });
  send('conv:updated', {
    convId: entryConversation.id,
    msgId: agentMessage.id,
    assistantKind,
    pendingQueueId: options.pendingQueueId || null,
  });
  getJoyAnywhereBridge().syncConversationExchange(entryConversation.id, {
    source,
    user: options.skipUserMessage ? '' : message,
    assistant: reply,
    syncedAt: agentMessage.ts,
  }).catch((error) => console.warn(`[joyanywhere] 全局会话同步失败：${error.message}`));
  return { status: 'chat', result: reply, convId: entryConversation.id, msgId: agentMessage.id };
}

function dispatchedConversations(entryConversationId) {
  return store.listConversations()
    .map((summary) => ({ ...summary, detail: store.getConversation(summary.id) }))
    .filter((item) => item.detail?.originConversationId === entryConversationId && item.lastProject !== GENERAL_PROJECT_ID)
    .sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')));
}

function globalDispatchExists(entryConversationId, dispatchId) {
  return (store.getConversation(entryConversationId)?.messages || []).some((item) => (
    item.assistantKind === ASSISTANT_KIND.DISPATCH && item.assistantData?.dispatchId === dispatchId
  ));
}

async function applyGlobalBoardUpdate(entryConversation, source, message, update, options = {}) {
  const result = await browserController.updateTaskBoardLocalFields({
    erp: update.erp,
    taskId: update.taskId,
    platformId: update.platformId,
    fields: update.fields,
  });
  audit('task_board_local_update', {
    erp: result.erp,
    taskId: result.taskId,
    platformId: result.platformId,
    before: result.before,
    after: result.after,
    sourceConversationId: entryConversation.id,
  });
  const changes = Object.entries(result.after).map(([field, value]) => `${fieldLabel(field)}：${value || '已清空'}`);
  const reply = `已更新“${update.title}”的本地看板信息：\n${changes.map((item) => `- ${item}`).join('\n')}\n\n本次只更新 msg-agent 本地字段，XQ 数据没有变化。`;
  return appendGlobalExchange(entryConversation, message, source, reply, ASSISTANT_KIND.BOARD_UPDATE, {
    taskId: update.taskId,
    platformId: update.platformId || null,
    title: update.title,
    changes: result.after,
  }, options);
}

async function applyResolvedGlobalBoardUpdate(entryConversation, source, message, boardData, update, attachmentPaths, execOverride, extraOpts) {
  const payload = {
    erp: boardData.user.erp,
    taskId: update.task.id,
    platformId: update.task.platformId || null,
    title: update.task.requirementName || update.task.content || update.task.id,
    fields: update.fields,
    dispatchAfter: update.dispatchAfter === true || extraOpts.dispatchAfterBoardUpdate === true,
  };
  if (update.conflicts.length && !update.explicitOverride) {
    const reply = `“${payload.title}”已有不同内容，请确认是否覆盖：\n${update.conflicts.map((item) => `- ${item.label}：${item.before} → ${item.after}`).join('\n')}`;
    return appendGlobalExchange(entryConversation, message, source, reply, ASSISTANT_KIND.BOARD_UPDATE, {
      conflicts: update.conflicts,
      pendingBoardUpdate: payload,
    }, { status: 'needs_input' });
  }
  const updated = await applyGlobalBoardUpdate(entryConversation, source, message, payload);
  if (payload.dispatchAfter) return dispatchUpdatedBoardTask(entryConversation, source, payload, attachmentPaths, execOverride, extraOpts);
  return updated;
}

async function dispatchUpdatedBoardTask(entryConversation, source, update, attachmentPaths, execOverride, extraOpts) {
  const { route } = require('../lib/router');
  const boardData = await browserController.loadTaskBoard({ force: true });
  const task = boardData.tasks.find((item) => String(item.id) === String(update.taskId));
  if (!task) return appendGlobalExchange(entryConversation, '', source, '看板已更新，但刷新后没有找到对应任务，未创建项目会话。', ASSISTANT_KIND.PROJECT_CONFIRM, { needsProject: true }, { skipUserMessage: true, status: 'needs_input' });
  const taskMessage = buildBoardTaskPrompt(task);
  const engine = requireEngineAvailable(entryConversation.engine || loadConfig().defaultEngine || 'claude');
  let decision = null;
  try {
    decision = await route(taskMessage, {
      engine,
      model: entryConversation.model || null,
      effort: normalizeReasoningEffort(engine, entryConversation.effort),
    });
  } catch (_) {}
  if (!isRoutableProjectDecision(decision)) {
    return appendGlobalExchange(entryConversation, '', source, `看板已更新，但“${task.requirementName || task.id}”的所属项目还不明确，请指定项目后再分发。`, ASSISTANT_KIND.PROJECT_CONFIRM, {
      pendingDispatch: { message: taskMessage, projectId: decision?.projectId || null, taskType: decision?.taskType || 'code', isWrite: decision?.isWrite !== false },
      projectId: decision?.projectId || null,
      projectName: decision?.project?.name || decision?.projectId || null,
    }, { skipUserMessage: true, status: 'needs_input' });
  }
  return dispatchFromGlobal(entryConversation, taskMessage, source, decision, attachmentPaths, execOverride, extraOpts, {
    skipUserMessage: true,
    dispatchMeta: { sourceTaskId: String(task.platformId || task.id), source: 'board_update' },
  });
}

async function dispatchFromGlobal(entryConversation, message, source, decision, attachmentPaths, execOverride, extraOpts, options = {}) {
  const cfg = loadConfig();
  const conversation = options.conversation || createConversationForGlobalTask(
    store,
    entryConversation,
    message,
    decision,
    resolveProjectWorkdir,
    {
      engine: cfg.defaultEngine,
      model: cfg.defaultModel,
      effort: normalizeReasoningEffort(cfg.defaultEngine, cfg.defaultEffort),
      sourceConversationId: options.sourceConversation?.id,
    },
  );
  const executionMessage = options.executionMessage || buildGlobalDispatchExecutionMessage(message, entryConversation);
  const projectName = decision.project?.name || decision.project?.label || decision.projectId;
  const dispatchRecord = appendGlobalExchange(entryConversation, options.globalUserMessage || message, source, options.replyText || `已分发到 ${projectName}，将在独立项目会话中执行。`, ASSISTANT_KIND.DISPATCH, {
    conversationId: conversation.id,
    projectId: decision.projectId,
    projectName,
    title: conversation.title,
    dispatchedAt: new Date().toISOString(),
    ...(options.dispatchMeta || {}),
  }, {
    ...options,
    status: 'dispatched',
    remoteDeliveryId: extraOpts.remoteDeliveryId,
    pendingQueueId: extraOpts.pendingQueueId || options.pendingQueueId || null,
  });
  const dispatchRecords = [dispatchRecord];
  if (options.sourceConversation && options.sourceConversation.id !== entryConversation.id) {
    const record = store.getConversation(entryConversation.id)?.messages?.find((item) => item.id === dispatchRecord.msgId);
    dispatchRecords.push(appendGlobalExchange(options.sourceConversation, '', source,
      `已通过全局助理在 ${projectName} 创建独立会话。`, ASSISTANT_KIND.DISPATCH,
      record.assistantData, { skipUserMessage: true, status: 'dispatched' }));
  }
  const updateRecords = (status, summary) => {
    for (const record of dispatchRecords) {
      const latest = store.getConversation(record.convId)?.messages?.find((item) => item.id === record.msgId);
      store.updateMessage(record.convId, record.msgId, {
        status,
        assistantData: {
          ...(latest?.assistantData || {}), status,
          resultSummary: String(summary || '').replace(/\s+/g, ' ').trim().slice(0, 160),
          updatedAt: new Date().toISOString(),
        },
      });
      send('conv:updated', { convId: record.convId, msgId: record.msgId, assistantKind: ASSISTANT_KIND.DISPATCH });
    }
  };
  const execution = handleMessage(message, source, conversation.id, attachmentPaths, execOverride, {
    ...extraOpts,
    executionMessage,
    fromGlobalEntry: true,
    originConversationId: entryConversation.id,
    confirmedProjectId: decision.projectId,
    confirmedTaskType: decision.taskType,
    confirmedIsWrite: decision.isWrite,
    routedDecision: decision,
  }).then((result) => {
    updateRecords(result.status, result.result || result.reason);
    return result;
  }).catch((error) => {
    updateRecords('dispatch_error', error.message);
    throw error;
  });
  if (options.background) {
    execution.catch((error) => console.warn(`[global-assistant] 委派执行失败：${error.message}`));
    return {
      status: 'dispatched', conversationId: conversation.id, globalConversationId: entryConversation.id,
      projectId: decision.projectId, title: conversation.title,
      ...(options.dispatchMeta?.continued ? { continued: true } : {}),
    };
  }
  return execution;
}

function listDispatchedConversations() {
  const entry = getGlobalConversation();
  const summaries = new Map(store.listConversations().map((item) => [item.id, item]));
  const latest = new Map();
  for (const record of entry.messages || []) {
    if (record.assistantKind !== ASSISTANT_KIND.DISPATCH) continue;
    const conversationId = record.assistantData?.conversationId;
    if (!conversationId) continue;
    const at = String(record.assistantData?.updatedAt || record.assistantData?.dispatchedAt || '');
    const previous = latest.get(conversationId);
    if (!previous || at >= previous.at) latest.set(conversationId, { record, at });
  }
  return [...latest.entries()].map(([conversationId, { record }]) => {
    const summary = summaries.get(conversationId);
    if (!summary || summary.globalEntry) return null;
    return {
      conversationId,
      title: summary.title,
      projectId: record.assistantData?.projectId || summary.lastProject || null,
      projectName: record.assistantData?.projectName || null,
      status: summary.lastStatus || record.assistantData?.status || null,
      running: [...running.values()].some((control) => control.convId === conversationId),
      updatedAt: summary.updatedAt || null,
      resultSummary: record.assistantData?.resultSummary || null,
    };
  }).filter(Boolean).sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0)).slice(0, 20);
}

function withConversationGlobalAssistant(conversation, signal, run) {
  return withGlobalAssistantBridge({
    getConversation: () => store.getConversation(conversation.id),
    loadProjects: () => require('../lib/router').loadProjects(),
    signal,
    listConversations: listDispatchedConversations,
    dispatch: (sourceConversation, project, request) => {
      const entry = getGlobalConversation();
      const dispatchId = JSON.stringify([sourceConversation.id, request.requestId]);
      const requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
      const previous = [...(sourceConversation.messages || []), ...(entry.messages || [])].find((item) => item.assistantKind === ASSISTANT_KIND.DISPATCH
        && item.assistantData?.dispatchId === dispatchId);
      if (previous) {
        if (previous.assistantData.requestHash !== requestHash) throw new Error('requestId 已用于其他委派');
        if (!store.getConversation(previous.assistantData.conversationId)) throw new Error('原委派会话已删除，请使用新的 requestId');
        return { ...previous.assistantData, globalConversationId: entry.id };
      }
      const executionMessage = `${request.message}\n\n【跨项目委派上下文】\n来源会话：${sourceConversation.title}（${sourceConversation.id}）\n${request.context}`;
      return dispatchFromGlobal(entry, request.message, 'chat',
        buildPinnedProjectDispatch(project, request.message, TASK_TYPE.CODE), [], null, {}, {
          background: true, sourceConversation, executionMessage,
          dispatchMeta: { dispatchId, requestHash, sourceConversationId: sourceConversation.id },
        });
    },
    continueConversation: (sourceConversation, request) => {
      const entry = getGlobalConversation();
      const dispatchId = JSON.stringify([sourceConversation.id, request.requestId]);
      const requestHash = createHash('sha256').update(JSON.stringify({ action: 'continue', ...request })).digest('hex');
      const previous = [...(sourceConversation.messages || []), ...(entry.messages || [])].find((item) => item.assistantKind === ASSISTANT_KIND.DISPATCH
        && item.assistantData?.dispatchId === dispatchId);
      if (previous) {
        if (previous.assistantData.requestHash !== requestHash) throw new Error('requestId 已用于其他委派');
        if (!store.getConversation(previous.assistantData.conversationId)) throw new Error('原委派会话已删除，请使用新的 requestId');
        return { ...previous.assistantData, globalConversationId: entry.id };
      }
      const target = store.getConversation(request.conversationId);
      if (!target || target.globalEntry) throw new Error('目标会话不存在，请先调用 list_conversations');
      if (target.originConversationId !== entry.id) throw new Error('只能继续由全局助理派发的项目会话');
      if ([...running.values()].some((control) => control.convId === target.id)) throw new Error('目标会话正在执行，请等当前任务结束后再继续');
      const project = require('../lib/router').loadProjects()
        .find((item) => item.id === target.initialProjectId && !item.selfDev);
      if (!project) throw new Error('原会话所属项目不存在，请重新创建任务');
      const executionMessage = `${request.message}\n\n【跨项目委派上下文】\n来源会话：${sourceConversation.title}（${sourceConversation.id}）\n${request.context}`;
      return dispatchFromGlobal(entry, request.message, 'chat',
        buildPinnedProjectDispatch(project, request.message, TASK_TYPE.CODE), [], null, {}, {
          background: true, sourceConversation, conversation: target, executionMessage,
          replyText: `已在「${target.title}」会话中继续执行。`,
          dispatchMeta: { dispatchId, requestHash, sourceConversationId: sourceConversation.id, continued: true },
        });
    },
  }, run);
}

async function handleGlobalMessage(message, source, entryConversation, attachmentPaths, execOverride, extraOpts) {
  const { GLOBAL_ACTION, route } = require('../lib/router');
  const cfg = loadConfig();
  const engine = requireEngineAvailable(entryConversation.engine || cfg.defaultEngine || 'claude');
  let globalDecision;
  const deadline = setTimeout(() => extraOpts.abortController.abort(GLOBAL_ROUTE_TIMEOUT_REASON), GLOBAL_ROUTE_TIMEOUT_MS);
  try {
    globalDecision = await route(message, {
      engine,
      model: entryConversation.model || null,
      effort: normalizeReasoningEffort(engine, entryConversation.effort),
      globalAssistant: true,
      conversationContext: buildConversationContext(entryConversation.messages, { compaction: entryConversation.contextCompaction }),
      timeoutMs: GLOBAL_ROUTE_TIMEOUT_MS,
      signal: extraOpts.signal,
    });
  } catch (error) {
    const timedOut = extraOpts.signal?.reason === GLOBAL_ROUTE_TIMEOUT_REASON;
    const aborted = extraOpts.signal?.aborted && !timedOut;
    return appendGlobalExchange(entryConversation, message, source,
      timedOut ? '理解请求超时（60 秒），请重试。' : aborted ? '已停止处理这条消息。' : `理解请求失败：${error.message}。请重试。`,
      ASSISTANT_KIND.REPLY, null,
      { status: aborted ? 'aborted' : 'dispatch_error', pendingQueueId: extraOpts.pendingQueueId });
  } finally {
    clearTimeout(deadline);
    if (extraOpts.pendingQueueId) globalRouting.delete(extraOpts.pendingQueueId);
  }
  if (extraOpts.signal?.aborted) {
    const timedOut = extraOpts.signal.reason === GLOBAL_ROUTE_TIMEOUT_REASON;
    return appendGlobalExchange(entryConversation, message, source,
      timedOut ? '理解请求超时（60 秒），请重试。' : '已停止处理这条消息。',
      ASSISTANT_KIND.REPLY, null, { status: timedOut ? 'dispatch_error' : 'aborted', pendingQueueId: extraOpts.pendingQueueId });
  }
  const action = globalDecision.action;
  // 全局决策原本不留痕，出现“非项目任务被判成项目任务”时无法复盘，这里记一条。
  audit('global_routed', {
    source,
    message,
    action,
    projectId: globalDecision.projectId || null,
    taskType: globalDecision.taskType || null,
    isWrite: globalDecision.isWrite === true,
    reason: globalDecision.reason || null,
  });
  const isBoardUpdateAction = action === GLOBAL_ACTION.BOARD_UPDATE
    || action === GLOBAL_ACTION.BOARD_UPDATE_AND_DISPATCH;

  if (action === GLOBAL_ACTION.RESET_CONTEXT) {
    store.clearConversation(entryConversation.id);
    const freshConversation = store.getConversation(entryConversation.id);
    return appendGlobalExchange(freshConversation, message, source, '已丢弃之前的对话上下文。已分发的项目会话仍会继续执行，你可以随时查询它们的状态。', ASSISTANT_KIND.REPLY);
  }
  const pendingUpdate = pendingBoardUpdate(entryConversation.messages);
  if (pendingUpdate && isBoardUpdateConfirmation(message)) {
    const updated = await applyGlobalBoardUpdate(entryConversation, source, message, pendingUpdate);
    if (pendingUpdate.dispatchAfter) return dispatchUpdatedBoardTask(entryConversation, source, pendingUpdate, attachmentPaths, execOverride, extraOpts);
    return updated;
  }

  const pendingChoice = pendingBoardChoice(entryConversation.messages);
  if (pendingChoice) {
    try {
      const boardData = await browserController.loadTaskBoard();
      const update = resolveBoardChoice(message, pendingChoice, boardData);
      if (update) {
        return applyResolvedGlobalBoardUpdate(entryConversation, source, message, boardData, update, attachmentPaths, execOverride, extraOpts);
      }
    } catch (error) {
      return appendGlobalExchange(entryConversation, message, source, `看板更新失败：${error.message}`, ASSISTANT_KIND.BOARD_UPDATE, { error: error.message }, { status: 'dispatch_error' });
    }
  }

  const pendingBatch = pendingBatchDispatch(entryConversation.messages);
  if (action === GLOBAL_ACTION.COMPLETE_TODAY && !extraOpts.confirmedBatch && pendingBatch && isDispatchConfirmation(message)) {
    store.appendMessage(entryConversation.id, {
      role: 'user',
      text: message,
      source,
      remoteDeliveryId: extraOpts.remoteDeliveryId || null,
      pendingQueueId: extraOpts.pendingQueueId || null,
    });
    store.updateMessage(entryConversation.id, pendingBatch.messageId, {
      status: 'executed',
      assistantData: { resolved: true },
    });
    return handleGlobalMessage(pendingBatch.message, source, entryConversation, attachmentPaths, execOverride, {
      ...extraOpts,
      confirmedBatch: true,
      confirmedBatchUserRecorded: true,
    });
  }

  const pendingDispatch = pendingProjectDispatch(entryConversation.messages);
  if (action === GLOBAL_ACTION.PROJECT_DISPATCH && pendingDispatch) {
    const { loadProjects } = require('../lib/router');
    const projects = loadProjects().filter((item) => !item.selfDev);
    const decidedProject = globalDecision.project && !globalDecision.project.selfDev ? globalDecision.project : null;
    const mentionedProject = projects.find((item) => [item.id, item.name, item.label].filter(Boolean).some((value) => String(message).toLowerCase().includes(String(value).toLowerCase())));
    const project = decidedProject || mentionedProject || (isDispatchConfirmation(message)
      ? projects.find((item) => item.id === pendingDispatch.projectId)
      : null);
    if (project) {
      store.updateMessage(entryConversation.id, pendingDispatch.messageId, { status: 'executed', assistantData: { resolved: true, projectId: project.id, projectName: project.name || project.id } });
      return dispatchFromGlobal(entryConversation, pendingDispatch.message, source, {
        intent: 'task', project, projectId: project.id, taskType: pendingDispatch.taskType || 'code',
        taskDescription: pendingDispatch.message, originalRequest: pendingDispatch.message,
        isWrite: pendingDispatch.isWrite !== false, confidence: 1,
      }, attachmentPaths, execOverride, extraOpts, { globalUserMessage: message, dispatchMeta: pendingDispatch.dispatchMeta || null });
    }
    if (isDispatchConfirmation(message)) {
      return appendGlobalExchange(entryConversation, message, source, '还没有可确认的目标项目，请直接告诉我项目名称。', ASSISTANT_KIND.PROJECT_CONFIRM, { needsProject: true }, { status: 'needs_input' });
    }
  }

  const boardUpdateIntent = isBoardUpdateAction ? parseBoardUpdate(message) : null;
  if (boardUpdateIntent) {
    if (boardUpdateIntent.forbidden) {
      return appendGlobalExchange(entryConversation, message, source, `${boardUpdateIntent.reason}\n你可以让我查询该字段，或前往 XQ 修改。`, ASSISTANT_KIND.BOARD_UPDATE, { rejected: true });
    }
    try {
      const boardData = await browserController.loadTaskBoard();
      const update = resolveBoardUpdate(message, boardData, recentBoardQuery(entryConversation.messages));
      if (update.needsTarget) {
        return appendGlobalExchange(entryConversation, message, source, '请补充要更新的需求名称或需求编号，我不会根据模糊描述直接修改看板。', ASSISTANT_KIND.BOARD_UPDATE, { needsTarget: true });
      }
      if (update.candidates?.length) {
        return appendGlobalExchange(entryConversation, message, source, `找到多条可能的任务，请明确选择：\n${update.candidates.map((item, index) => `${index + 1}. ${item.title}${item.systemName ? `（${item.systemName}）` : ''}`).join('\n')}`, ASSISTANT_KIND.BOARD_UPDATE, {
          candidates: update.candidates,
          pendingBoardChoice: {
            candidateIds: update.candidates.map((item) => String(item.id)),
            fields: update.fields,
            explicitOverride: update.explicitOverride,
            dispatchAfter: action === GLOBAL_ACTION.BOARD_UPDATE_AND_DISPATCH,
          },
        });
      }
      return applyResolvedGlobalBoardUpdate(entryConversation, source, message, boardData, update, attachmentPaths, execOverride, {
        ...extraOpts,
        dispatchAfterBoardUpdate: action === GLOBAL_ACTION.BOARD_UPDATE_AND_DISPATCH,
      });
    } catch (error) {
      return appendGlobalExchange(entryConversation, message, source, `看板更新失败：${error.message}`, ASSISTANT_KIND.BOARD_UPDATE, { error: error.message }, { status: 'dispatch_error' });
    }
  }

  if (action === GLOBAL_ACTION.BOARD_ANALYSIS) {
    let boardData = null;
    let matchedTasks = [];
    try {
      boardData = await browserController.loadTaskBoard();
      matchedTasks = matchBoardTasks(message, boardData?.tasks);
    } catch (_) {}
    const analysisPrompt = buildBoardAnalysisPrompt(message, boardData, matchedTasks, CODE_ROOT);
    return handleMessage(message, source, entryConversation.id, attachmentPaths, execOverride, {
      ...extraOpts,
      fromGlobalEntry: true,
      executionMessage: analysisPrompt,
      globalAssistantKind: ASSISTANT_KIND.REPLY,
      globalRouteDecision: {
        projectId: null,
        project: null,
        intent: 'task',
        taskType: 'query',
        isWrite: false,
        confidence: 1,
        taskDescription: analysisPrompt,
        originalRequest: message,
      },
    });
  }

  if (action === GLOBAL_ACTION.BOARD_QUERY) {
    return handleMessage(message, source, entryConversation.id, attachmentPaths, execOverride, {
      ...extraOpts,
      fromGlobalEntry: true,
      forceTaskBoardQuery: true,
      globalAssistantKind: ASSISTANT_KIND.BOARD_QUERY,
      globalRouteDecision: globalDecision,
    });
  }

  if (action === GLOBAL_ACTION.TASK_STATUS) {
    const context = recentBoardQuery(entryConversation.messages);
    let items = [];
    let reply = null;
    if (context?.taskIds?.length) {
      try {
        const boardData = await browserController.loadTaskBoard();
        const tasks = resolveStatusBoardTasks(message, boardData, context);
        if (!tasks.length) {
          reply = '最近查询包含多项任务，请说明需求名称、编号或序号后再查询状态。';
        } else {
          const conversations = store.listConversations()
            .map((summary) => ({ ...summary, detail: store.getConversation(summary.id) }));
          items = matchBoardTaskConversations(conversations, tasks);
          if (!items.length) reply = '没有找到该任务对应的项目会话。';
        }
      } catch (_) {
        reply = '暂时无法读取最近的看板任务，请稍后重试。';
      }
    } else {
      items = dispatchedConversations(entryConversation.id);
    }
    return appendGlobalExchange(entryConversation, message, source, reply || formatDispatchedStatus(items, message), ASSISTANT_KIND.STATUS, {
      conversations: items.map((item) => ({ id: item.id, title: item.title, status: item.lastStatus, project: item.lastProject })),
    }, { pendingQueueId: extraOpts.pendingQueueId, remoteDeliveryId: extraOpts.remoteDeliveryId });
  }

  if (action === GLOBAL_ACTION.COMPLETE_TODAY) {
    try {
      const boardData = await browserController.loadTaskBoard();
      const tasks = todayStartTasks(boardData);
      if (!tasks.length) return appendGlobalExchange(entryConversation, message, source, '今天没有新开始且可分发的需求。', ASSISTANT_KIND.BOARD_QUERY);
      if (!extraOpts.confirmedBatch) {
        const pendingTasks = tasks.filter((task) => {
          const sourceTaskId = String(task.platformId || task.id);
          return !globalDispatchExists(entryConversation.id, `${entryConversation.id}:${sourceTaskId}:${task.startDate}`);
        });
        if (!pendingTasks.length) {
          return appendGlobalExchange(entryConversation, message, source, `今天开始的 ${tasks.length} 个需求都已经分发过，没有重复创建项目会话。`, ASSISTANT_KIND.STATUS);
        }
        const list = pendingTasks.map((task, index) => (
          `${index + 1}. ${task.requirementName || task.content || task.id} · ${task.projectName || task.systemName || '待确认项目'}`
        )).join('\n');
        return appendGlobalExchange(
          entryConversation,
          message,
          source,
          `已整理 ${pendingTasks[0].startDate} 开始的 ${pendingTasks.length} 个需求：\n${list}\n\n确认后将逐条创建项目会话；项目不明确的需求会单独请你选择。`,
          ASSISTANT_KIND.BATCH_CONFIRM,
          {
            tasks: pendingTasks.map((task) => ({
              id: task.id,
              title: task.requirementName || task.content || task.id,
              projectName: task.projectName || '',
              systemName: task.systemName || '',
            })),
            pendingBatchDispatch: { message },
          },
          { status: 'needs_input' },
        );
      }
      let recordedUser = !!extraOpts.confirmedBatchUserRecorded;
      let skipped = 0;
      const runs = [];
      for (const task of tasks) {
        const sourceTaskId = String(task.platformId || task.id);
        const dispatchId = `${entryConversation.id}:${sourceTaskId}:${task.startDate}`;
        const alreadyDispatched = globalDispatchExists(entryConversation.id, dispatchId);
        if (alreadyDispatched) {
          skipped += 1;
          continue;
        }
        const taskMessage = buildBoardTaskPrompt(task);
        const engine = requireEngineAvailable(entryConversation.engine || loadConfig().defaultEngine || 'claude');
        let decision = null;
        try {
          decision = await route(taskMessage, {
            engine,
            model: entryConversation.model || null,
            effort: normalizeReasoningEffort(engine, entryConversation.effort),
          });
        } catch (_) {}
        if (!isRoutableProjectDecision(decision)) {
          appendGlobalExchange(entryConversation, message, source, `“${task.requirementName}”暂时无法确定所属项目，请先明确目标项目。`, ASSISTANT_KIND.PROJECT_CONFIRM, {
            task: { id: task.id, title: task.requirementName, systemName: task.systemName, projectName: task.projectName },
            pendingDispatch: {
              message: taskMessage,
              projectId: decision?.projectId || null,
              taskType: decision?.taskType || 'code',
              isWrite: decision?.isWrite !== false,
              dispatchMeta: { dispatchId, sourceTaskId, sourceDate: task.startDate, source: 'today_board' },
            },
            ...(decision?.project ? {
              projectId: decision.projectId,
              projectName: decision.project.name || decision.project.label || decision.projectId,
            } : {}),
          }, { skipUserMessage: recordedUser, status: 'needs_input' });
          recordedUser = true;
          continue;
        }
        runs.push(dispatchFromGlobal(entryConversation, taskMessage, source, decision, [], execOverride, extraOpts, {
          skipUserMessage: recordedUser,
          globalUserMessage: message,
          dispatchMeta: { dispatchId, sourceTaskId, sourceDate: task.startDate, source: 'today_board' },
        }));
        recordedUser = true;
      }
      if (runs.length) {
        const results = await Promise.allSettled(runs);
        return { status: 'dispatched', convId: entryConversation.id, results };
      }
      if (skipped) {
        return appendGlobalExchange(
          entryConversation,
          message,
          source,
          `今天开始的 ${skipped} 个需求都已经分发过，没有重复创建项目会话。`,
          ASSISTANT_KIND.STATUS,
          null,
          { skipUserMessage: recordedUser },
        );
      }
      return { status: 'needs_input', convId: entryConversation.id };
    } catch (error) {
      return appendGlobalExchange(entryConversation, message, source, `无法读取今天开始的需求：${error.message}`, ASSISTANT_KIND.BOARD_QUERY, { error: error.message }, { status: 'dispatch_error' });
    }
  }

  if (globalDecision.scaffoldRule) {
    return handleMessage(message, source, entryConversation.id, attachmentPaths, execOverride, {
      ...extraOpts,
      fromGlobalEntry: true,
      globalAssistantKind: ASSISTANT_KIND.DISPATCH,
      globalRouteDecision: globalDecision,
    });
  }

  if (action === GLOBAL_ACTION.CLARIFY) {
    return handleMessage(message, source, entryConversation.id, attachmentPaths, execOverride, {
      ...extraOpts,
      fromGlobalEntry: true,
      executionMessage: `用户的请求还缺少必要信息。请结合对话上下文，只提出继续处理所必需的澄清问题，不要猜测项目，也不要执行任务。\n\n用户消息：${message}`,
      globalAssistantKind: ASSISTANT_KIND.REPLY,
      globalRouteDecision: globalDecision,
    });
  }

  if (action !== GLOBAL_ACTION.PROJECT_DISPATCH) {
    return handleMessage(message, source, entryConversation.id, attachmentPaths, execOverride, {
      ...extraOpts,
      fromGlobalEntry: true,
      globalAssistantKind: ASSISTANT_KIND.REPLY,
      globalRouteDecision: globalDecision,
    });
  }

  const boardContext = recentBoardQuery(entryConversation.messages);
  let dispatchMessage = message;
  let referencedBoardTask = null;
  let decision = globalDecision;
  try {
    const boardData = await browserController.loadTaskBoard();
    referencedBoardTask = resolveDispatchBoardTask(message, boardData, boardContext);
    if (referencedBoardTask) {
      dispatchMessage = buildBoardDispatchPrompt(referencedBoardTask, message);
      decision = await route(dispatchMessage, {
        engine,
        model: entryConversation.model || null,
        effort: normalizeReasoningEffort(engine, entryConversation.effort),
        globalAssistant: true,
        conversationContext: buildConversationContext(entryConversation.messages, { compaction: entryConversation.contextCompaction }),
      });
    }
  } catch (_) {}

  if (decision.action !== GLOBAL_ACTION.PROJECT_DISPATCH) {
    return handleMessage(message, source, entryConversation.id, attachmentPaths, execOverride, {
      ...extraOpts,
      fromGlobalEntry: true,
      ...(decision.action === GLOBAL_ACTION.CLARIFY ? {
        executionMessage: `用户的请求还缺少必要信息。请结合对话上下文，只提出继续处理所必需的澄清问题，不要猜测项目，也不要执行任务。\n\n用户消息：${message}`,
      } : {}),
      globalAssistantKind: ASSISTANT_KIND.REPLY,
      globalRouteDecision: decision,
    });
  }

  const routed = !!decision?.projectId && !!decision.project && !decision.project.selfDev;
  if (routed) return dispatchFromGlobal(entryConversation, dispatchMessage, source, decision, attachmentPaths, execOverride, extraOpts, {
    globalUserMessage: message,
    ...(referencedBoardTask ? {
      dispatchMeta: { sourceTaskId: String(referencedBoardTask.platformId || referencedBoardTask.id), source: 'board_context' },
    } : {}),
  });
  if (decision?.project && !decision.project.selfDev) {
    const projectName = decision.project.name || decision.project.label || decision.projectId;
    return appendGlobalExchange(entryConversation, message, source, `我判断这项任务可能属于 ${projectName}，确认后会创建独立项目会话执行。`, ASSISTANT_KIND.PROJECT_CONFIRM, {
      projectId: decision.projectId,
      projectName,
      pendingDispatch: {
        message: dispatchMessage,
        projectId: decision.projectId,
        taskType: decision.taskType,
        isWrite: decision.isWrite,
      },
    }, { status: 'needs_input', remoteDeliveryId: extraOpts.remoteDeliveryId });
  }
  return appendGlobalExchange(entryConversation, message, source, '这个任务要进入具体项目执行，但我还不能确定是哪个项目。可以告诉我项目名称；如果它其实不用进入项目（比如排查本机设置、查看本地文件），直接点「不进入项目，直接处理」。', ASSISTANT_KIND.PROJECT_CONFIRM, {
    needsProject: true,
    pendingDispatch: { message: dispatchMessage, projectId: null, taskType: decision?.taskType || 'code', isWrite: decision?.isWrite !== false },
  }, { status: 'needs_input', remoteDeliveryId: extraOpts.remoteDeliveryId });
}

const { notifyResult, TASK_RESULT_STATUS } = require('../lib/notify');

function notifyTaskResult(result, message, cfg) {
  if (!cfg.notify) return;
  try {
    notifyResult(result, message, {
      Notification,
      sound: cfg.completionSound !== false,
      onClick: () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      },
    });
  } catch (e) {}
}

async function handleMessage(message, source, convId, attachmentPaths, execOverride = null, extraOpts = {}) {
  const cfg = loadConfig();
  let executionMessage = appendEditorContext(extraOpts.executionMessage || message, extraOpts.editorContext);
  const memoryRequest = [message, extraOpts.editorContext?.path].filter(Boolean).join('\n');
  // 所有渠道统一执行并允许写入。
  const execute = true;
  const allowWrite = true;
  const id = `m${++msgSeq}`;
  // 编排模式：仅聊天渠道 + 非 selfDev 生效。关键词兜底也算触发。
  const orchestrate = !!(extraOpts && extraOpts.orchestrate) || /(^|\s)(编排|拆分执行|分步执行)(\s|$)/.test(message || '');

  // 条目：没传 convId(如 inbox)则新建
  let conv = convId ? store.getConversation(convId) : null;
  if (!conv) {
    const prefix = source === 'inbox' ? '📥 ' : '';
    conv = store.createConversation(prefix ? prefix + store.autoTitle(message) : null, {
      engine: cfg.defaultEngine,
      model: cfg.defaultModel,
      effort: normalizeReasoningEffort(cfg.defaultEngine, cfg.defaultEffort),
      permissionMode: normalizePermissionMode(cfg.defaultPermissionMode),
    });
  }
  convId = conv.id;
  if (isGlobalConversation(conv) && !extraOpts.fromGlobalEntry) {
    const abortController = new AbortController();
    if (extraOpts.pendingQueueId) globalRouting.set(extraOpts.pendingQueueId, abortController);
    try {
      return await handleGlobalMessage(message, source, conv, attachmentPaths, execOverride, {
        ...extraOpts,
        abortController,
        signal: abortController.signal,
      });
    } finally {
      if (extraOpts.pendingQueueId) globalRouting.delete(extraOpts.pendingQueueId);
    }
  }
  const selectedEngine = conv.engine || cfg.defaultEngine || 'claude';
  requireEngineAvailable(selectedEngine);
  const persistentContext = [
    conv.goal ? `【当前会话持续目标】\n${conv.goal}` : '',
    conv.requirementContext || '',
  ].filter(Boolean).join('\n\n');
  if (persistentContext) executionMessage = `${persistentContext}\n\n【本次请求】\n${executionMessage}`;

  const isSelfDev = !!conv.selfDev;
  const permissionMode = isSelfDev || conv.globalEntry
    ? PERMISSION_MODE.FULL_ACCESS
    : normalizePermissionMode(conv.permissionMode, LEGACY_PERMISSION_MODE);
  const codexSandbox = codexPermissionOptions(permissionMode).sandbox;
  const previousMessages = Array.isArray(conv.messages) ? conv.messages : [];
  const lastAgent = [...previousMessages].reverse().find((m) => m.role === 'agent' && (conv.globalEntry || !m.assistantKind));
  const replyContext = extraOpts.replyContext || {};
  const pendingQuestion = findPendingQuestion(conv.globalEntry ? previousMessages : previousMessages.filter((item) => !item.assistantKind), replyContext);
  const hasReplyReference = !!(replyContext.replyToMessageId
    || replyContext.questionId
    || (Array.isArray(replyContext.answers) && replyContext.answers.length));
  if (hasReplyReference && !pendingQuestion) {
    throw new Error('待确认问题已失效，请刷新会话后重试');
  }
  const { selectedQuestion, answeredQuestionIds } = resolvePendingReply(pendingQuestion, replyContext);
  const answeringQuestion = !!pendingQuestion;
  const followUpAgent = pendingQuestion ? pendingQuestion.message : lastAgent;
  const bindingMode = projectBindingMode(conv);
  const pinnedProjectId = bindingMode === PROJECT_BINDING_MODE.PINNED ? conv.initialProjectId : null;
  let pinnedWorkdir = null;
  let directDispatch = null;

  // 元条目(开发 agent 自身)：跳过路由，直连 msg-agent，默认可写
  if (isSelfDev) {
    const { loadProjects } = require('../lib/router');
    let project = loadProjects().find((p) => p.id === 'msg-agent') || null;
    if (!project) project = { id: 'msg-agent', path: CODE_ROOT, selfDev: true, capabilities: ['code', 'query'] };
    directDispatch = { project, projectId: 'msg-agent', taskType: 'code', isWrite: isProjectTurnWrite(message), reviewOnChanges: true };
  } else if (pinnedProjectId) {
    const { loadProjects } = require('../lib/router');
    const project = bindRequirement(conv, loadProjects().find((item) => item.id === pinnedProjectId && !item.selfDev));
    if (!project) throw new Error(`已选项目不存在：${pinnedProjectId}`);
    pinnedWorkdir = resolvePinnedWorkdir(conv, resolveProjectWorkdir);
    if (!pinnedWorkdir || !fs.existsSync(pinnedWorkdir)) throw new Error(`已选项目目录不存在：${pinnedWorkdir || pinnedProjectId}`);
    if (!conv.requirementId) assertLegacyWorkdir(pinnedWorkdir);
    if (conv.initialWorkdir !== pinnedWorkdir) {
      conv.initialWorkdir = pinnedWorkdir;
      store.saveConversation(conv);
    }
    directDispatch = buildPinnedProjectDispatch(
      project,
      message,
      resolveFollowUpTaskType(followUpAgent),
      extraOpts.routedDecision,
    );
  } else if (extraOpts && extraOpts.confirmedProjectId) {
    const { loadProjects } = require('../lib/router');
    const project = loadProjects().find((item) => item.id === extraOpts.confirmedProjectId);
    if (!project) throw new Error(`项目不存在：${extraOpts.confirmedProjectId}`);
    directDispatch = {
      project,
      projectId: project.id,
      taskType: extraOpts.confirmedTaskType || 'code',
      taskDescription: message,
      isWrite: extraOpts.confirmedIsWrite !== false,
      confidence: 1,
    };
  }

  // 粘性续接：本条目上一轮已路由到某项目，且本条消息没命中"别的项目"关键词 → 直连该项目、续接其 session。
  let followProjectId = pinnedProjectId;
  let routedProject = null;
  if (!isSelfDev && !directDispatch) {
    routedProject = lastRoutedOf(conv);
    const lastProject = (followUpAgent && followUpAgent.projectId) || routedProject || conv.initialProjectId;
    if (lastProject) {
      const { loadProjects, matchOtherProject } = require('../lib/router');
      // 上一轮是 needs_input(在问用户) → 本条是"回答",一律续接当前项目,不重新路由(回答里常含别项目名的描述,会误判)
      const hitOther = (answeringQuestion || !routedProject) ? null : matchOtherProject(message, lastProject);
      if (!hitOther) {
        const project = lastProject === '__general__'
          ? { id: '__general__', path: ensureDir(dataPath('workspace')), capabilities: ['query', 'external'] }
          : loadProjects().find((p) => p.id === lastProject) || null;
        if (project) {
          directDispatch = {
            project,
            projectId: lastProject,
            taskType: resolveFollowUpTaskType(followUpAgent),
            isWrite: isProjectTurnWrite(message),
            reviewOnChanges: true,
          };
          followProjectId = lastProject;
        }
      }
    }
  }

  // 合并意图识别：上一 agent turn 是"是否合并预发"的 needs_input 且本条含确认词 → allowMerge
  let allowMerge = false;
  try {
    const askedMerge = followUpAgent && followUpAgent.status === 'needs_input'
      && (followUpAgent.questions || []).some((q) => /合并|推送|预发|push|pre/i.test(typeof q === 'string' ? q : (q.text || '')));
    const confirmed = /^(是|好|好的|合|合并|确认|推|推送|可以|ok|yes|go)\b|合并|推送|确认/i.test(message.trim());
    if (askedMerge && confirmed && !conv.requirementId) allowMerge = true;
  } catch (e) {}

  // 存用户消息(含附件副本)。低置信度确认沿用原消息，不重复插入。
  let attachments = Array.isArray(extraOpts.existingAttachments) ? extraOpts.existingAttachments : [];
  let userMsg = null;
  if (!(extraOpts && extraOpts.skipUserMessage)) {
    userMsg = store.appendMessage(convId, {
      role: 'user',
      text: message,
      attachments: [],
      editorContext: extraOpts.editorContext?.selectedText ? extraOpts.editorContext : null,
      source,
      remoteDeliveryId: extraOpts.remoteDeliveryId || null,
      pendingQueueId: extraOpts.pendingQueueId || null,
      slashCommand: normalizeSlashCommandId(extraOpts.slashCommand),
      replyToMessageId: pendingQuestion ? pendingQuestion.message.id : null,
      questionId: replyContext.questionId || (selectedQuestion && selectedQuestion.id) || null,
      answers: replyContext.answers || null,
    });
    attachments = store.copyAttachments(convId, userMsg.id, attachmentPaths || []);
    if (attachments.length) store.updateMessage(convId, userMsg.id, { attachments });
    for (const filePath of attachmentPaths || []) discardClipboardTemp(app, filePath);
  }

  if (answeringQuestion && !pendingQuestion.orchestration) {
    const resolvedQuestionIds = Array.from(new Set([
      ...(Array.isArray(pendingQuestion.message.resolvedQuestionIds) ? pendingQuestion.message.resolvedQuestionIds : []),
      ...answeredQuestionIds,
    ]));
    const allResolved = pendingQuestion.questions.every((question) => resolvedQuestionIds.includes(question.id));
    store.updateMessage(convId, pendingQuestion.message.id, {
      resolvedQuestionIds,
      questionResolvedAt: allResolved ? Date.now() : null,
      answerMessageId: userMsg ? userMsg.id : null,
    });
  }

  let activeTask = continueTask(conv.activeTask, {
    id: conv.activeTask && conv.activeTask.id ? conv.activeTask.id : store.genId('t'),
    requestMessageId: userMsg ? userMsg.id : (extraOpts.requestMessageId || null),
    rawRequest: message,
    projectId: followProjectId || null,
    kind: answeringQuestion ? 'decision' : 'request',
  });
  if (answeringQuestion) {
    activeTask = recordDecision(activeTask, {
      replyToMessageId: pendingQuestion.message.id,
      questionId: replyContext.questionId || (selectedQuestion && selectedQuestion.id),
      question: selectedQuestion ? selectedQuestion.text : '',
      answer: message,
      answers: replyContext.answers || [],
    });
  }
  if (extraOpts.routeConfirmation) {
    activeTask = recordDecision(activeTask, {
      replyToMessageId: extraOpts.routeConfirmation.replyToMessageId || null,
      question: '确认目标项目',
      answer: extraOpts.routeConfirmation.projectId,
    });
  }
  store.setActiveTask(convId, activeTask);

  // agent turn 占位(阶段/流式往它身上追加)
  const agentMsg = store.appendMessage(convId, {
    role: 'agent',
    text: '',
    status: 'running',
    assistantKind: extraOpts.globalAssistantKind || null,
    stages: [],
    requestMessageId: userMsg ? userMsg.id : (extraOpts.requestMessageId || activeTask.requestMessageId || null),
  });

  send('task:start', {
    id,
    convId,
    originConvId: extraOpts.originConversationId || null,
    remoteDeliveryId: extraOpts.remoteDeliveryId || null,
    pendingQueueId: extraOpts.pendingQueueId || null,
    msgId: agentMsg.id,
    message,
    source,
    attachments,
    autoReview: cfg.autoReview !== false,
    assistantKind: extraOpts.globalAssistantKind || null,
  });

  const ac = new AbortController();
  const control = {
    abortController: ac,
    convId,
    msgId: agentMsg.id,
    source,
    message,
    attachments,
    startedAt: Date.now(),
    autoReview: cfg.autoReview !== false,
    activeProjectId: null,
    activeWorkdir: null,
    steer: null,
    steerChain: Promise.resolve(),
  };
  running.set(id, control);

  // === 编排模式：拆子任务 → 挂 plan → 等用户确认(不立即派工) ===
  if (orchestrate && !isSelfDev && !conv.discussionOnly) {
    try {
      const { route, planSubtasks, loadProjects } = require('../lib/router');
      send('task:stage', { id, convId, msgId: agentMsg.id, stage: 'planning', detail: {} });
      // 定项目：粘性续接已定则用它，否则跑一次 route
      let projectId, project;
      if (directDispatch) { projectId = directDispatch.projectId; project = directDispatch.project; }
      else {
        const decision = await route(message, {
          signal: ac.signal,
          engine: conv.engine || loadConfig().defaultEngine || 'claude',
          model: conv.model || null,
          effort: normalizeReasoningEffort(conv.engine || loadConfig().defaultEngine || 'claude', conv.effort),
        });
        projectId = decision.projectId; project = decision.project;
      }
      if (!project) throw new Error('未能确定目标项目，无法编排');
      let memory = '';
      try {
        const memoryStore = require('../lib/memory');
        const scopes = memoryStore.relevantRepositoryScopes(memoryStore.repositoryMemoryScopes(project, pinnedWorkdir || project.path, [extraOpts.editorContext?.path]), memoryRequest);
        memory = await memoryStore.readMemoryHybrid(null, message, scopes) || '';
      } catch (e) {}
      const plan = await planSubtasks(executionMessage, { projectId, projectLabel: project.description || projectId, memory }, {
        signal: ac.signal,
        engine: conv.engine || loadConfig().defaultEngine || 'claude',
        model: conv.model || null,
        effort: normalizeReasoningEffort(conv.engine || loadConfig().defaultEngine || 'claude', conv.effort),
      });
      running.delete(id);
      if (!plan.subtasks.length) throw new Error('拆分结果为空');
      const orchestration = { status: 'awaiting_confirm', projectId, background: plan.background, plan: plan.subtasks, workers: [], resumeFrom: 0, review: true };
      store.updateMessage(convId, agentMsg.id, { status: 'awaiting_orchestration', orchestration });
      const current = store.getConversation(convId);
      if (current && current.activeTask) {
        store.setActiveTask(convId, applyTaskResult(current.activeTask, {
          status: 'awaiting_orchestration',
          projectId,
          messageId: agentMsg.id,
          nextStep: '等待用户确认编排计划',
        }));
      }
      send('task:done', { id, convId, msgId: agentMsg.id, status: 'awaiting_orchestration', orchestration });
      return { status: 'awaiting_orchestration', orchestration };
    } catch (e) {
      running.delete(id);
      if (e && e.message === 'aborted') { store.updateMessage(convId, agentMsg.id, { status: 'aborted', text: '已被用户打断' }); send('task:done', { id, convId, msgId: agentMsg.id, status: 'aborted' }); return { status: 'aborted' }; }
      // 拆分失败：降级为普通单会话执行(不阻断用户)
      send('task:stage', { id, convId, msgId: agentMsg.id, stage: 'warn', detail: { text: `拆分失败(${e.message})，改为直接执行` } });
    }
  }

  // 本次生效引擎(会话覆盖 > 全局默认)。sessionId 是引擎特定的，续接前需按它门控：
  // 只有产生该 sessionId 的引擎和模型与本次一致时才复用 resume，否则用产品记录重建底层会话。
  const effEngine = selectedEngine;
  const sessionModel = conv.model || null;
  const followSession = followProjectId ? (store.getProjectSession(convId, followProjectId) || {}) : {};
  const resumeCompatibility = {
    engine: effEngine,
    sandbox: codexSandbox,
    mcpBridgeVersion: CODEX_MCP_BRIDGE_VERSION,
    model: sessionModel,
  };
  const canResume = (session) => canResumeSession(session, resumeCompatibility);
  const resumeReason = (session) => sessionResumeReason(session, resumeCompatibility);
  const resumeOptions = (session) => {
    const resumable = canResume(session);
    return {
      resumeSessionId: resumable ? session.sessionId : null,
      lockedWorkdir: resumable ? (session.workdir || null) : null,
      sessionContext: resumable ? (session.contextState || null) : null,
      contextMode: resolveContextMode({
        resumeSessionId: resumable ? session.sessionId : null,
        previousSessionId: session && session.sessionId,
      }),
      contextReason: resumable ? null : resumeReason(session),
    };
  };
  const selfSession = {
    sessionId: conv.sessionId,
    engine: conv.sessionEngine,
    sandbox: conv.sessionSandbox,
    mcpBridgeVersion: conv.sessionMcpBridgeVersion,
    model: conv.sessionModel,
    workdir: conv.workdir,
    contextState: conv.sessionContextState || null,
  };
  const selfResumeOptions = resumeOptions(selfSession);
  const followResumeOptions = resumeOptions(followSession);

  // 用户显式指定用主目录/主副本、不走 backup → 强制调度器只认项目主目录(忙则排队等它，不分流 backup)。
  // selfDev(msg-agent 自身)无 backup 概念，不适用。
  const initialWorkspace = bindingMode === PROJECT_BINDING_MODE.PINNED
    ? pinnedWorkspaceMode(conv)
    : routedProject ? WORKSPACE_MODE.AUTO : normalizeWorkspaceMode(conv.initialWorkspace);
  const forceMain = !isSelfDev && (initialWorkspace === WORKSPACE_MODE.MAIN
    || (bindingMode !== PROJECT_BINDING_MODE.PINNED
      && initialWorkspace === WORKSPACE_MODE.AUTO
      && /主(目录|副本|仓库|工作区)|不[用要走经想]{1,3}\s*backup|别用?\s*backup|backup.{0,3}(不用|不要|别用)/i.test(message || '')));
  // 对称：用户显式指定用 backup 副本 → 强制调度器只认 backup(忙则排队等它，不回退主目录)。
  // forceMain 优先(同时命中时按主目录)，故这里用 !forceMain 兜底互斥。
  const forceBackup = !isSelfDev && !forceMain && (initialWorkspace === WORKSPACE_MODE.BACKUP
    || (bindingMode !== PROJECT_BINDING_MODE.PINNED
      && initialWorkspace === WORKSPACE_MODE.AUTO
      && /(用|去|在|走|到|切到?|放到?|使用)\s*(backup|备份|副本)|backup\s*(目录|副本|仓库|工作区|文件夹|里|下|环境)|(备份|副本)\s*(目录|仓库|工作区|文件夹)/i.test(message || '')));

  let activeProjectId = null;
  let activeWorkdir = null;
  const currentTask = (store.getConversation(convId) || {}).activeTask || activeTask;
  const currentRequestMessageId = userMsg ? userMsg.id : extraOpts.requestMessageId || null;
  const taskContext = buildTaskAnchor(currentTask, { compact: true, excludeMessageId: currentRequestMessageId });
  const fullTaskContext = buildTaskAnchor(currentTask, { compact: false, excludeMessageId: currentRequestMessageId });
  const recentConversation = buildConversationContext(previousMessages, { compaction: conv.contextCompaction });
  const recoveryContext = [fullTaskContext, recentConversation ? `【关键对话记录】\n${recentConversation}` : '']
    .filter(Boolean)
    .join('\n\n');
  let r;
  try {
    if (answeringQuestion && directDispatch && followUpAgent?.decision) {
      directDispatch = {
        ...directDispatch,
        taskType: resolveFollowUpTaskType(followUpAgent),
        isWrite: followUpAgent.decision.isWrite !== false,
        reviewOnChanges: false,
      };
    }
    r = await withConversationGlobalAssistant(conv, ac.signal, (mcpServers) => processMessage(executionMessage, {
      memoryRequest,
      memoryFile: extraOpts.editorContext?.path,
      mcpServers,
      dispatchedConversations: listDispatchedConversations(),
      execute,
      allowWrite,
      source,
      attachments,
      signal: ac.signal,
      conversationContext: recentConversation,
      recoveryContext,
      taskContext,
      forceConversationContext: false,
      allowMerge,
      forceComputerUse: extraOpts.computerUse === true,
      // 全局助理会话固定完全访问(与 UI 一致)：通用会话要排查本机系统、执行命令，工作区写入权限不够。
      ...((allowMerge || conv.globalEntry) && !isSelfDev ? { permissionMode } : {}),
      ...(isSelfDev ? {
        directDispatch,
        permissionMode: PERMISSION_MODE.FULL_ACCESS,
        ...selfResumeOptions,
      } : followProjectId ? {
        directDispatch,
        ...followResumeOptions,
        fixedWorkdir: pinnedWorkdir,
        forceMainWorkspace: forceMain,
        forceBackupWorkspace: forceBackup,
        // 粘性续接默认无调度器(靠 lockedWorkdir 复用上次目录)。但用户指定主目录/backup、而上次恰好锁在另一侧时，
        // 需补上调度器让 pipeline 能重抢指定侧目录(pipeline 会因此放弃续接、新起 session)。
        ...(pinnedWorkdir || forceMain || forceBackup ? { scheduler: getScheduler() } : {}),
      } : {
        scheduler: getScheduler(),
        // 跨引擎不续接：只有产生 sessionId 的引擎与本次一致才透出 sessionId(否则 pipeline 新起会话)。
        resolveResume: (projectId) => {
          const ps = store.getProjectSession(convId, projectId);
          if (!ps) return null;
          const resolved = resumeOptions(ps);
          return {
            ...ps,
            ...resolved,
            previousSessionId: ps.sessionId || null,
            sessionId: resolved.resumeSessionId,
          };
        },
        forceMainWorkspace: forceMain,
        forceBackupWorkspace: forceBackup,
        fixedWorkdir: pinnedWorkdir,
      }),
      ...(!isSelfDev ? { permissionMode } : {}),
      // model 回落按引擎区分：cfg.defaultModel 是 claude 系模型名(opus/sonnet/…)，不能给 codex 用
    // (codex 会静默忽略非法 -m、用自身 config.toml 默认，语义错且未来可能报错)。
    // 会话显式选过 model 就用它(切引擎时已归一化成本引擎合法值)；没选则只有 claude 回落全局默认，codex 交给其 CLI 默认。
    ...((conv.model || (effEngine === 'claude' ? cfg.defaultModel : '')) ? { model: conv.model || cfg.defaultModel } : {}),
    engine: conv.engine || cfg.defaultEngine || 'claude',
    effort: normalizeReasoningEffort(effEngine, conv.effort),
    multiAgentMode: normalizeMultiAgentMode(effEngine, conv.multiAgentMode),
    autoReview: () => control.autoReview,
    ensureBuiltInBrowser: () => browserController.openAgentWindow(),
    ...(!isSelfDev ? {
      loadTaskBoard: () => browserController.loadTaskBoard({ force: /(刷新|重新查|重新查询)/.test(message) }),
      taskBoardQueryMessage: message,
      forceTaskBoardQuery: !!extraOpts.forceTaskBoardQuery,
      routeDecision: extraOpts.globalRouteDecision || null,
    } : {}),
    onSteerReady: (steer) => { control.steer = steer; },
    onStage: (stage, detail) => {
      if (detail && detail.projectId) {
        activeProjectId = detail.projectId;
        control.activeProjectId = detail.projectId;
      }
      if (stage === TASK_STAGE.ROUTED && detail && detail.projectId) {
        store.updateMessage(convId, agentMsg.id, { projectId: detail.projectId });
      }
      if (detail && detail.workdir) {
        activeWorkdir = detail.workdir;
        control.activeWorkdir = detail.workdir;
      }
      // 段级流式：AI 说的整段实时追加到 agent turn 的 liveText，并下发
      if (stage === 'text' && detail && detail.text) {
        try { store.appendLiveText(convId, agentMsg.id, detail.text); } catch (e) {}
      }
      // 派发时提前落库所选工作目录：让工作区面板在执行中/手动刷新即能反映 agent 实际目录
      // (尤其 backup 分流后目录变了)。此时可能还没 sessionId，用 setProjectWorkdir 只写目录。
      if (stage === 'dispatching' && detail && detail.workdir && detail.projectId && !isSelfDev) {
        try { store.setProjectWorkdir(convId, detail.projectId, detail.workdir); } catch (e) {}
      }
      // warn/usage/text/thinking 是瞬时或已单独持久化，不进 stages；todos 需要落库供任务完成后继续展示
      // thinking 只在执行期间实时展示，避免大段 reasoning 撑大会话文件。
      if (stage === 'session' && detail && detail.sessionId) {
        try {
        if (isSelfDev) {
          const current = store.getConversation(convId);
          if (current) {
            if (current.sessionId !== detail.sessionId) current.sessionContextState = null;
            current.sessionId = detail.sessionId;
              current.sessionEngine = effEngine;
              current.sessionSandbox = isCodexProtocolEngine(effEngine) ? codexSandbox : null;
              current.sessionMcpBridgeVersion = isCodexProtocolEngine(effEngine) ? CODEX_MCP_BRIDGE_VERSION : null;
              current.sessionModel = sessionModel;
              if (activeWorkdir) current.workdir = activeWorkdir;
              store.saveConversation(current);
            }
        } else if (activeProjectId) {
            store.updateProjectSession(
              convId,
              activeProjectId,
              detail.sessionId,
              activeWorkdir,
              effEngine,
              isCodexProtocolEngine(effEngine) ? codexSandbox : null,
              isCodexProtocolEngine(effEngine) ? CODEX_MCP_BRIDGE_VERSION : null,
              undefined,
              sessionModel,
            );
          }
        } catch (e) {}
      }
      if (stage !== 'warn' && stage !== 'usage' && stage !== 'text' && stage !== 'thinking' && stage !== 'session'
        && !(stage === 'activity' && detail && detail.transient)) {
        store.appendStage(convId, agentMsg.id, stage, detail);
      }
      send('task:stage', { id, convId, msgId: agentMsg.id, stage, detail });
    },
    }));
  } catch (error) {
    running.delete(id);
    const reason = error && error.message ? error.message : String(error);
    store.updateMessage(convId, agentMsg.id, { status: 'dispatch_error', reason });
    const failedConversation = store.getConversation(convId);
    if (failedConversation && failedConversation.activeTask) {
      store.setActiveTask(convId, applyTaskResult(failedConversation.activeTask, {
        status: 'dispatch_error',
        projectId: activeProjectId || followProjectId || null,
        workdir: activeWorkdir || null,
        reason,
        messageId: agentMsg.id,
      }));
    }
    send('task:done', { id, convId, msgId: agentMsg.id, status: 'dispatch_error', reason });
    return { status: 'dispatch_error', reason };
  }

  running.delete(id);

  const projectId = r.decision && r.decision.projectId;
  const questions = normalizeQuestions(r.questions, { messageId: agentMsg.id });
  r.questions = questions;

  // 更新 agent turn 落库
  const agentPatch = {
    status: r.status,
    autoReview: control.autoReview,
    assistantData: r.assistantData || null,
    result: r.result || null,
    originalResult: r.originalResult || null,
    repairResult: r.repairResult || null,
    reason: r.reason || null,
    questions: questions.length ? questions : null,
    isBackup: r.isBackup || false,
    durationMs: r.durationMs || null,
    reviewDurationMs: r.reviewDurationMs || null,
    tokensUsed: r.tokensUsed || null,
    tokenBreakdown: r.tokenBreakdown || null,
    review: r.review || null,
    projectId: projectId || null,
    sessionId: r.sessionId || null,
    workdir: r.workdir || null,
    decision: r.decision ? {
      projectId: r.decision.projectId,
      scaffold: r.decision.scaffold || null,
      taskType: r.decision.taskType,
      isWrite: r.decision.isWrite,
      confidence: r.decision.confidence,
      taskDescription: r.decision.taskDescription,
      originalRequest: r.decision.originalRequest || message,
      reason: r.decision.reason,
      relatedNote: r.decision.relatedNote || null,
      scaffoldRule: r.decision.scaffoldRule || null,
    } : null,
  };
  store.updateMessage(convId, agentMsg.id, agentPatch);

  // selfDev：更新自身 session 供下条续接(记住产生它的引擎，切引擎后不跨引擎 resume)
  if (isSelfDev && r.sessionId) {
    const c = store.getConversation(convId);
      if (c) { c.sessionId = r.sessionId; c.sessionEngine = effEngine; c.sessionSandbox = isCodexProtocolEngine(effEngine) ? codexSandbox : null; c.sessionMcpBridgeVersion = isCodexProtocolEngine(effEngine) ? CODEX_MCP_BRIDGE_VERSION : null; c.sessionModel = sessionModel; c.sessionContextState = r.contextState || c.sessionContextState || null; if (r.workdir) c.workdir = r.workdir; store.saveConversation(c); }
  }
  // 普通条目：记住该项目的 session(同条目内续接) + 回填标题
  if (!isSelfDev && projectId && r.sessionId) {
    store.updateProjectSession(convId, projectId, r.sessionId, r.workdir || null, effEngine, isCodexProtocolEngine(effEngine) ? codexSandbox : null, isCodexProtocolEngine(effEngine) ? CODEX_MCP_BRIDGE_VERSION : null, r.contextState || null, sessionModel);
    const label = projectLabel(projectId);
    const cur = store.getConversation(convId);
    if (cur && (!cur.title || cur.title === '新消息' || cur.title === store.autoTitle(message))) {
      store.setTitle(convId, store.composeTitle(label, r.decision.taskDescription || message));
    }
  }

  const latestConversation = store.getConversation(convId);
  if (latestConversation && latestConversation.activeTask) {
    store.setActiveTask(convId, applyTaskResult(latestConversation.activeTask, {
      status: r.status,
      projectId,
      workdir: r.workdir,
      sessionId: r.sessionId,
      result: r.result,
      reason: r.reason,
      questions,
      messageId: agentMsg.id,
    }));
  }
  // 上下文占用记在条目本身
  store.setContextUsage(convId, r.contextTokens, r.contextWindow);

  // memory/chat 不跑 subAgent(无 sessionId)，上面的标题回填不会触发，这里单独给个可读标题
  if (!isSelfDev && (r.status === 'memory_saved' || r.status === 'chat')) {
    const cur = store.getConversation(convId);
    if (cur && (!cur.title || cur.title === '新消息' || cur.title === store.autoTitle(message))) {
      const prefix = r.status === 'memory_saved' ? '🧠 记忆' : '💬 闲聊';
      store.setTitle(convId, `${prefix} · ${store.autoTitle(message)}`);
    }
  }

  const ctxConv = store.getConversation(convId);
  send('task:done', { id, convId, msgId: agentMsg.id, status: r.status, decision: agentPatch.decision, result: r.result || null, originalResult: r.originalResult || null, repairResult: r.repairResult || null, reason: r.reason || null, isBackup: r.isBackup || false, questions: r.questions || null, durationMs: r.durationMs || null, tokensUsed: r.tokensUsed || null, tokenBreakdown: r.tokenBreakdown || null, review: r.review || null,
    contextTokens: ctxConv ? (ctxConv.contextTokens || 0) : 0,
    contextWindow: ctxConv ? (ctxConv.contextWindow || 200000) : 200000,
  });

  notifyTaskResult(r, message, loadConfig());
  return { ...r, convId };
}

// 条目最近一轮路由到的项目(粘性续接用)
function lastRoutedOf(conv) {
  if (conv && conv.initialProjectId) return conv.initialProjectId;
  const msgs = (conv && conv.messages) || [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    // memory_saved/chat 只是记经验/闲聊，没真进项目干活，不建立粘性续接
    if (m.role === 'agent' && m.status !== 'memory_saved' && m.status !== 'chat' && m.projectId) return m.projectId;
  }
  return null;
}

// 解析一个会话当前的工作目录 + 项目信息。供 resumeCmd/compact/工作区面板复用。
// selfDev → conv.workdir;普通会话 → 最近路由项目的 projectSession.workdir(backup 副本优先),
// 没跑过任务则回退项目主目录 project.path;都没有则 CODE_ROOT。
function resolveConvWorkdir(id) {
  const conv = store.getConversation(id);
  if (conv?.requirementId) {
    if (conv.discussionOnly) throw new Error('需求讨论会话没有开发工作区');
    const record = verifyWorkspace(requirements.get(conv.initialProjectId, conv.requirementId), conv.initialWorkdir);
    return { cwd: record.cwd, projectId: record.projectId, requirementId: record.id, label: record.title, sessionId: store.getProjectSession(id, record.projectId)?.sessionId || null };
  }
  if (!conv) return { cwd: CODE_ROOT, projectId: null, label: '', sessionId: null };
  if (conv.selfDev) {
    return { cwd: conv.workdir || CODE_ROOT, projectId: null, label: 'msg-agent', sessionId: conv.sessionId || null };
  }
  const activeTask = [...running.values()].find((task) => (
    task.convId === id && task.activeProjectId && task.activeProjectId !== '__general__'
  ));
  const projectId = conv.initialProjectId || activeTask?.activeProjectId || lastRoutedOf(conv);
  let cwd = conv.initialProjectId && conv.initialWorkdir
    ? conv.initialWorkdir
    : activeTask?.activeWorkdir || conv.workdir || CODE_ROOT;
  let sessionId = null;
  if (projectId) {
    const ps = store.getProjectSession(id, projectId);
    if (conv.initialProjectId && conv.initialWorkdir) cwd = conv.initialWorkdir;
    else if (ps && ps.workdir) cwd = ps.workdir;
    else {
      try {
        const { loadProjects, loadRegistry } = require('../lib/router');
        const project = loadProjects().find((item) => item.id === projectId);
        const registry = loadRegistry();
        const backupPath = registry.backupWorkspaces && registry.backupWorkspaces[projectId];
        if (conv.initialWorkspace === WORKSPACE_MODE.BACKUP && backupPath) cwd = backupPath;
        else if (project && project.path) cwd = project.path;
      } catch (e) {}
    }
    if (ps && ps.sessionId) sessionId = ps.sessionId;
  }
  assertLegacyWorkdir(cwd);
  return { cwd, projectId, label: projectId ? projectLabel(projectId) : '', sessionId };
}

function resolveConvRepositories(id) {
  const conv = store.getConversation(id);
  const resolved = resolveConvWorkdir(id);
  if (resolved.requirementId) {
    const record = requirements.get(resolved.projectId, resolved.requirementId);
    return workspacesOf(record).map((item) => ({ cwd: item.cwd, name: item.name, branch: item.branch }));
  }
  if (!conv || conv.selfDev || conv.globalEntry || !conv.initialProjectId) return [];
  const projectIds = [...new Set([
    conv.initialProjectId,
    ...(Array.isArray(conv.initialProjectIds) ? conv.initialProjectIds : []),
  ].map((projectId) => String(projectId || '').trim()).filter(Boolean))];
  if (projectIds.length <= 1) return [];
  const workspaceMode = pinnedWorkspaceMode(conv);
  const repositories = [];
  const seenCwds = new Set();
  for (let index = 0; index < projectIds.length; index += 1) {
    const projectId = projectIds[index];
    const item = index === 0
      ? { cwd: resolved.cwd, projectId, label: resolved.label }
      : resolveProjectWorkdir(projectId, workspaceMode);
    const cwdKey = path.resolve(item.cwd);
    if (seenCwds.has(cwdKey)) continue;
    seenCwds.add(cwdKey);
    repositories.push({ projectId: item.projectId, cwd: item.cwd, name: item.label });
  }
  return repositories.length > 1 ? repositories : [];
}

function assertLegacyWorkdir(cwd) {
  if (requirements.reserves(cwd)) throw new Error('该目录已绑定需求，请从项目需求入口打开');
}

function bindRequirement(conv, project) {
  if (!conv.requirementId || !project) return project;
  const record = requirements.get(project.id, conv.requirementId);
  if (record.archived) throw new Error('该需求已归档，请先恢复再继续');
  if (conv.discussionOnly) {
    if (conv.initialWorkdir !== project.path) throw new Error('项目目录已更换，请新建讨论会话');
    assertLegacyWorkdir(project.path);
  } else verifyWorkspace(record, conv.initialWorkdir);
  return { ...project, path: conv.initialWorkdir, requirement: record, discussionOnly: conv.discussionOnly };
}

function resolveProjectWorkdir(projectId, workspaceMode = WORKSPACE_MODE.AUTO) {
  const { loadProjects, loadRegistry } = require('../lib/router');
  const project = loadProjects().find((item) => item.id === projectId && !item.selfDev);
  if (!project) throw new Error(`项目不存在：${projectId}`);
  const registry = loadRegistry();
  const backupPath = registry.backupWorkspaces && registry.backupWorkspaces[project.id];
  const useBackup = workspaceMode === WORKSPACE_MODE.BACKUP && backupPath;
  const cwd = useBackup ? backupPath : project.path;
  assertLegacyWorkdir(cwd);
  return {
    cwd,
    projectId: project.id,
    label: projectLabel(project.id),
  };
}

function matchExternalSessionProject(workdir) {
  const normalizedWorkdir = path.resolve(workdir);
  const { projects } = require('../lib/projects-store').listProjects();
  for (const project of projects) {
    if (project.path && path.resolve(project.path) === normalizedWorkdir) {
      return { project, workspaceMode: WORKSPACE_MODE.MAIN };
    }
    if (project.backupPath && path.resolve(project.backupPath) === normalizedWorkdir) {
      return { project, workspaceMode: WORKSPACE_MODE.BACKUP };
    }
  }
  return null;
}

function externalSessionView(session) {
  const matched = session && session.cwd ? matchExternalSessionProject(session.cwd) : null;
  return {
    ...session,
    filePath: undefined,
    projectId: matched?.project.id || null,
    projectName: matched?.project.name || null,
    workspaceMode: matched?.workspaceMode || null,
    canImport: !!(session?.available && matched),
    unavailableReason: !session?.available
      ? '原会话工作目录不存在'
      : matched ? null : '该目录尚未添加到项目列表',
  };
}

function attachedAgentSessionKeys() {
  return collectAttachedSessionKeys(store.listConversations().map((item) => store.getConversation(item.id)));
}


// ---- inbox 内置监听 ----
function moveToProcessed(fname, status) {
  try {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    if (!fs.existsSync(PROCESSED)) fs.mkdirSync(PROCESSED, { recursive: true });
    fs.renameSync(path.join(INBOX, fname), path.join(PROCESSED, `${stamp}_${status}_${fname}`));
  } catch (e) {}
}

async function handleInboxFile(fname) {
  if (inboxDone.has(fname)) return;
  if (!VALID_EXT.has(path.extname(fname).toLowerCase())) return;
  const full = path.join(INBOX, fname);
  inboxDone.add(fname);
  await new Promise((r) => setTimeout(r, 300));
  let message = '';
  try { message = fs.readFileSync(full, 'utf8').trim(); } catch (e) { return; }
  if (!message) { moveToProcessed(fname, 'empty'); return; }
  const r = await handleMessage(message, 'inbox');
  moveToProcessed(fname, r.status);
}

function startInboxWatch() {
  if (inboxWatcher) return;
  if (!fs.existsSync(INBOX)) fs.mkdirSync(INBOX, { recursive: true });
  // 先处理已有文件
  try { fs.readdirSync(INBOX).forEach((f) => handleInboxFile(f)); } catch (e) {}
  inboxWatcher = fs.watch(INBOX, (event, fname) => {
    if (!fname || fname === 'processed') return;
    const full = path.join(INBOX, fname);
    try { if (fs.existsSync(full) && fs.statSync(full).isFile()) handleInboxFile(fname); } catch (e) {}
  });
  send('inbox:status', { watching: true });
}

function stopInboxWatch() {
  if (inboxWatcher) { inboxWatcher.close(); inboxWatcher = null; }
  send('inbox:status', { watching: false });
}

function syncInboxWatch() {
  const cfg = loadConfig();
  if (cfg.inboxWatch) startInboxWatch();
  else stopInboxWatch();
}

function scheduleMemoryBranchCleanup() {
  const run = async () => {
    try {
      const projects = projectsStore.loadResolvedRegistry().projects || [];
      const result = await require('../lib/memory').cleanupMergedRequirementBranches(projects);
      if (result.removed.length || result.failed.length) {
        audit('memory_branch_cleanup', {
          removed: result.removed.map(({ projectId, branch }) => ({ projectId, branch })),
          failed: result.failed.map(({ projectId, error }) => ({ projectId, error })),
        });
      }
    } catch (error) {
      audit('memory_branch_cleanup_error', { error: error.message });
    }
  };

  setTimeout(run, 10000);
  const timer = setInterval(run, 60 * 60 * 1000);
  if (timer.unref) timer.unref();
}

// ---- IPC ----
// 保留旧 IPC：从 CLI 默认配置中读取 Codex 当前模型。
function readCodexCurrentModel() {
  return readCliDefaults().codex.model;
}

function syncCodexAppProviderConfig(config = loadConfig()) {
  const configuredModels = config.modelCatalog?.codex?.models || [];
  const selectedModel = config.defaultEngine === 'codex'
    ? config.defaultModel
    : configuredModels.find((model) => model?.provider && model?.target)?.value;
  const runtime = resolveModelRuntime(config, 'codex', selectedModel || null);
  if (!runtime.provider) return { ok: false, reason: 'missing-provider' };
  return syncCodexProviderConfig(
    runtime.provider,
    getProviderApiKey(runtime.provider.id, safeStorage),
  );
}

ipcMain.handle('window:toggleMaximize', (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});
ipcMain.handle('config:get', () => loadConfig());
ipcMain.handle('joycode:syncModels', async () => {
  try {
    requireEngineAvailable('joycode');
    const discovered = await require('../lib/joycode-config').loadJoycodeConfig();
    const currentConfig = loadConfig();
    const joycodeConfig = {
      ...discovered,
      model: discovered.model || currentConfig.joycodeConfig?.model || '',
      model_reasoning_effort: discovered.model_reasoning_effort || currentConfig.joycodeConfig?.model_reasoning_effort || '',
    };
    const config = saveConfig({ ...currentConfig, joycodeConfig });
    return { ok: true, config };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});
ipcMain.on('queue:load', (event) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    event.returnValue = { ok: false, data: {}, error: '无效的队列读取请求' };
    return;
  }
  const queue = reconcileQueue(pendingMessageQueue.load(), (convId) => store.getConversation(convId));
  pendingMessageQueue.save(queue);
  event.returnValue = { ok: true, data: queue };
});
ipcMain.on('queue:save', (event, queue) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    event.returnValue = { ok: false, error: '无效的队列保存请求' };
    return;
  }
  try {
    pendingMessageQueue.save(queue);
    event.returnValue = { ok: true };
  } catch (error) {
    event.returnValue = { ok: false, error: error.message };
  }
});
ipcMain.on('composerDrafts:load', (event) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    event.returnValue = { ok: false, data: {}, error: '无效的输入草稿读取请求' };
    return;
  }
  event.returnValue = { ok: true, data: composerDrafts.load() };
});
ipcMain.on('composerDrafts:save', (event, drafts) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    event.returnValue = { ok: false, error: '无效的输入草稿保存请求' };
    return;
  }
  try {
    composerDrafts.save(drafts);
    event.returnValue = { ok: true };
  } catch (error) {
    event.returnValue = { ok: false, error: error.message };
  }
});
ipcMain.handle('providerSecrets:status', (e, providerIds) => getProviderSecretStatus(providerIds));
ipcMain.handle('providerSecrets:set', (e, providerId, apiKey) => setProviderApiKey(providerId, apiKey, safeStorage));
ipcMain.handle('jdGateway:syncModels', async () => {
  try {
    const entries = await fetchAuthorizedModels((url, options) => browserController.fetchJd(url, options));
    const managed = buildManagedCatalog(entries);
    const current = loadConfig();
    const nextProviderIds = new Set(managed.providers.map((provider) => provider.id));
    for (const provider of current.modelProviders || []) {
      if (provider.source === JD_GATEWAY_SOURCE && !nextProviderIds.has(provider.id)) {
        setProviderApiKey(provider.id, '', safeStorage);
      }
    }
    for (const [providerId, apiKey] of Object.entries(managed.secrets)) {
      setProviderApiKey(providerId, apiKey, safeStorage);
    }
    const patch = mergeManagedCatalog(current, managed);
    const config = saveConfig({ ...current, ...patch });
    try {
      syncCodexAppProviderConfig(config);
    } catch (error) {
      console.warn(`[codex-provider] 全局配置同步失败：${error.message}`);
    }
    return {
      ok: true,
      config,
      summary: config.jdGateway,
      unsupported: managed.unsupported,
    };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});
ipcMain.handle('joycodeGateway:syncModels', async () => {
  try {
    extractLogin(readJoyCodeState({ force: true }));
    const discovered = await require('../lib/joycode-config').loadJoycodeConfig();
    const managed = await buildJoyCodeGatewayCatalog({ models: discovered.official_models, skipCliFetch: true });
    if (!managed.available) throw new Error('未获取到 JoyCode 模型，请检查登录状态、模型权限或网络后重试。');
    const current = loadConfig();
    const joycodeConfig = {
      ...discovered,
      model: discovered.model || current.joycodeConfig?.model || '',
      model_reasoning_effort: discovered.model_reasoning_effort || current.joycodeConfig?.model_reasoning_effort || '',
    };
    const patch = mergeJoyCodeGatewayCatalog({ ...current, joycodeConfig }, managed);
    const config = saveConfig({ ...current, ...patch });
    try {
      syncCodexAppProviderConfig(config);
    } catch (error) {
      console.warn(`[joycode-gateway] 全局配置同步失败：${error.message}`);
    }
    let terminalCatalogUpdated = false;
    let terminalCatalogError = '';
    try {
      terminalCatalogUpdated = await joycodeTerminal.syncTerminalCatalog(discovered.official_models);
    } catch (error) {
      terminalCatalogError = `应用内模型已同步，但终端模型列表刷新失败：${error.message}`;
    }
    return {
      ok: true,
      config,
      summary: config.joycodeGateway,
      terminalCatalogUpdated,
      terminalCatalogError,
    };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});
ipcMain.handle('joycodeGateway:login', async () => {
  try {
    await loginJoyCodeGateway();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});
ipcMain.handle('joycodeGateway:loginStatus', async () => {
  try {
    extractLogin(readJoyCodeState({ force: true }));
    return { ok: true, loggedIn: true };
  } catch (error) {
    // 登录态缺失、auth.json 不完整或读取失败都按「未登录」处理，让初始化继续打开登录页。
    if (error?.code === JOYCODE_AUTH_ERROR.CODE || error?.statusCode === 401 || error?.statusCode === 503) {
      return { ok: true, loggedIn: false };
    }
    return { ok: false, loggedIn: false, error: error.message };
  }
});
ipcMain.handle('joycodeGateway:authPathInfo', () => joyCodeAuthPathInfo());
ipcMain.handle('joycodeGateway:terminalStatus', async () => {
  try {
    return { ok: true, status: await joycodeTerminal.terminalStatus() };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});
ipcMain.handle('joycodeGateway:terminalAction', async (event, action) => {
  try {
    if (action === JOYCODE_TERMINAL_ACTION.SETUP) extractLogin(readJoyCodeState({ force: true }));
    const options = action === JOYCODE_TERMINAL_ACTION.SETUP
      ? { models: (await require('../lib/joycode-config').loadJoycodeConfig()).official_models.map((model) => model.model) }
      : {};
    return { ok: true, ...await joycodeTerminal.terminalAction(action, options) };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});
ipcMain.handle('runtime:status', (event, runtimeIds) => runtimeSetup.checkRuntimes(runtimeIds, runtimeSetupOptions));
ipcMain.handle('runtime:checkUpdates', (event, runtimeIds) => runtimeSetup.checkRuntimeUpdates(runtimeIds, runtimeSetupOptions));
ipcMain.handle('runtime:install', (event, runtimeIds) => withCacheOperation(() => runtimeSetup.installRuntimes(runtimeIds, (progress) => {
  event.sender.send('runtime:install-progress', progress);
}, runtimeSetupOptions)));
const runtimeUpdates = new Map();
ipcMain.handle('runtime:update', async (event, runtimeIds, operationId) => {
  const key = `${event.sender.id}:${operationId}`;
  if (runtimeUpdates.has(key)) return { ok: false, error: '该更新任务正在进行中' };
  const controller = new AbortController();
  runtimeUpdates.set(key, controller);
  const cancel = () => controller.abort();
  event.sender.once('destroyed', cancel);
  try {
    return await runtimeSetup.updateRuntimes(runtimeIds, (progress) => {
      if (!event.sender.isDestroyed()) event.sender.send('runtime:install-progress', { ...progress, operationId });
    }, { ...runtimeSetupOptions, signal: controller.signal });
  } finally {
    event.sender.removeListener('destroyed', cancel);
    runtimeUpdates.delete(key);
  }
});
ipcMain.handle('runtime:cancel-update', (event, operationId) => {
  runtimeUpdates.get(`${event.sender.id}:${operationId}`)?.abort();
  return { ok: true };
});
ipcMain.handle('headroom:status', () => headroom.getStatus(loadConfig().headroom));
ipcMain.handle('headroom:install', async (event) => {
  try {
    await withCacheOperation(() => headroom.install(loadConfig().headroom, (progress) => event.sender.send('headroom:progress', progress)));
    if (loadConfig().headroom.enabled) await headroom.configure(loadConfig().headroom);
    return { ok: true, status: await headroom.getStatus(loadConfig().headroom) };
  } catch (error) {
    return { ok: false, error: error.message, status: await headroom.getStatus(loadConfig().headroom) };
  }
});
ipcMain.handle('headroom:checkUpdate', async () => {
  try {
    return { ok: true, ...(await headroom.checkUpdate()) };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});
ipcMain.handle('headroom:update', async (event) => {
  try {
    const latest = await headroom.latestVersion();
    await withCacheOperation(() => headroom.update(loadConfig().headroom, (progress) => event.sender.send('headroom:progress', progress), { version: latest }));
    if (loadConfig().headroom.enabled) await headroom.configure(loadConfig().headroom);
    return { ok: true, version: latest, status: await headroom.getStatus(loadConfig().headroom) };
  } catch (error) {
    return { ok: false, error: error.message, status: await headroom.getStatus(loadConfig().headroom) };
  }
});
ipcMain.handle('headroom:setEnabled', async (event, enabled) => {
  const current = loadConfig();
  const cfg = saveConfig({ ...current, headroom: { ...current.headroom, enabled: !!enabled } });
  try {
    if (enabled) {
      await withCacheOperation(() => headroom.install(cfg.headroom, (progress) => event.sender.send('headroom:progress', progress)));
      await headroom.configure(cfg.headroom);
    } else {
      await headroom.stopAll();
    }
    return { ok: true, config: cfg, status: await headroom.getStatus(cfg.headroom) };
  } catch (error) {
    return { ok: false, error: error.message, config: cfg, status: await headroom.getStatus(cfg.headroom) };
  }
});
ipcMain.handle('metrics:get', (e, periodDays) => require('../lib/metrics').getMetrics(periodDays));
ipcMain.handle('codex:currentModel', () => readCodexCurrentModel());
ipcMain.handle('cli:defaults', () => readCliDefaults());
ipcMain.handle('config:set', async (e, patch) => {
  if (patch.defaultEngine) requireEngineAvailable(patch.defaultEngine);
  const cfg = saveConfig({ ...loadConfig(), ...patch });
  if (Object.prototype.hasOwnProperty.call(patch, 'joycodeAuthPath')) setJoyCodeAuthPath(cfg.joycodeAuthPath);
  if (patch.shortcuts) syncShowAppShortcut(cfg);
  // 并发数变了要重建调度器（仅在空闲时安全，这里简单重建）
  if (patch.concurrent) getScheduler().setConcurrency(cfg.concurrent);
  if (Object.prototype.hasOwnProperty.call(patch, 'showNotch') && notchController) notchController.setEnabled(cfg.showNotch !== false);
  syncInboxWatch();
 if (patch.headroom) {
  try { await headroom.configure(cfg.headroom); } catch (error) { console.warn(`[headroom] 配置应用失败：${error.message}`); }
 }
 if (patch.joyAnywhere) await getJoyAnywhereBridge().applyConfig(cfg.joyAnywhere);
 if (patch.computerUse) {
   setComputerUseMcpAuthorized(cfg.computerUse?.enabled === true);
   if (cfg.computerUse?.enabled === false || Array.isArray(patch.computerUse.allowedApps)) computerUseService.revokeSessionGrants();
 }
 return cfg;
});
ipcMain.handle('computerUse:status', () => computerUseService.getStatus());
ipcMain.handle('computerUse:listApps', () => computerUseService.listApps({ refresh: true }));
ipcMain.handle('computerUse:requestPermissions', async () => {
  const result = await computerUseService.requestPermissions();
  if (!result.permissions.accessibility) {
    shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility').catch(() => {});
  }
  if (!result.permissions.screenRecording) {
    shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture').catch(() => {});
  }
  return result;
});
ipcMain.handle('computerUse:openPermissions', async (event, kind) => {
  const target = kind === 'screenRecording'
    ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
    : 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';
  await shell.openExternal(target);
  return { ok: true };
});
// 斜杠命令 id 只允许小写字母/连字符，避免把任意字符串写进消息元数据。
function normalizeSlashCommandId(value) {
  const id = String(value || '').trim().toLowerCase();
  return /^[a-z-]+$/.test(id) ? id : null;
}

ipcMain.handle('msg:send', (e, payload) => {
  // 兼容旧签名(纯字符串)与新签名({message, convId, attachments, orchestrate, computerUse})
  if (typeof payload === 'string') return handleMessage(payload, 'chat');
  const { message, convId, attachments, orchestrate, editorContext, replyContext, pendingQueueId, computerUse, slashCommand } = payload || {};
  return handleMessage(message, 'chat', convId || null, attachments || [], null, {
    orchestrate: !!orchestrate,
    editorContext,
    replyContext,
    pendingQueueId: pendingQueueId || null,
    computerUse: computerUse === true,
    slashCommand: normalizeSlashCommandId(slashCommand),
  });
});
ipcMain.handle('msg:abortGlobalRouting', (e, pendingQueueId) => {
  const controller = globalRouting.get(pendingQueueId);
  if (!controller || controller.signal.aborted) return false;
  controller.abort();
  return true;
});
ipcMain.handle('global:confirmDispatch', async (e, payload) => {
  const { originConversationId, message, projectId, taskType, isWrite, dispatchMeta, confirmationMessageId } = payload || {};
  const entryConversation = store.getConversation(originConversationId);
  if (!entryConversation?.globalEntry) throw new Error('全局助理会话不存在');
  // projectId 为空 = 用户选择“不进入项目，直接处理”：在全局助理自己的会话里用通用工作区执行。
  if (!projectId) {
    if (!String(message || '').trim()) throw new Error('缺少要处理的内容');
    const messages = entryConversation.messages || [];
    const cardIndex = messages.findIndex((item) => item.id === confirmationMessageId);
    const requestMessage = (cardIndex >= 0 ? messages.slice(0, cardIndex) : messages)
      .slice().reverse()
      .find((item) => item.role === 'user' && item.text === message) || null;
    if (confirmationMessageId) {
      store.updateMessage(originConversationId, confirmationMessageId, {
        status: 'executed',
        assistantData: { resolved: true, general: true },
      });
    }
    return handleMessage(message, 'chat', originConversationId, [], null, {
      fromGlobalEntry: true,
      skipUserMessage: true,
      requestMessageId: requestMessage?.id || null,
      existingAttachments: Array.isArray(requestMessage?.attachments) ? requestMessage.attachments : [],
      globalAssistantKind: ASSISTANT_KIND.REPLY,
      // 用户已明确“不进入项目”，直接走通用工作区，不再路由一次去猜项目。
      globalRouteDecision: { intent: 'task', projectId: null, project: null, taskType: 'query', isWrite: false },
    });
  }
  const { loadProjects } = require('../lib/router');
  const project = loadProjects().find((item) => item.id === projectId && !item.selfDev);
  if (!project) throw new Error(`项目不存在：${projectId}`);
  if (confirmationMessageId) {
    store.updateMessage(originConversationId, confirmationMessageId, {
      status: 'executed',
      assistantData: { resolved: true, projectId, projectName: project.name || project.id },
    });
  }
  return dispatchFromGlobal(entryConversation, message, 'chat', {
    intent: 'task',
    project,
    projectId: project.id,
    taskType: taskType || 'code',
    taskDescription: message,
    originalRequest: message,
    isWrite: isWrite !== false,
    confidence: 1,
  }, [], null, {}, { skipUserMessage: true, dispatchMeta: dispatchMeta || null });
});
ipcMain.handle('route:confirm', (e, payload) => {
  const { message, convId, replyToMessageId, fromProjectId, toProjectId, taskType, isWrite } = payload || {};
  if (!convId || !toProjectId) throw new Error('缺少路由确认参数');
  const conversation = store.getConversation(convId);
  if (!conversation) throw new Error('会话不存在');
  if (conversation.originConversationId && !conversation.initialProjectId) {
    pinConversationToProject(conversation, toProjectId, resolveProjectWorkdir);
    store.saveConversation(conversation);
  }
  const routeMessage = replyToMessageId
    ? (conversation.messages || []).find((item) => item.id === replyToMessageId && item.role === 'agent')
    : null;
  const routeMessageIndex = routeMessage ? conversation.messages.indexOf(routeMessage) : -1;
  const requestMessage = routeMessage && routeMessage.requestMessageId
    ? (conversation.messages || []).find((item) => item.id === routeMessage.requestMessageId)
    : (routeMessageIndex >= 0 ? [...conversation.messages.slice(0, routeMessageIndex)].reverse().find((item) => item.role === 'user') : null);
  const originalMessage = (requestMessage && requestMessage.text) || message;
  if (!originalMessage) throw new Error('找不到路由确认对应的原始需求');
  if (fromProjectId && fromProjectId !== toProjectId) {
    recordRouteCorrection(originalMessage, toProjectId, fromProjectId);
  }
  audit('route_confirmed', {
    message: originalMessage,
    fromProjectId: fromProjectId || null,
    toProjectId,
    corrected: !!fromProjectId && fromProjectId !== toProjectId,
  });
  return handleMessage(originalMessage, 'chat', convId, [], null, {
    confirmedProjectId: toProjectId,
    confirmedTaskType: taskType,
    confirmedIsWrite: isWrite,
    skipUserMessage: true,
    requestMessageId: requestMessage && requestMessage.id,
    existingAttachments: (requestMessage && requestMessage.attachments) || [],
    routeConfirmation: { replyToMessageId: routeMessage && routeMessage.id, projectId: toProjectId },
  });
});
async function steerConversation(payload) {
  const { taskId, convId, message, attachments = [], editorContext, deliveryMode, source = 'chat', remoteDeliveryId = null } = payload || {};
  const control = running.get(taskId);
  if (!control || control.convId !== convId || typeof control.steer !== 'function') return { ok: false };
  const mode = normalizeDeliveryMode(deliveryMode === undefined ? 'steer' : deliveryMode);
  if (mode === DELIVERY_MODE.QUEUE) return { ok: false, error: '排队消息不能追加到当前任务' };
  try {
    const steer = control.steer;
    control.steerChain = control.steerChain.catch(() => {}).then(async () => {
      const currentConversation = store.getConversation(convId);
      const immediateMessage = buildImmediateMessage({
        deliveryMode: mode,
        message,
        activeTask: currentConversation && currentConversation.activeTask,
      });
      const attachmentHint = attachments.length ? `\n\n附件：\n${attachments.map((file) => `- ${file}`).join('\n')}` : '';
      await steer(appendEditorContext(immediateMessage + attachmentHint, editorContext));
      try {
        const userMsg = store.appendMessage(convId, {
          role: 'user', text: message, attachments: [],
          editorContext: editorContext?.selectedText ? editorContext : null,
          source, remoteDeliveryId,
        });
        const copied = store.copyAttachments(convId, userMsg.id, attachments);
        if (copied.length) store.updateMessage(convId, userMsg.id, { attachments: copied });
        const updatedConversation = store.getConversation(convId);
        if (updatedConversation) {
          store.setActiveTask(convId, continueTask(updatedConversation.activeTask, {
            id: updatedConversation.activeTask && updatedConversation.activeTask.id
              ? updatedConversation.activeTask.id
              : store.genId('t'),
            requestMessageId: userMsg.id,
            rawRequest: message,
            projectId: control.activeProjectId || null,
            kind: mode,
          }));
        }
        store.moveMessageToEnd(convId, control.msgId);
        const detail = {
          kind: 'think',
          label: mode === DELIVERY_MODE.BATCH ? '已加入当前批次，保留全部任务继续执行' : '已收到补充内容，继续当前任务',
        };
        store.appendStage(convId, control.msgId, 'activity', detail);
        send('task:stage', { id: taskId, convId, msgId: control.msgId, stage: 'activity', detail });
      } catch (error) {
        console.error('即时消息已送达引擎，但本地记录失败:', error.message);
      }
    });
    await control.steerChain;
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

ipcMain.handle('msg:steer', (e, payload) => steerConversation(payload));

async function deliverJoyAnywhereMessage({ convId, text, clientMsgId, permissionPolicy, recoveryMode, requestMessageId }) {
  if (permissionPolicy === 'read_only') return { ok: false, error: '初版暂不支持覆盖会话权限，请使用“继承会话权限”' };
  const active = [...running.entries()].find(([, control]) => control.convId === convId && typeof control.steer === 'function');
  if (active) {
    return steerConversation({
      taskId: active[0],
      convId,
      message: text,
      attachments: [],
      deliveryMode: DELIVERY_MODE.BATCH,
      source: 'joyanywhere',
      remoteDeliveryId: clientMsgId,
    });
  }
  const result = await handleMessage(text, 'joyanywhere', convId, [], null, recoveryMode ? {
    skipUserMessage: true,
    requestMessageId,
  } : { remoteDeliveryId: clientMsgId });
  if (['dispatch_error', 'route_error'].includes(result?.status)) return { ok: false, error: result.reason || '任务执行失败' };
  return { ok: true, result };
}

function getJoyAnywhereBridge() {
  if (joyAnywhereBridge) return joyAnywhereBridge;
  joyAnywhereBridge = createJoyAnywhereBridge({
    getConfig: loadConfig,
    getConversation: store.getConversation,
    listConversations: store.listConversations,
    saveConversation: store.saveConversation,
    resolveWorkdir: (convId) => resolveConvWorkdir(convId).cwd,
    deliverMessage: deliverJoyAnywhereMessage,
    inspectDelivery: ({ convId, targetConvId, clientMsgId }) => inspectDeliveryRecovery(
      store.getConversation(targetConvId || convId),
      clientMsgId,
    ),
    globalConversationId: () => getGlobalConversation().id,
    audit,
    onStatus: (status) => send('joyanywhere:status', status),
  });
  return joyAnywhereBridge;
}

ipcMain.handle('joyanywhere:status', () => getJoyAnywhereBridge().getStatus());
ipcMain.handle('joyanywhere:refresh', () => getJoyAnywhereBridge().refresh());
ipcMain.handle('joyanywhere:install', async (event) => {
  await withCacheOperation(() => installJoyAnywherePackages((progress) => {
    if (!event.sender.isDestroyed()) event.sender.send('joyanywhere:install-progress', progress);
  }));
  return getJoyAnywhereBridge().refresh();
});
ipcMain.handle('env:info', () => ({ pathFixed: pathInfo.fixed, fallback: !!pathInfo.fallback, version: app.getVersion(), commit: (updater.readBuiltCommit() || '').slice(0, 7) }));
registerFileIpc({ app, clipboard, dialog, getMainWindow: () => mainWindow, ipcMain, nativeImage, shell, store });

// Markdown 文档读写 + 渲染进程就绪握手（就绪后再把启动时排队的 .md 推过去）
registerMarkdownIpc({ ipcMain, dialog, getMainWindow: () => mainWindow });
ipcMain.handle('markdown:ready', (event) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return { ok: false };
  markdownRendererReady = true;
  flushMarkdownFiles();
  return { ok: true };
});

let cacheOperations = 0;
const { createCacheManager } = require('../lib/cache');
const { BROWSER_PARTITION, JD_AUTH_PARTITION } = require('./browser/jd-auth');
const cacheManager = createCacheManager({
  userDataDir: app.getPath('userData'),
  browserSessions: () => [session.defaultSession, session.fromPartition(BROWSER_PARTITION), session.fromPartition(JD_AUTH_PARTITION)],
  isBusy: () => running.size > 0 || cacheOperations > 0 || runtimeUpdates.size > 0,
});
ipcMain.handle('cache:scan', async () => {
  try { return { ok: true, ...await cacheManager.scan() }; }
  catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('cache:clear', async (event, categories) => {
  try { return await cacheManager.clear(categories); }
  catch (error) { return { ok: false, error: error.message }; }
});
async function withCacheOperation(operation) {
  cacheOperations += 1;
  try { return await operation(); }
  finally { cacheOperations -= 1; }
}

// ---- 会话工作区：Git、文件编辑与外部应用打开 ----
const workspaceIpc = registerWorkspaceIpc({
  ipcMain,
  shell,
  resolveConvWorkdir,
  resolveConvRepositories,
  resolveProjectWorkdir,
  getScheduler,
  generateCommitMessage: async (id, cwd) => {
    const conversation = store.getConversation(id) || {};
    const config = loadConfig();
    return generateCommitMessage(cwd, {
      callEngine,
      engine: conversation.engine || config.defaultEngine,
      model: conversation.model || null,
      effort: normalizeReasoningEffort(conversation.engine || config.defaultEngine, conversation.effort),
    });
  },
});

function requirementUsage(record, includeWorkspace = true) {
  const conversations = store.listConversations().filter((item) => item.requirementId === record.id);
  const ids = new Set(conversations.map((item) => item.id));
  const tasks = [...running.values()].filter((task) => ids.has(task.convId));
  const queue = pendingMessageQueue.load();
  const waiting = conversations.some((item) => queue[item.id]?.length);
  const executing = tasks.some((task) => task.activeWorkdir) || !!scheduler?.status().busyDirs.includes(record.cwd);
  const taskBusy = tasks.length > 0 || [...compactingConversations].some((id) => ids.has(id));
  const active = executing || taskBusy || includeWorkspace && workspaceIpc.inUse(ids);
  return { conversations, executing, waiting: waiting || tasks.length > 0 && !executing, active, taskBusy,
    inUse: active || waiting };
}

function requirementProject(id) {
  const project = require('../lib/router').loadProjects().find((item) => item.id === id && !item.selfDev);
  if (!project) throw new Error('项目不存在');
  return { ...project, name: projectsStore.chineseName(project) };
}

function requirementProjectIds(projectId, projectIds) {
  return [...new Set([projectId, ...(Array.isArray(projectIds) ? projectIds : [])].filter(Boolean))].map((id) => requirementProject(id).id);
}

function requirementProjectContext(record) {
  const projects = (record.projectIds || [record.projectId]).map(requirementProject);
  return { ...projects[0], relatedProjects: projects };
}

function assertRequirementLinkableConversation(id) {
  if (!id) return null;
  const conv = store.getConversation(id);
  if (!conv) throw new Error('要关联的会话不存在');
  if (conv.requirementId) throw new Error('该会话已关联需求');
  if (conv.selfDev || conv.globalEntry) throw new Error('该会话不能关联需求');
  const runningTask = [...running.values()].some((task) => task.convId === id);
  if (runningTask || pendingMessageQueue.load()[id]?.length || compactingConversations.has(id)) {
    throw new Error('会话正在执行或等待执行，请结束后再关联需求');
  }
  return conv;
}

function bindConversationToRequirement(id, record) {
  const conv = assertRequirementLinkableConversation(id);
  if (!conv) return null;
  const project = requirementProject(record.projectId);
  const discussionOnly = !record.ready;
  conv.initialProjectId = record.projectId;
  conv.initialWorkspace = WORKSPACE_MODE.AUTO;
  conv.initialWorkdir = discussionOnly ? project.path : verifyWorkspace(record, record.cwd).cwd;
  conv.requirementId = record.id;
  conv.requirementContext = record.boardTask?.context || null;
  conv.discussionOnly = discussionOnly;
  conv.alias = record.title;
  if (conv.projectSessions) delete conv.projectSessions[record.projectId];
  store.saveConversation(conv);
  return conv;
}

function activateRequirementConversations(record) {
  const activatedConversationIds = [];
  for (const conv of store.listConversations().filter((item) => item.requirementId === record.id && item.discussionOnly)) {
    conv.discussionOnly = false;
    conv.initialWorkspace = WORKSPACE_MODE.AUTO;
    conv.initialWorkdir = record.cwd;
    if (conv.projectSessions) delete conv.projectSessions[record.projectId];
    store.saveConversation(conv);
    activatedConversationIds.push(conv.id);
  }
  return activatedConversationIds;
}

function assertRequirementConversationIdle(id, allowOpenWorkspace = false) {
  const conv = store.getConversation(id);
  if (!conv?.requirementId) return;
  const record = requirements.list(conv.initialProjectId).find((item) => item.id === conv.requirementId);
  if (!record) return;
  if (requirementUsage(record, !allowOpenWorkspace).inUse) throw new Error('需求仍在使用，请先结束任务并关闭终端和编辑器');
}

function assertConversationDeletable(id) {
  const queued = pendingMessageQueue.load()[id]?.length;
  if ([...running.values()].some((task) => task.convId === id) || queued || compactingConversations.has(id)) {
    throw new Error('会话仍在使用，请先结束任务或清空排队消息');
  }
}

ipcMain.handle('requirements:list', async (_, projectId) => {
  const records = requirements.list(projectId ? requirementProject(projectId).id : undefined);
  return Promise.all(records.map(async (record) => {
    const { conversations, executing, waiting, active, taskBusy } = requirementUsage(record);
    let clean = null;
    let error = '';
    if (record.ready && !record.archived) {
      try {
        verifyWorkspace(record, record.cwd);
        const entries = record.workspaces?.length ? record.workspaces : [record];
        clean = (await Promise.all(entries.map((item) => require('../lib/git-info').isClean(item.cwd)))).every(Boolean);
      } catch (failure) { error = failure.message; }
    }
    const workspaces = error ? workspacesOf(record).map(item => ({ ...item, currentBranch: checkedOutBranch(item) })) : record.workspaces;
    return { ...record, workspaces, conversations, executing, waiting, branchBusy: active, bindBusy: taskBusy, clean, error };
  }));
});
ipcMain.handle('requirements:create', (_, projectId, title, type, conversationId, projectIds) => {
  assertRequirementLinkableConversation(conversationId);
  const record = requirements.create(requirementProject(projectId).id, title, type, requirementProjectIds(projectId, projectIds));
  bindConversationToRequirement(conversationId, record);
  return record;
});
ipcMain.handle('requirements:createFromTask', async (_, projectId, task, title, conversationId, projectIds) => {
  assertRequirementLinkableConversation(conversationId);
  const { normalizeBoardRequirement } = await import('../lib/task-board-requirement.mjs');
  const record = requirements.upsertFromBoard(requirementProject(projectId).id, normalizeBoardRequirement(task), title, requirementProjectIds(projectId, projectIds));
  bindConversationToRequirement(conversationId, record);
  return record;
});
ipcMain.handle('requirements:updateProjects', (_, projectId, id, projectIds) => {
  const previous = requirements.get(requirementProject(projectId).id, id);
  return syncRequirementOverview(requirements.updateProjects(projectId, id, requirementProjectIds(projectId, projectIds)), previous.projectIds);
});
ipcMain.handle('requirements:repositories', (_, projectId) => {
  const projects = [...new Set((Array.isArray(projectId) ? projectId : [projectId]).filter(Boolean))].map(requirementProject);
  if (!projects.length) throw new Error('请至少选择一个关联项目');
  return requirements.repositories({ ...projects[0], relatedProjects: projects });
});
async function syncRequirementOverview(operation, previousProjectIds) {
  const record = await operation;
  const warnings = [];
  for (const projectId of new Set([...(previousProjectIds || []), ...(record.projectIds || [record.projectId])])) {
    try { requirements.overview(projectId); }
    catch (error) { warnings.push(error.message); }
  }
  return warnings.length ? { ...record, overviewWarning: `需求状态已保存，但项目总览未同步：${warnings.join('；')}` } : record;
}
function resetRequirementProjectSessions(projectId, requirementId) {
  for (const summary of store.listConversations().filter((item) => item.requirementId === requirementId)) {
    const conv = store.getConversation(summary.id);
    if (!conv?.projectSessions?.[projectId]) continue;
    delete conv.projectSessions[projectId];
    store.saveConversation(conv);
  }
}
ipcMain.handle('requirements:start', async (event, projectId, id, branch, mode, repoPath) => {
  const previous = requirements.get(requirementProject(projectId).id, id);
  if (!previous.ready && requirementUsage(previous, false).inUse) throw new Error('需求会话正在执行或等待执行，请结束后再开始开发');
  const record = await syncRequirementOverview(requirements.start(requirementProjectContext(previous), id, branch, mode, repoPath, {
    onProgress: (progress) => { if (event?.sender && !event.sender.isDestroyed()) event.sender.send('requirements:setupProgress', progress); },
  }));
  const activatedConversationIds = previous.ready ? [] : activateRequirementConversations(record);
  return { ...record, activatedConversationIds };
});
ipcMain.handle('requirements:archive', (_, projectId, id, archived) => syncRequirementOverview(requirements.archive(projectId, id, archived, (record) => requirementUsage(record).inUse)));
ipcMain.handle('requirements:release', (_, projectId, id) => syncRequirementOverview(requirements.release(projectId, id, (record) => requirementUsage(record).inUse)));
ipcMain.handle('requirements:delete', (event, projectId, id) => syncRequirementOverview((async () => {
  const record = requirements.get(requirementProject(projectId).id, id);
  const { conversations, inUse } = requirementUsage(record);
  if (inUse) throw new Error('需求仍在使用，请先结束任务并关闭终端和编辑器');
  await requirements.deleteRecord(record.projectId, record.id, (current) => requirementUsage(current).inUse);
  for (const conversation of conversations) {
    workspaceIpc.stopTerminal(event.sender, conversation.id);
    await getJoyAnywhereBridge().endConversation(conversation.id);
  }
  const deletedConversationIds = conversations.map((item) => item.id);
  store.deleteConversations(deletedConversationIds);
  return { ...record, deletedConversationIds };
})()));
ipcMain.handle('requirements:removeRepository', (_, projectId, id, repoPath) => syncRequirementOverview(requirements.removeRepository(projectId, id, repoPath, (record) => requirementUsage(record).inUse)));
ipcMain.handle('requirements:branches', (_, projectId, id, cwd) => requirements.listBranches(projectId, id, cwd));
ipcMain.handle('requirements:bindCurrentBranch', async (_, projectId, id, cwd, branch) => {
  const record = await syncRequirementOverview(requirements.bindCurrentBranch(projectId, id, cwd, branch, (item) => requirementUsage(item).taskBusy));
  resetRequirementProjectSessions(projectId, id);
  return record;
});
ipcMain.handle('requirements:switchBranch', async (_, projectId, id, cwd, branch) => {
  const record = await syncRequirementOverview(requirements.switchBranch(projectId, id, cwd, branch, (item) => requirementUsage(item).active));
  resetRequirementProjectSessions(projectId, id);
  return record;
});
ipcMain.handle('requirements:createIteration', async (_, projectId, id, branch) => {
  const result = await requirements.createIterationBranch(projectId, id, branch, (item) => requirementUsage(item).active);
  const synced = await syncRequirementOverview(Promise.resolve(result.record));
  if (result.switched.length) resetRequirementProjectSessions(projectId, id);
  return { ...synced, switched: result.switched, skipped: result.skipped, failed: result.failed };
});
ipcMain.handle('requirements:open', (_, projectId, id) => {
  const record = requirements.get(requirementProject(projectId).id, id);
  return workspaceIpc.openVscode(requirements.vscode(record.projectId, record.id));
});
ipcMain.handle('requirements:openOverview', async (_, projectId) => {
  const overview = requirements.overview(requirementProject(projectId).id, true);
  if (!overview.folders.length) return { ok: false, error: '当前没有可打开的开发工作区，请先开始开发或修复异常目录' };
  return { ...await workspaceIpc.openVscode(overview.path), unavailable: overview.unavailable };
});

// ---- 会话 CRUD / 打断 / 选文件 ----
// 搜索除了项目 id 还要能按项目中文名命中，所以把 id→中文名映射一起传给 store。
ipcMain.handle('conv:list', (e, query) => {
  let projectNames = {};
  try {
    const { projects } = require('../lib/projects-store').listProjects();
    projectNames = Object.fromEntries(projects.map((project) => [project.id, project.name]));
  } catch (_) {}
  return store.listConversations(query, { projectNames });
});
ipcMain.handle('app:capabilities', () => capabilities);
ipcMain.handle('conv:get', (e, id) => store.getConversation(id));
ipcMain.handle('externalSessions:list', () => {
  try {
    return { ok: true, sessions: listExternalSessions({ excludedSessionKeys: attachedAgentSessionKeys() }).map(externalSessionView) };
  } catch (error) {
    return { ok: false, error: `读取本机会话失败：${error.message}`, sessions: [] };
  }
});
ipcMain.handle('externalSessions:inspect', (e, payload) => {
  const parsed = parseResumeInput(payload?.input, {
    engine: payload?.engine,
    cwd: payload?.cwd,
  });
  if (!parsed.ok) return parsed;
  const session = findExternalSession(parsed.engine, parsed.sessionId);
  if (!session) return { ok: false, error: '本机未找到对应 Session，请确认使用的是本机 Codex 或 Claude Code 会话' };
  if (parsed.cwd && path.resolve(parsed.cwd) !== path.resolve(session.cwd)) {
    return { ok: false, error: `命令目录与 Session 原目录不一致：${session.cwd}` };
  }
  return { ok: true, session: externalSessionView(session) };
});
ipcMain.handle('externalSessions:import', (e, payload) => {
  const engine = payload?.engine;
  requireEngineAvailable(engine);
  const sessionId = String(payload?.sessionId || '').trim();
  const session = findExternalSession(engine, sessionId);
  if (!session) return { ok: false, error: '本机未找到对应 Session' };
  if (!session.available) return { ok: false, error: `原会话工作目录不存在：${session.cwd}` };
  const matched = matchExternalSessionProject(session.cwd);
  if (!matched) return { ok: false, error: '原会话目录尚未添加到项目列表，请先添加项目' };
  if (payload?.projectId && payload.projectId !== matched.project.id) {
    return { ok: false, error: '所选项目与 Session 原工作目录不一致' };
  }

  for (const item of store.listConversations()) {
    const existing = store.getConversation(item.id);
    const alreadyAttached = Object.values(existing?.projectSessions || {}).some((projectSession) => (
      projectSession?.sessionId === sessionId && (projectSession.engine || 'claude') === engine
    ));
    if (alreadyAttached || (existing?.importedSession?.engine === engine && existing.importedSession.sessionId === sessionId)) {
      return { ok: true, conversation: existing, reused: true };
    }
  }

  const cfg = loadConfig();
  const permissionMode = normalizePermissionMode(
    session.permissionMode,
    normalizePermissionMode(cfg.defaultPermissionMode),
  );
  const conversation = store.createConversation(session.title, {
    engine,
    model: session.model || (engine === 'claude' ? cfg.defaultModel : null),
    effort: normalizeReasoningEffort(engine, session.effort || cfg.defaultEffort),
    permissionMode,
    initialProjectId: matched.project.id,
    initialWorkspace: matched.workspaceMode,
    initialWorkdir: session.cwd,
    importedSession: {
      engine,
      sessionId,
      source: session.source || engine,
      importedAt: Date.now(),
      originalUpdatedAt: session.updatedAt || null,
    },
  });
  store.updateProjectSession(
    conversation.id,
    matched.project.id,
    sessionId,
    session.cwd,
    engine,
    isCodexProtocolEngine(engine) ? session.sandbox : null,
    isCodexProtocolEngine(engine) ? CODEX_MCP_BRIDGE_VERSION : null,
    null,
    conversation.model || null,
  );
  return { ok: true, conversation: store.getConversation(conversation.id), reused: false };
});
ipcMain.handle('conv:create', (e, projectId, workspaceMode, permissionMode, requirementId, projectIds) => {
  const cfg = loadConfig();
  const defaults = {
    engine: cfg.defaultEngine,
    model: cfg.defaultModel,
    effort: normalizeReasoningEffort(cfg.defaultEngine, cfg.defaultEffort),
    permissionMode: normalizePermissionMode(permissionMode, normalizePermissionMode(cfg.defaultPermissionMode)),
  };
  const requestedProjectIds = [...new Set([projectId, ...(Array.isArray(projectIds) ? projectIds : [])]
    .map((id) => String(id || '').trim())
    .filter(Boolean))];
  if (!requestedProjectIds.length) return store.createConversation(null, defaults);
  const { loadProjects, loadRegistry } = require('../lib/router');
  const availableProjects = loadProjects();
  const selectedProjects = requestedProjectIds.map((id) => availableProjects.find((item) => item.id === id && !item.selfDev));
  const missingProjectId = requestedProjectIds.find((id, index) => !selectedProjects[index]);
  if (missingProjectId) throw new Error(`项目不存在：${missingProjectId}`);
  const project = selectedProjects[0];
  if (requirementId) {
    const record = requirements.get(project.id, requirementId);
    if (record.archived) throw new Error('请先恢复该需求');
    const discussionOnly = !record.ready;
    const initialWorkdir = discussionOnly ? project.path : verifyWorkspace(record, record.cwd).cwd;
    return store.createConversation(null, {
      ...defaults,
      requirementId,
      discussionOnly,
      initialProjectId: project.id,
      initialProjectIds: requestedProjectIds,
      initialWorkdir,
      alias: record.title,
      requirementContext: record.boardTask?.context || null,
    });
  }
  const initialWorkspace = normalizeWorkspaceMode(workspaceMode);
  const registry = loadRegistry();
  const backupPath = registry.backupWorkspaces && registry.backupWorkspaces[project.id];
  if (initialWorkspace === WORKSPACE_MODE.BACKUP && !backupPath) throw new Error(`项目未配置副本：${project.id}`);
  const initialWorkdir = resolveProjectWorkdir(project.id, pinnedWorkspaceMode({ initialWorkspace })).cwd;
  return store.createConversation(null, {
    ...defaults,
    initialProjectId: project.id,
    initialProjectIds: requestedProjectIds,
    initialWorkspace,
    initialWorkdir,
  });
});
ipcMain.handle('conv:global', async () => {
  const conversation = getGlobalConversation();
  getJoyAnywhereBridge().ensureConversation(conversation.id).catch(() => {});
  return conversation;
});
// 元会话(开发 agent 自身)：全局唯一，存在则复用，否则新建
ipcMain.handle('conv:branch', (e, id, throughMessageId) => store.branchConversation(id, throughMessageId));
ipcMain.handle('conv:selfdev', () => {
  if (!capabilities.selfDev) throw new Error('当前为公共版本，不开放 selfDev 能力');
  const existing = store.listConversations().find((c) => c.selfDev);
  if (existing) return store.getConversation(existing.id);
  const c = store.createConversation('🛠 开发 msg-agent', {
    selfDev: true,
    projectId: 'msg-agent',
    permissionMode: PERMISSION_MODE.FULL_ACCESS,
  });
  return c;
});
ipcMain.handle('conv:delete', async (e, id) => {
  assertConversationDeletable(id);
  workspaceIpc.stopTerminal(e.sender, id);
  await getJoyAnywhereBridge().endConversation(id);
  store.deleteConversation(id);
  return store.listConversations();
});
ipcMain.handle('conv:deleteMany', async (e, ids) => {
  const targets = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean))];
  const activeConversationIds = new Set([...running.values()].map((control) => control.convId));
  const blocked = targets.filter((id) => activeConversationIds.has(id));
  if (blocked.length) throw new Error('运行中的会话不能删除，请等待任务结束后重试');
  for (const id of targets) assertConversationDeletable(id);
  for (const id of targets) {
    workspaceIpc.stopTerminal(e.sender, id);
    await getJoyAnywhereBridge().endConversation(id);
  }
  store.deleteConversations(targets);
  return store.listConversations();
});
ipcMain.handle('conv:setAlias', (e, id, alias) => {
  const savedAlias = store.setAlias(id, alias);
  return savedAlias === null ? { ok: false, error: '会话不存在' } : { ok: true, alias: savedAlias };
});
ipcMain.handle('convGroups:list', () => store.listConversationGroupNames());
ipcMain.handle('convGroups:setName', (e, groupId, name) => {
  try {
    return { ok: true, name: store.setConversationGroupName(groupId, name) };
  } catch (error) {
    return { ok: false, error: error.message || '保存分组名失败' };
  }
});
ipcMain.handle('conv:setPinned', (e, id, pinned) => ({ ok: store.setPinned(id, pinned !== false) }));
ipcMain.handle('convTags:list', () => store.listConversationTags());
ipcMain.handle('convTags:save', (e, tag) => {
  try {
    return { ok: true, tag: store.upsertConversationTag(tag) };
  } catch (error) {
    return { ok: false, error: error.message || '保存标签失败' };
  }
});
ipcMain.handle('convTags:delete', (e, tagId) => ({ ok: store.deleteConversationTag(tagId) }));
ipcMain.handle('conv:setTags', (e, id, tagIds) => {
  const tags = store.saveConversationTags(id, tagIds);
  return tags === null ? { ok: false, error: '会话不存在' } : { ok: true, tags };
});
ipcMain.handle('conv:clear', (e, id) => {
  assertRequirementConversationIdle(id);
  return store.clearConversation(id);
});
ipcMain.handle('conv:size', (e, id) => store.conversationSize(id));
ipcMain.handle('conv:setModel', (e, id, model) => {
  const conv = store.getConversation(id);
  if (!conv) return null;
  conv.model = model || null;   // null=用默认模型
  store.saveConversation(conv);
  return conv.model;
});
ipcMain.handle('conv:setEngine', (e, id, engine) => {
  if (engine) requireEngineAvailable(engine);
  const conv = store.getConversation(id);
  if (!conv) return null;
  conv.engine = engine || null;   // null=用全局默认引擎(cfg.defaultEngine)
  conv.effort = normalizeReasoningEffort(conv.engine || loadConfig().defaultEngine || 'claude', conv.effort);
  conv.multiAgentMode = normalizeMultiAgentMode(conv.engine || loadConfig().defaultEngine || 'claude', conv.multiAgentMode);
  store.saveConversation(conv);
  return conv.engine;
});
ipcMain.handle('conv:setEffort', (e, id, effort) => {
  const conv = store.getConversation(id);
  if (!conv) return null;
  conv.effort = normalizeReasoningEffort(conv.engine || loadConfig().defaultEngine || 'claude', effort);
  store.saveConversation(conv);
  return conv.effort;
});
ipcMain.handle('conv:setMultiAgentMode', (e, id, mode) => {
  const conv = store.getConversation(id);
  if (!conv) return null;
  conv.multiAgentMode = normalizeMultiAgentMode(conv.engine || loadConfig().defaultEngine || 'claude', mode);
  store.saveConversation(conv);
  return conv.multiAgentMode;
});
ipcMain.handle('conv:setPermission', (e, id, permissionMode) => {
  const conv = store.getConversation(id);
  if (!conv) return { ok: false, error: '会话不存在' };
  if (conv.selfDev || conv.globalEntry) return { ok: false, error: `${conv.selfDev ? 'selfDev' : '全局助理'}会话固定为完全访问` };
  if (!Object.values(PERMISSION_MODE).includes(permissionMode)) return { ok: false, error: '无效的权限模式' };
  conv.permissionMode = permissionMode;
  store.saveConversation(conv);
  return { ok: true, permissionMode };
});
ipcMain.handle('conv:setGoal', (e, id, objective) => {
  const conv = store.setConversationGoal(id, objective);
  return conv ? { ok: true, goal: conv.goal } : { ok: false, error: '会话不存在' };
});
// /goal /compact /plan /review 不产生 agent turn，但也要在消息流里留下带命令标识的记录。
ipcMain.handle('conv:appendSlashCommand', (e, id, payload) => {
  const command = normalizeSlashCommandId(payload?.command);
  if (!command) return { ok: false, error: '无效的斜杠命令' };
  const message = store.appendMessage(id, {
    role: 'user',
    text: String(payload?.text || ''),
    slashCommand: command,
    commandOnly: true,
  });
  if (!message) return { ok: false, error: '会话不存在' };
  send('conv:updated', { convId: id, msgId: message.id });
  return { ok: true, message };
});

// 生成"在终端里继续这个会话"的完整命令：claude --resume 是目录绑定的，必须先 cd 到对应工作目录。
// 取 session 规则同 compact：selfDev 用条目自身 session；普通条目用最近路由项目的 session。
ipcMain.handle('conv:resumeCmd', (e, id) => {
  const conv = store.getConversation(id);
  if (!conv) return { ok: false, error: '会话不存在' };
  let sess = null, cwd = conv.workdir || CODE_ROOT, model = conv.model || null, sessEngine = 'claude';
  if (conv.selfDev && conv.sessionId) {
    sess = conv.sessionId; sessEngine = conv.sessionEngine || 'claude';
  } else if (conv.requirementId) {
    let resolved;
    try { resolved = resolveConvWorkdir(id); } catch (error) {
      return { ok: false, error: error?.message || '需求工作区不可用' };
    }
    const ps = resolved.projectId ? store.getProjectSession(id, resolved.projectId) : null;
    sess = ps?.sessionId || resolved.sessionId || null;
    cwd = ps?.workdir || resolved.cwd || cwd;
    sessEngine = ps?.engine || conv.engine || 'claude';
  } else {
    const proj = lastRoutedOf(conv);
    const ps = proj ? store.getProjectSession(id, proj) : null;
    if (ps && ps.sessionId) {
      sess = ps.sessionId;
      cwd = ps.workdir || cwd;
      sessEngine = ps.engine || 'claude';
      const pinnedWorkdir = resolvePinnedWorkdir(conv, resolveProjectWorkdir);
      if (pinnedWorkdir) {
        if (!fs.existsSync(pinnedWorkdir)) return { ok: false, error: `已选项目目录不存在：${pinnedWorkdir}` };
        if (ps.workdir && path.resolve(ps.workdir) !== pinnedWorkdir) {
          return { ok: false, error: '历史终端会话不属于当前锁定目录，请先在当前项目中发起一次新任务' };
        }
        cwd = pinnedWorkdir;
      }
    }
  }
  if (!sess) return { ok: false, error: '该会话还没跑过任务，没有可续接的终端会话' };
  if (sessEngine === ENGINE.DEEPSEEK) {
    return { ok: false, error: 'DSH 会话暂不支持终端续接，请在应用内发送消息继续任务' };
  }
  requireEngineAvailable(sessEngine);
  const config = loadConfig();
  model = resolveConfiguredModel(config, sessEngine, model);
  const effort = normalizeReasoningEffort(sessEngine, conv.effort);
  const multiAgentMode = normalizeMultiAgentMode(sessEngine, conv.multiAgentMode);
  const cliEffort = codexReasoningEffort(effort, multiAgentMode);
  const multiAgentArgs = codexMultiAgentArgs(multiAgentMode).join(' ');
  // 路径可能含空格，加引号更稳妥
  const q = (p) => `'${String(p).replace(/'/g, `'\\''`)}'`;
  const joycodeBin = sessEngine === 'joycode'
    ? require('../lib/joycode').resolveJoycodeCandidates()[0]
    : null;
  const codebuddyBin = sessEngine === ENGINE.CODEBUDDY ? resolveCodebuddy() : null;
  if (!joycodeBin && process.platform === 'darwin' && capabilities.arch === 'arm64' && sessEngine === 'joycode') {
    return { ok: false, error: '未找到 JoyCode ARM64 原生运行时，请先在设置中完成安装' };
  }
  const protocolCommand = sessEngine === 'joycode' ? q(joycodeBin || 'joycode-cli') : 'codex';
  const protocolBin = isCodexProtocolEngine(sessEngine)
    ? (sessEngine === 'joycode' ? joycodeBin : resolveCodex())
    : null;
  const modelRuntime = isCodexProtocolEngine(sessEngine)
    ? resolveModelRuntime(config, sessEngine, conv.model || model)
    : null;
  const modelCatalogPath = isCodexProtocolEngine(sessEngine)
    ? ensureCodexModelCatalog(protocolBin, {
        model,
        inputTokenLimit: modelRuntime?.profile?.inputTokenLimit || null,
      })
    : null;
  const modelCatalogArg = modelCatalogPath
    ? ` -c ${q(`model_catalog_json=${JSON.stringify(modelCatalogPath)}`)}`
    : '';
  const protocolModelArg = model
    ? (sessEngine === 'joycode' ? ` -c model=${q(model)}` : ` -m ${q(model)}`)
    : '';
  const resumePart = isCodexProtocolEngine(sessEngine)
    ? `${protocolCommand} exec resume ${q(sess)}${protocolModelArg}${modelCatalogArg}${cliEffort ? ` -c model_reasoning_effort="${cliEffort}"` : ''}${multiAgentArgs ? ` ${multiAgentArgs}` : ''}`
    : sessEngine === ENGINE.CODEBUDDY
      ? `${q(codebuddyBin || 'codebuddy')} --resume ${q(sess)}${model ? ` --model ${q(model)}` : ''}${codebuddyEffort(effort) ? ` --effort ${q(codebuddyEffort(effort))}` : ''}`
      : `claude --resume ${sess}${model ? ` --model ${model}` : ''}${effort ? ` --effort ${effort}` : ''}`;
  const cmd = `cd ${q(cwd)} && ${resumePart}`;
  return { ok: true, cmd, cwd, sessionId: sess };
});
// 手动标记会话为「已完成」：用于需拍板/中断但其实不用再处理的会话。done=false 撤销。
ipcMain.handle('conv:markDone', (e, id, done) => {
  const ok = store.setManualDone(id, done !== false);
  return { ok };
});
// DSH 底层会话不续接，没有可交给引擎的 `/compact`；改为把较早对话压成应用层摘要，
// 后续 prompt 用「摘要 + 未覆盖的新消息」。它只影响下一轮重建的 prompt，不处理单轮溢出。
const compactingConversations = new Set();
async function compactDeepSeekConversation({ id, conv, cwd, model }) {
  if (compactingConversations.has(id)) {
    return { ok: false, error: '该会话正在压缩，请稍后再试' };
  }
  compactingConversations.add(id);
  const current = store.getConversation(id) || conv;
  const before = current.contextTokens || 0;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180000);
  timer.unref?.();
  try {
    const source = selectCompactionSource(current.messages, {
      coveredMessageIds: current.contextCompaction && current.contextCompaction.coveredMessageIds,
      throughMessageId: current.contextCompaction && current.contextCompaction.throughMessageId,
    });
    if (!source) {
      return {
        ok: true,
        mode: 'summary',
        note: '没有新的历史消息需要压缩',
        before,
        contextTokens: before,
        contextWindow: current.contextWindow || 128000,
      };
    }
    // 摘要只需要读对话正文：固定只读、不带写入/执行权限，避免模型跑在项目里误改文件。
    const res = await callEngine(ENGINE.DEEPSEEK, buildCompactionPrompt({
      previousSummary: current.contextCompaction && current.contextCompaction.summary,
      transcript: source.transcript,
    }), {
      cwd,
      model: model || null,
      permissionMode: PERMISSION_MODE.READ_ONLY,
      disableTools: true,
      signal: controller.signal,
      timeoutMs: 180000,
    });
    const summary = normalizeCompactionSummary(res.result);
    if (!summary) throw new Error('DSH 未返回有效的压缩摘要，请重试');
    store.setContextCompaction(id, {
      summary,
      throughMessageId: source.throughMessageId,
      coveredMessageIds: source.coveredMessageIds,
      createdAt: Date.now(),
      before,
    });
    const compacted = store.getConversation(id);
    const compactedContext = buildConversationContext(compacted.messages, {
      compaction: compacted.contextCompaction,
    });
    // 不再发探针请求：DSH 没有压缩后的 contextPressure 投影，按最终注入的上下文长度估一个展示值。
    const estimated = estimateCompactedTokens(compactedContext);
    const tokens = before > 0 ? Math.min(estimated, before) : estimated;
    const win = current.contextWindow || 128000;
    store.setContextUsage(id, tokens, win);
    const fresh = store.getConversation(id);
    return {
      ok: true,
      mode: 'summary',
      note: `已压缩 ${source.count} 条历史消息，将在下一轮任务生效`,
      before,
      contextTokens: fresh ? (fresh.contextTokens || 0) : 0,
      contextWindow: fresh ? (fresh.contextWindow || win) : win,
    };
  } catch (err) {
    if (controller.signal.aborted) throw new Error('压缩超时，请重试');
    throw err;
  } finally {
    clearTimeout(timer);
    compactingConversations.delete(id);
  }
}

// 压缩上下文：对该会话的 subAgent/元会话 session 跑 `/compact`，压缩后回填新的上下文用量。
// id 传当前底部展示所针对的会话(元会话自身 / 子节点自身 / 或父节点下的项目子节点)。
ipcMain.handle('conv:compact', async (e, id) => {
  const conv = store.getConversation(id);
  if (!conv) return { ok: false, error: '会话不存在' };
  // 找可压缩的 session：selfDev 用条目自身；普通条目用最近路由项目的 session
  const resolvedWorkdir = resolveConvWorkdir(id);
  let sess = null, session = null, cwd = resolvedWorkdir.cwd || CODE_ROOT, sessEngine = 'claude';
  if (conv.selfDev && conv.sessionId) {
    sess = conv.sessionId; sessEngine = conv.sessionEngine || 'claude';
    session = {
      sessionId: conv.sessionId,
      engine: conv.sessionEngine,
      sandbox: conv.sessionSandbox,
      mcpBridgeVersion: conv.sessionMcpBridgeVersion,
      model: conv.sessionModel,
    };
  } else {
    const proj = lastRoutedOf(conv);
    const ps = proj ? store.getProjectSession(id, proj) : null;
    if (ps && ps.sessionId) {
      sess = ps.sessionId;
      session = ps;
      cwd = ps.workdir || cwd;
      sessEngine = ps.engine || 'claude';
      const pinnedWorkdir = resolvePinnedWorkdir(conv, resolveProjectWorkdir);
      if (pinnedWorkdir) {
        if (!fs.existsSync(pinnedWorkdir)) return { ok: false, error: `已选项目目录不存在：${pinnedWorkdir}` };
        if (ps.workdir && path.resolve(ps.workdir) !== pinnedWorkdir) {
          return { ok: false, error: '历史会话不属于当前锁定目录，不能在其他目录压缩' };
        }
        cwd = pinnedWorkdir;
      }
    }
  }
  const selectedEngine = conv.engine || loadConfig().defaultEngine || 'claude';
  // 历史 session 是 DSH、或下一轮将用 DSH，都走产品记录摘要压缩（后者下一轮也会按产品记录重建）。
  const compactWithSummary = sessEngine === ENGINE.DEEPSEEK
    || String(selectedEngine).toLowerCase() === ENGINE.DEEPSEEK;
  if (!sess) {
    // DSH 压缩走产品记录摘要，不依赖底层 session；只要会话里有对话历史就能压。
    if (!compactWithSummary || !Array.isArray(conv.messages) || !conv.messages.length) {
      return { ok: false, error: '该会话还没有可压缩的历史(尚未执行过任务)' };
    }
    sessEngine = ENGINE.DEEPSEEK;
  }
  requireEngineAvailable(sessEngine);
  if (compactWithSummary && sessEngine !== ENGINE.DEEPSEEK) requireEngineAvailable(ENGINE.DEEPSEEK);
  const compactPermissionMode = conv.selfDev || conv.globalEntry
    ? PERMISSION_MODE.FULL_ACCESS
    : normalizePermissionMode(conv.permissionMode, LEGACY_PERMISSION_MODE);
  // DSH 没有可续接的引擎会话，不能按其他引擎那样做兼容校验，改走产品记录摘要压缩。
  if (compactWithSummary) {
    try {
      // 摘要没有目标项目时在临时目录跑，避免回退到 msg-agent 仓库；有项目时用目标项目目录。
      const hasProjectDir = resolvedWorkdir.projectId && resolvedWorkdir.projectId !== '__general__';
      const summaryCwd = conv.selfDev || hasProjectDir ? cwd : app.getPath('temp');
      return await compactDeepSeekConversation({
        id,
        conv,
        cwd: summaryCwd,
        model: conv.model || null,
      });
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
  const compactCompatibility = {
    engine: selectedEngine,
    sandbox: isCodexProtocolEngine(selectedEngine) ? codexPermissionOptions(compactPermissionMode).sandbox : null,
    mcpBridgeVersion: isCodexProtocolEngine(selectedEngine) ? CODEX_MCP_BRIDGE_VERSION : null,
    model: conv.model || null,
  };
  const incompatibility = sessionResumeReason(session, compactCompatibility);
  if (incompatibility) {
    const changed = incompatibility === 'model_changed' ? '模型' : '运行配置';
    return {
      ok: false,
      error: `当前${changed}与历史会话不兼容，请先发送一条消息，系统会根据产品记录重建新会话后再压缩`,
    };
  }
  const { callEngine } = require('../lib/dispatcher');
  const { usageToContextTokens, modelUsageToContextTokens } = require('../lib/claude');
  const before = conv.contextTokens || 0;
  try {
    const compactRuntime = isCodexProtocolEngine(sessEngine)
      ? resolveModelRuntime(loadConfig(), sessEngine, conv.model)
      : null;
    const compactOptions = {
      cwd,
      model: conv.model || compactRuntime?.model || null,
      provider: compactRuntime?.provider
        ? { ...compactRuntime.provider, apiKey: getProviderApiKey(compactRuntime.provider.id, safeStorage) }
        : null,
      inputTokenLimit: compactRuntime?.profile?.inputTokenLimit || null,
      jsonOutput: true,
      permissionMode: compactPermissionMode,
      resumeSessionId: sess,
      timeoutMs: 180000,
    };
    const res = isCodexProtocolEngine(sessEngine)
      ? await callEngine(sessEngine, '', { ...compactOptions, compact: true })
      : await callEngine(sessEngine, '/compact', compactOptions);
    // 压缩会新起一段被压缩后的上下文，session_id 可能变化——续接到最新的
    const compactedSess = res.sessionId || sess;
    if (conv.selfDev) {
      conv.sessionId = compactedSess;
      conv.sessionEngine = sessEngine;
      conv.sessionModel = conv.model || null;
      conv.sessionContextState = null;
      store.saveConversation(conv);
    } else {
      const proj = lastRoutedOf(conv);
      if (proj) store.updateProjectSession(id, proj, compactedSess, cwd, sessEngine, undefined, undefined, null, conv.model || null);
    }
    // /compact 返回的 usage 反映的是「读历史+生成摘要」的开销、且顶层字段常为 0(真实值在 modelUsage)，
    // 都不是压缩后剩余量。发一个极小探针请求 resume 压缩后的 session，其 usage 才是压缩后真实上下文占用。
    let tokens = 0, win = res.contextWindow || conv.contextWindow || 200000;
    try {
      const probe = await callEngine(sessEngine, '只回复"ok"两个字，不要做任何其他操作。', {
        cwd,
        model: conv.model || null,
        jsonOutput: true,
        permissionMode: compactPermissionMode,
        resumeSessionId: compactedSess,
        timeoutMs: 60000,
      });
      tokens = usageToContextTokens(probe.contextUsage || probe.usage) || modelUsageToContextTokens(probe.modelUsage);
      if (probe.contextWindow) win = probe.contextWindow;
    } catch (probeErr) {
      // 探针失败不影响压缩本身：退回用 /compact 的 modelUsage 估一个(偏大但非 0)
      tokens = modelUsageToContextTokens(res.modelUsage) || usageToContextTokens(res.contextUsage || res.usage);
    }
    if (tokens > 0) store.setContextUsage(id, tokens, win);
    const fresh = store.getConversation(id);
    return {
      ok: true,
      note: res.result || '',
      before,
      contextTokens: fresh ? (fresh.contextTokens || 0) : 0,
      contextWindow: fresh ? (fresh.contextWindow || 200000) : 200000,
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
registerProjectIpc({ dialog, getMainWindow: () => mainWindow, ipcMain, projectsStore, requirements, store });
function getUpdateOptions() {
  return {
    edition: capabilities.edition,
    currentVersion: app.getVersion(),
    platform: process.platform,
    arch: capabilities.arch,
    isPackaged: app.isPackaged,
    tempDir: app.getPath('temp'),
    currentExecutable: process.execPath,
    request: (url, options) => browserController.fetchJd(url, options),
  };
}

ipcMain.handle('update:check', () => updater.checkUpdate(loadConfig(), getUpdateOptions()));
ipcMain.handle('app:reloadRenderer', () => {
  loadMainRenderer();
  return { ok: true };
});
ipcMain.handle('update:perform', async () => {
  if (running.size > 0) {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '有任务正在执行',
      message: `当前有 ${running.size} 个任务正在执行，是否仍要更新并重启？`,
      detail: '继续操作会在更新完成后重启应用，并中断正在执行的任务。',
      buttons: ['取消', '仍要更新并重启'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response !== 1) return { ok: false, canceled: true };
  }
  const r = await withCacheOperation(() => updater.performUpdate(loadConfig(), (progress) => send('update:progress', progress), getUpdateOptions()));
  if (r.ok) {
    setTimeout(() => {
      if (r.restartMode === 'relaunch') app.relaunch();
      app.quit();
    }, 800);
  }
  return r;
});
ipcMain.handle('msg:abort', (e, taskId) => {
  const control = running.get(taskId);
  if (control) {
    if (control.stopping) return true;
    control.stopping = true;
    const detail = { kind: 'think', label: '正在停止任务…' };
    try {
      store.appendStage(control.convId, control.msgId, TASK_STAGE.STOPPING, detail);
      send('task:stage', {
        id: taskId,
        convId: control.convId,
        msgId: control.msgId,
        stage: TASK_STAGE.STOPPING,
        detail,
      });
    } catch (_) {}
    control.abortController.abort();
    return true;
  }
  return false;
});

ipcMain.handle('task:setAutoReview', (e, taskId, enabled) => {
  const control = running.get(taskId);
  if (!control) return { ok: false, error: '任务已结束' };
  control.autoReview = enabled !== false;
  store.updateMessage(control.convId, control.msgId, { autoReview: control.autoReview });
  return { ok: true, autoReview: control.autoReview };
});

// 编排执行：用户在 plan 确认后点「开始执行」，或某子任务 needs_input 处理后续跑。
ipcMain.handle('task:runReview', async (e, convId, msgId) => {
  const conv = store.getConversation(convId);
  const messages = conv && Array.isArray(conv.messages) ? conv.messages : [];
  const messageIndex = messages.findIndex((item) => item.id === msgId);
  const target = messageIndex >= 0 ? messages[messageIndex] : null;
  if (!target || target.status !== 'executed') return { ok: false, error: '仅支持验收已完成任务' };
  const projectId = target.decision?.projectId || target.projectId;
  const { loadProjects } = require('../lib/router');
  if (conv.discussionOnly) return { ok: false, error: '讨论会话不执行代码验收' };
  const project = bindRequirement(conv, loadProjects().find((item) => item.id === projectId));
  if (!project) return { ok: false, error: '未找到任务所属项目' };

  const taskId = `review-${msgId}`;
  if (running.has(taskId)) return { ok: false, error: '轻量验收正在执行' };

  const originalMessage = messages.slice(0, messageIndex).reverse().find((item) => item.role === 'user')?.text || target.decision?.taskDescription || '';
  const abortController = new AbortController();
  running.set(taskId, { abortController, autoReview: false, convId, msgId });
  send('task:start', {
    id: taskId,
    convId,
    msgId,
    source: 'manual-review',
    message: target.decision?.taskDescription || originalMessage,
    autoReview: false,
  });
  const reviewStartedAt = Date.now();
  const reviewingDetail = { projectId, manual: true, startedAt: reviewStartedAt };
  store.appendStage(convId, msgId, 'reviewing', reviewingDetail);
  send('task:stage', { id: taskId, convId, msgId, stage: 'reviewing', detail: reviewingDetail });

  try {
    const engine = conv.engine || loadConfig().defaultEngine || 'claude';
    const permissionMode = conv.selfDev || conv.globalEntry
      ? PERMISSION_MODE.FULL_ACCESS
      : normalizePermissionMode(conv.permissionMode, LEGACY_PERMISSION_MODE);
    const projectSession = store.getProjectSession(convId, projectId) || null;
    const previousSessionId = target.sessionId
      || (conv.selfDev ? conv.sessionId : projectSession?.sessionId)
      || conv.sessionId
      || null;
    let previousSession = null;
    if (previousSessionId && projectSession?.sessionId === previousSessionId) {
      previousSession = projectSession;
    } else if (previousSessionId && conv.sessionId === previousSessionId) {
      previousSession = {
        sessionId: conv.sessionId,
        engine: conv.sessionEngine,
        sandbox: conv.sessionSandbox,
        mcpBridgeVersion: conv.sessionMcpBridgeVersion,
        model: conv.sessionModel,
        contextState: conv.sessionContextState || null,
      };
    } else if (previousSessionId) {
      previousSession = { sessionId: previousSessionId };
    }
    const reviewCompatibility = {
      engine,
      sandbox: isCodexProtocolEngine(engine) ? codexPermissionOptions(permissionMode).sandbox : null,
      mcpBridgeVersion: isCodexProtocolEngine(engine) ? CODEX_MCP_BRIDGE_VERSION : null,
      model: conv.model || null,
    };
    const resumeReviewSession = canResumeSession(previousSession, reviewCompatibility);
    const recentConversation = buildConversationContext(messages.slice(0, messageIndex + 1), { compaction: conv.contextCompaction });
    const taskContext = [
      buildTaskAnchor(conv.activeTask, { compact: false }),
      recentConversation ? `【关键对话记录】\n${recentConversation}` : '',
    ].filter(Boolean).join('\n\n');
    const fixedWorkdir = projectBindingMode(conv) === PROJECT_BINDING_MODE.PINNED
      ? resolvePinnedWorkdir(conv, resolveProjectWorkdir)
      : target.workdir || conv.workdir || null;
    if (fixedWorkdir && !fs.existsSync(fixedWorkdir)) {
      throw new Error(`任务工作目录不存在：${fixedWorkdir}`);
    }
    if (conv.initialProjectId && target.workdir && path.resolve(target.workdir) !== fixedWorkdir) {
      throw new Error('历史任务不属于当前锁定目录，不能在其他目录执行验收');
    }
    const reviewRun = await withConversationGlobalAssistant(conv, abortController.signal, (mcpServers) => runLightReview({
      mcpServers,
      message: originalMessage,
      taskDescription: target.decision?.taskDescription,
      result: target.result || target.text || '',
      project,
      projectId,
      scheduler: getScheduler(),
      signal: abortController.signal,
      model: conv.model || null,
      effort: normalizeReasoningEffort(engine, conv.effort),
      multiAgentMode: normalizeMultiAgentMode(engine, conv.multiAgentMode),
      engine,
      ensureBuiltInBrowser: () => browserController.openAgentWindow(),
      autoFix: true,
      allowWrite: true,
      permissionMode,
      resumeSessionId: resumeReviewSession ? previousSessionId : null,
      previousSessionId,
      lockedWorkdir: target.workdir || conv.workdir || null,
      fixedWorkdir,
      sessionContext: resumeReviewSession ? previousSession?.contextState || null : null,
      taskContext,
      onStage: (stage, detail) => {
        // 验收 subAgent 的说话/工具动作实时转发到前端，让验收过程可见、进度不再是 0 段 0 项。
        // 只转瞬时进度事件(activity/text/warn/todos)，reviewing/reviewed 阶段由外层落库并单独推送。
        if (stage === 'text' && detail?.text) store.appendLiveText(convId, msgId, detail.text);
        send('task:stage', { id: taskId, convId, msgId, stage, detail });
      },
    }));
    const { repair, ...review } = reviewRun;
    const reviewDurationMs = Date.now() - reviewStartedAt;
    const reviewed = { ...review, durationMs: reviewDurationMs };
    const durationMs = (target.durationMs || 0) + reviewDurationMs;
    const repaired = repair?.status === 'executed';
    const messagePatch = {
      review: reviewed,
      reviewDurationMs,
      durationMs,
      ...(repaired ? {
        originalResult: target.originalResult || target.result || null,
        repairResult: repair.result || target.result || null,
        result: repair.result || target.result,
        sessionId: repair.sessionId || target.sessionId || null,
        workdir: repair.workdir || target.workdir || null,
        tokensUsed: (target.tokensUsed || 0) + (repair.tokensUsed || 0),
        tokenBreakdown: repair.tokenBreakdown || target.tokenBreakdown || null,
      } : {}),
    };
    store.updateMessage(convId, msgId, messagePatch);
    const latestConversation = store.getConversation(convId);
    if (repaired && repair.sessionId && latestConversation) {
      latestConversation.sessionId = repair.sessionId;
      latestConversation.sessionEngine = engine;
      latestConversation.sessionModel = conv.model || null;
      latestConversation.sessionContextState = repair.contextState || latestConversation.sessionContextState || null;
      if (repair.workdir) latestConversation.workdir = repair.workdir;
      store.saveConversation(latestConversation);
      store.updateProjectSession(
        convId,
        projectId,
        repair.sessionId,
        repair.workdir || null,
        engine,
        isCodexProtocolEngine(engine) ? codexPermissionOptions(permissionMode).sandbox : null,
        isCodexProtocolEngine(engine) ? CODEX_MCP_BRIDGE_VERSION : null,
        repair.contextState || null,
        conv.model || null,
      );
    }
    store.appendStage(convId, msgId, 'reviewed', reviewed);
    send('task:stage', { id: taskId, convId, msgId, stage: 'reviewed', detail: reviewed });
    send('task:done', {
      id: taskId,
      convId,
      msgId,
      status: target.status,
      review: reviewed,
      result: repaired ? repair.result : target.result,
      originalResult: repaired ? (target.originalResult || target.result || null) : (target.originalResult || null),
      repairResult: repaired ? (repair.result || target.result || null) : (target.repairResult || null),
      durationMs,
      reviewDurationMs,
    });
    return { ok: true, review: reviewed };
  } catch (error) {
    const reason = error?.message || '轻量验收失败';
    const aborted = abortController.signal.aborted;
    const reviewDurationMs = Date.now() - reviewStartedAt;
    const reviewed = {
      status: 'error',
      passed: false,
      note: aborted ? '验收已由用户停止，可重新执行轻量验收' : `验收操作失败：${reason}`,
      ...(aborted ? { aborted: true } : {}),
      durationMs: reviewDurationMs,
    };
    const durationMs = (target.durationMs || 0) + reviewDurationMs;
    store.updateMessage(convId, msgId, { review: reviewed, reviewDurationMs, durationMs });
    store.appendStage(convId, msgId, 'reviewed', reviewed);
    send('task:stage', { id: taskId, convId, msgId, stage: 'reviewed', detail: reviewed });
    send('task:done', {
      id: taskId,
      convId,
      msgId,
      status: target.status,
      review: reviewed,
      result: target.result,
      originalResult: target.originalResult || null,
      repairResult: target.repairResult || null,
      durationMs,
      reviewDurationMs,
    });
    return { ok: true, review: reviewed };
  } finally {
    running.delete(taskId);
  }
});

ipcMain.handle('task:listRunning', () => Array.from(running, ([id, control]) => {
  const conv = store.getConversation(control.convId);
  const msg = conv && conv.messages.find((item) => item.id === control.msgId);
  return {
    id,
    convId: control.convId,
    msgId: control.msgId,
    source: control.source,
    message: control.message,
    attachments: control.attachments || [],
    events: (msg && msg.stages) || [],
    liveText: (msg && (msg.liveText || msg.text)) || '',
    orchestration: (msg && msg.orchestration) || null,
    startedAt: control.startedAt,
    autoReview: control.autoReview === true,
  };
}));

ipcMain.handle('orchestration:start', async (e, convId, msgId, editedPlan, resumeFrom, replyContext) => {
  const conv = store.getConversation(convId);
  if (!conv) return { ok: false, error: '会话不存在' };
  if (conv.discussionOnly) return { ok: false, error: '讨论会话不执行开发任务' };
  const m = (conv.messages || []).find((x) => x.id === msgId);
  if (!m || !m.orchestration) return { ok: false, error: '找不到编排计划' };
  const orch = m.orchestration;
  const bindingMode = projectBindingMode(conv);
  if (bindingMode === PROJECT_BINDING_MODE.PINNED && orch.projectId !== conv.initialProjectId) {
    return { ok: false, error: '编排计划目标与用户选定项目不一致，请重新生成计划' };
  }
  const fixedWorkdir = bindingMode === PROJECT_BINDING_MODE.PINNED
    ? resolvePinnedWorkdir(conv, resolveProjectWorkdir)
    : null;
  if (fixedWorkdir && !fs.existsSync(fixedWorkdir)) return { ok: false, error: `已选项目目录不存在：${fixedWorkdir}` };
  const taskId = `orch-${msgId}`;
  if (running.has(taskId)) return { ok: false, error: '编排任务正在执行' };
  if (editedPlan && Array.isArray(editedPlan.subtasks)) { orch.plan = editedPlan.subtasks; if (editedPlan.background != null) orch.background = editedPlan.background; }
  const answerText = String(replyContext && replyContext.text || '').trim();
  if (answerText) {
    const pending = findPendingQuestion([m], { replyToMessageId: msgId });
    if (!pending || !pending.orchestration) return { ok: false, error: '待确认的编排问题已失效' };
    let selectedQuestion;
    try {
      ({ selectedQuestion } = resolvePendingReply(pending, replyContext || {}));
    } catch (error) {
      return { ok: false, error: error.message };
    }
    const userMessage = store.appendMessage(convId, {
      role: 'user',
      text: answerText,
      replyToMessageId: msgId,
      questionId: replyContext.questionId || (selectedQuestion && selectedQuestion.id) || null,
      answers: replyContext.answers || null,
    });
    let taskState = continueTask(conv.activeTask, {
      id: conv.activeTask && conv.activeTask.id ? conv.activeTask.id : store.genId('t'),
      requestMessageId: userMessage.id,
      rawRequest: answerText,
      projectId: orch.projectId,
      kind: 'decision',
    });
    taskState = recordDecision(taskState, {
      replyToMessageId: msgId,
      questionId: replyContext.questionId || (selectedQuestion && selectedQuestion.id),
      question: selectedQuestion ? selectedQuestion.text : '',
      answer: answerText,
      answers: replyContext.answers || [],
    });
    store.setActiveTask(convId, taskState);
  }
  const project = bindRequirement(conv, require('../lib/router').loadProjects().find((p) => p.id === orch.projectId)) || null;
  if (!project) return { ok: false, error: `项目 ${orch.projectId} 未找到` };

  const ac = new AbortController();
  running.set(taskId, {
    abortController: ac,
    convId,
    msgId,
    source: 'orchestration',
    startedAt: Date.now(),
    steer: null,
    steerChain: Promise.resolve(),
  });
  const startFrom = Number.isInteger(resumeFrom) ? resumeFrom : (orch.resumeFrom || 0);
  store.patchOrchestration(convId, msgId, { status: 'running', resumeFrom: startFrom });
  send('task:start', { id: taskId, convId, msgId });
  send('task:stage', { id: taskId, convId, msgId, stage: 'orchestration', detail: { status: 'running' } });

  try {
    const result = await withConversationGlobalAssistant(conv, ac.signal, (mcpServers) => runOrchestration(
      { projectId: orch.projectId, project, background: orch.background, subtasks: orch.plan, workers: orch.workers || [], review: orch.review !== false },
      {
        mcpServers,
        permissionMode: canUseGlobalAssistant(conv) ? PERMISSION_MODE.FULL_ACCESS : normalizePermissionMode(conv.permissionMode),
        scheduler: getScheduler(), signal: ac.signal, allowWrite: true, model: conv.model || null, effort: normalizeReasoningEffort(conv.engine || loadConfig().defaultEngine || 'claude', conv.effort), multiAgentMode: normalizeMultiAgentMode(conv.engine || loadConfig().defaultEngine || 'claude', conv.multiAgentMode), engine: conv.engine || loadConfig().defaultEngine || 'claude', resumeFrom: startFrom,
        fixedWorkdir,
        resumeAnswer: answerText || null,
        taskContext: buildTaskAnchor((store.getConversation(convId) || {}).activeTask, { compact: true }),
        ensureBuiltInBrowser: () => browserController.openAgentWindow(),
        onWorker: (subtaskId, patch) => {
          const normalizedPatch = patch && patch.questions
            ? { ...patch, questions: normalizeQuestions(patch.questions, { messageId: msgId, prefix: `${msgId}:${subtaskId}` }) }
            : patch;
          store.patchWorker(convId, msgId, subtaskId, normalizedPatch);
          const cur = store.getConversation(convId);
          const cm = cur && (cur.messages || []).find((x) => x.id === msgId);
          send('task:stage', { id: taskId, convId, msgId, stage: 'worker', detail: { workers: cm ? cm.orchestration.workers : [] } });
        },
        onStage: (evt, detail) => {
          if ([TASK_STAGE.REVIEWING, TASK_STAGE.REVIEW_FIXING, TASK_STAGE.REVIEWED].includes(evt)) {
            store.appendStage(convId, msgId, evt, detail);
          }
          send('task:stage', { id: taskId, convId, msgId, stage: evt, detail });
        },
      }
    ));
    running.delete(taskId);
    const ORCHESTRATION_DONE_STATUS = 'orchestration_done';
    const finalStatus = result.status === 'done' ? ORCHESTRATION_DONE_STATUS
      : result.status === 'aborted' ? 'aborted' : 'awaiting_orchestration';
    store.patchOrchestration(convId, msgId, { status: result.status === 'done' ? 'done' : result.status === 'aborted' ? 'aborted' : 'awaiting_confirm', resumeFrom: result.resumeFrom || 0, lastReason: result.reason || null });
    store.updateMessage(convId, msgId, { status: finalStatus });
    const cur = store.getConversation(convId);
    const cm = cur && (cur.messages || []).find((x) => x.id === msgId);
    if (cur && cur.activeTask) {
      const waitingWorker = cm && cm.orchestration && (cm.orchestration.workers || []).find((worker) => worker.status === 'needs_input');
      store.setActiveTask(convId, applyTaskResult(cur.activeTask, {
        status: finalStatus,
        projectId: orch.projectId,
        questions: waitingWorker ? waitingWorker.questions : [],
        messageId: msgId,
        result: result.status === 'done' ? '编排中的全部子任务已完成' : result.reason,
      }));
    }
    send('task:done', { id: taskId, convId, msgId, status: finalStatus, orchestration: cm ? cm.orchestration : orch });
    if (finalStatus === ORCHESTRATION_DONE_STATUS) {
      const taskMessage = (conv.messages || []).find((item) => item.id === m.requestMessageId)?.text || conv.title || '';
      notifyTaskResult({
        status: TASK_RESULT_STATUS.EXECUTED,
        decision: { projectId: orch.projectId },
        result: '编排中的全部子任务已完成',
      }, taskMessage, loadConfig());
    }
    return { ok: true, result };
  } catch (err) {
    running.delete(taskId);
    store.patchOrchestration(convId, msgId, { status: 'awaiting_confirm' });
    store.updateMessage(convId, msgId, { status: 'awaiting_orchestration' });
    const failedConversation = store.getConversation(convId);
    if (failedConversation && failedConversation.activeTask) {
      store.setActiveTask(convId, applyTaskResult(failedConversation.activeTask, {
        status: 'dispatch_error',
        projectId: orch.projectId,
        reason: err.message,
        messageId: msgId,
      }));
    }
    send('task:done', { id: taskId, convId, msgId, status: 'awaiting_orchestration' });
    return { ok: false, error: err.message };
  }
});

app.whenReady().then(async () => {
  if (process.env.MSG_AGENT_WORKSPACE_PREVIEW === '1') {
    await browserController.start();
    createWindow();
    app.on('activate', showMainWindow);
    return;
  }
  // 升级后首次启动：清掉已删除的邮件/语音插件留下的配置键与数据文件（只跑一次，靠标记文件去重）
  try {
    const { runRemovedPluginCleanup } = require('../lib/legacy-cleanup');
    const { DATA_DIR } = require('../lib/paths');
    const result = runRemovedPluginCleanup({
      dataDirs: [...new Set([DATA_DIR, CODE_ROOT])],
      configFile: CONFIG_PATH,
      markerFile: path.join(DATA_DIR, '.removed-plugins-cleanup'),
    });
    if (result.removed.length) console.log(`[legacy-cleanup] 已清理邮件/语音插件残留 ${result.removed.length} 项`);
  } catch (error) {
    console.warn(`[legacy-cleanup] 清理邮件/语音插件残留失败：${error.message}`);
  }
  ensureGlobalGitIgnore().catch((error) => console.warn(`[git-ignore] 初始化失败：${error.message}`));
  try {
    syncCodexAppProviderConfig();
  } catch (error) {
    console.warn(`[codex-provider] 全局配置同步失败：${error.message}`);
  }
 withCacheOperation(() => headroom.ensureDefault(loadConfig().headroom)).catch((error) => console.warn(`[headroom] 启动失败：${error.message}`));
 getJoyAnywhereBridge().start().catch((error) => console.warn(`[joyanywhere] 启动失败：${error.message}`));
  await browserController.start().catch((error) => console.warn(`[browser] Agent 桥接启动失败：${error.message}`));
  await computerUseService.start().catch((error) => console.warn(`[computer-use] 初始化失败：${error.message}`));
  // 启动即记录一次权限快照：应用视角 + helper 视角，便于排查“系统里勾了却显示未授权”。
  computerUseService.getStatus().then((status) => {
    audit('computer_use_permission_snapshot', {
      enabled: status.enabled,
      permissionSource: status.permissionSource,
      permissions: status.permissions,
      helperPermissions: status.helperPermissions,
      mismatch: status.mismatch,
      helperAvailable: status.helperAvailable,
      error: status.error || '',
      launchPpid: process.ppid,
    });
  }).catch(() => {});
  await computerUseBridge.start()
    .then((info) => {
      setComputerUseMcpConnection(info);
      setComputerUseMcpAuthorized(loadConfig().computerUse?.enabled === true);
    })
    .catch((error) => console.warn(`[computer-use] 桥接启动失败：${error.message}`));
  // Windows/Linux 双击 .md 时文件路径在命令行参数里；macOS 由上面的 open-file 事件处理。
  for (const filePath of findMarkdownFilesInArgv(process.argv)) queueMarkdownFile(filePath);
  createWindow();
  syncShowAppShortcut();
  notchController = createNotchController({
    openMainWindow: showConversationWorkspace,
  });
  notchController.setEnabled(loadConfig().showNotch !== false);
  syncInboxWatch();
  scheduleMemoryBranchCleanup();
  app.on('activate', showMainWindow);
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => {
 getJoyAnywhereBridge().stop().catch(() => {});
 globalShortcut.unregisterAll();
  modifierShortcutMonitor.destroy();
  browserController.destroy();
  setComputerUseMcpConnection(null);
  setComputerUseMcpAuthorized(false);
  computerUseBridge.stop().catch(() => {});
  computerUseService.stop().catch(() => {});
  workspaceIpc.destroy();
  headroom.stopAll().catch(() => {});
});
