'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const JOYCODE_TERMINAL_ACTION = Object.freeze({
  SETUP: 'setup',
  START: 'start',
  STOP: 'stop',
  RESTORE: 'restore',
});

const APP_OPEN_CONVERSATIONS_CHANNEL = 'app:open-conversations';

const BROWSER_DISPLAY_MODE = Object.freeze({
  HIDDEN: 'hidden',
  EMBEDDED: 'embedded',
  WINDOW: 'window',
});

// 安全桥接：只暴露需要的 API 给渲染进程
contextBridge.exposeInMainWorld('agent', {
  platform: process.platform,
  toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  auth: {
    getUserInfo: () => ipcRenderer.invoke('auth:getUserInfo'),
    getStatus: () => ipcRenderer.invoke('auth:getStatus'),
    login: () => ipcRenderer.invoke('auth:login'),
    logout: () => ipcRenderer.invoke('auth:logout'),
  },
  taskBoard: {
    load: () => ipcRenderer.invoke('taskBoard:load'),
    list: () => ipcRenderer.invoke('taskBoard:list'),
    lookupRequirement: (payload) => ipcRenderer.invoke('taskBoard:lookupRequirement', payload),
    updateLocalFields: (payload) => ipcRenderer.invoke('taskBoard:updateLocalFields', payload),
    upsertCustomTask: (payload) => ipcRenderer.invoke('taskBoard:upsertCustomTask', payload),
    deleteCustomTask: (payload) => ipcRenderer.invoke('taskBoard:deleteCustomTask', payload),
    importLocalData: (payload) => ipcRenderer.invoke('taskBoard:importLocalData', payload),
  },
  browser: {
    onFocusAddress: (callback) => {
      ipcRenderer.on('browser:focusAddress', callback);
      return () => ipcRenderer.removeListener('browser:focusAddress', callback);
    },
    library: () => ipcRenderer.invoke('browser:library'),
    updateLibrary: (payload) => ipcRenderer.invoke('browser:updateLibrary', payload),
    chromeProfiles: () => ipcRenderer.invoke('browser:chromeProfiles'),
    previewBookmarks: (profileId) => ipcRenderer.invoke('browser:previewBookmarks', profileId),
    importBookmarks: (items) => ipcRenderer.invoke('browser:importBookmarks', items),
    displayModes: BROWSER_DISPLAY_MODE,
    openWindow: (url) => ipcRenderer.invoke('browser:openWindow', url),
    embed: () => ipcRenderer.invoke('browser:embed'),
    closeWindow: () => ipcRenderer.invoke('browser:closeWindow'),
    open: (url) => ipcRenderer.invoke('browser:open', url),
    close: () => ipcRenderer.invoke('browser:close'),
    createTab: (url) => ipcRenderer.invoke('browser:createTab', url),
    closeTab: (tabId) => ipcRenderer.invoke('browser:closeTab', tabId),
    pinTab: (tabId, pinned) => ipcRenderer.invoke('browser:pinTab', tabId, pinned),
    selectTab: (tabId) => ipcRenderer.invoke('browser:selectTab', tabId),
    reorderTab: (tabId, targetTabId, position) => ipcRenderer.invoke('browser:reorderTab', tabId, targetTabId, position),
    detachTab: (tabId, point) => ipcRenderer.invoke('browser:detachTab', tabId, point),
    transferTab: (payload, targetTabId, position) => ipcRenderer.invoke('browser:transferTab', payload, targetTabId, position),
    navigate: (url) => ipcRenderer.invoke('browser:navigate', url),
    setBounds: (bounds) => ipcRenderer.invoke('browser:setBounds', bounds),
    setOverlayOpen: (open) => ipcRenderer.invoke('browser:setOverlayOpen', open),
    showTabMenu: (payload) => ipcRenderer.invoke('browser:showTabMenu', payload),
    showBookmarkMenu: (payload) => ipcRenderer.invoke('browser:showBookmarkMenu', payload),
    onBookmarkMenuAction: (callback) => {
      const listener = (event, action) => callback(action);
      ipcRenderer.on('browser:bookmarkMenuAction', listener);
      return () => ipcRenderer.removeListener('browser:bookmarkMenuAction', listener);
    },
    back: () => ipcRenderer.invoke('browser:back'),
    forward: () => ipcRenderer.invoke('browser:forward'),
    reload: () => ipcRenderer.invoke('browser:reload'),
    closeOtherTabs: (tabId) => ipcRenderer.invoke('browser:closeOtherTabs', tabId),
    closeRightTabs: (tabId) => ipcRenderer.invoke('browser:closeRightTabs', tabId),
    stop: () => ipcRenderer.invoke('browser:stop'),
    getState: () => ipcRenderer.invoke('browser:getState'),
    openDevTools: () => ipcRenderer.invoke('browser:openDevTools'),
    setDeviceProfile: (profile, size) => ipcRenderer.invoke('browser:setDeviceProfile', profile, size),
    setZoomFactor: (factor) => ipcRenderer.invoke('browser:setZoomFactor', factor),
    setAgentAllowed: (allowed) => ipcRenderer.invoke('browser:setAgentAllowed', allowed),
    clearDebugData: () => ipcRenderer.invoke('browser:clearDebugData'),
    getConsoleLogs: (options) => ipcRenderer.invoke('browser:getConsoleLogs', options),
    getRequests: (options) => ipcRenderer.invoke('browser:getRequests', options),
    getResponseBody: (requestId) => ipcRenderer.invoke('browser:getResponseBody', requestId),
    takeScreenshot: (options) => ipcRenderer.invoke('browser:takeScreenshot', options),
    getPageSnapshot: () => ipcRenderer.invoke('browser:getPageSnapshot'),
    onStateChange: (callback) => {
      const listener = (event, state) => callback(state);
      ipcRenderer.on('browser:state', listener);
      return () => ipcRenderer.removeListener('browser:state', listener);
    },
    onDebugChange: (callback) => {
      const listener = (event, data) => callback(data);
      ipcRenderer.on('browser:debug', listener);
      return () => ipcRenderer.removeListener('browser:debug', listener);
    },
  },
  computerUse: {
    status: () => ipcRenderer.invoke('computerUse:status'),
    listApps: () => ipcRenderer.invoke('computerUse:listApps'),
    requestPermissions: () => ipcRenderer.invoke('computerUse:requestPermissions'),
    openPermissions: (kind) => ipcRenderer.invoke('computerUse:openPermissions', kind),
  },
  // 配置
  getConfig: () => ipcRenderer.invoke('config:get'),
  runtimeStatus: (runtimeIds) => ipcRenderer.invoke('runtime:status', runtimeIds),
  checkRuntimeUpdates: (runtimeIds) => ipcRenderer.invoke('runtime:checkUpdates', runtimeIds),
  installRuntimes: (runtimeIds) => ipcRenderer.invoke('runtime:install', runtimeIds),
  updateRuntimes: (runtimeIds, operationId) => ipcRenderer.invoke('runtime:update', runtimeIds, operationId),
  cancelRuntimeUpdate: (operationId) => ipcRenderer.invoke('runtime:cancel-update', operationId),
  onRuntimeInstallProgress: (callback) => {
    const listener = (event, progress) => callback(progress);
    ipcRenderer.on('runtime:install-progress', listener);
    return () => ipcRenderer.removeListener('runtime:install-progress', listener);
  },
  headroomStatus: () => ipcRenderer.invoke('headroom:status'),
  installHeadroom: () => ipcRenderer.invoke('headroom:install'),
  checkHeadroomUpdate: () => ipcRenderer.invoke('headroom:checkUpdate'),
  updateHeadroom: () => ipcRenderer.invoke('headroom:update'),
  setHeadroomEnabled: (enabled) => ipcRenderer.invoke('headroom:setEnabled', enabled),
  onHeadroomProgress: (callback) => {
    const listener = (event, progress) => callback(progress);
    ipcRenderer.on('headroom:progress', listener);
    return () => ipcRenderer.removeListener('headroom:progress', listener);
  },
  joyAnywhereStatus: () => ipcRenderer.invoke('joyanywhere:status'),
  refreshJoyAnywhere: () => ipcRenderer.invoke('joyanywhere:refresh'),
  installJoyAnywhere: () => ipcRenderer.invoke('joyanywhere:install'),
  onJoyAnywhereInstallProgress: (callback) => {
    const listener = (event, progress) => callback(progress);
    ipcRenderer.on('joyanywhere:install-progress', listener);
    return () => ipcRenderer.removeListener('joyanywhere:install-progress', listener);
  },
  onJoyAnywhereStatus: (callback) => {
    const listener = (event, status) => callback(status);
    ipcRenderer.on('joyanywhere:status', listener);
    return () => ipcRenderer.removeListener('joyanywhere:status', listener);
  },
  getMetrics: (periodDays) => ipcRenderer.invoke('metrics:get', periodDays),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),
  getProviderSecretStatus: (providerIds) => ipcRenderer.invoke('providerSecrets:status', providerIds),
  setProviderSecret: (providerId, apiKey) => ipcRenderer.invoke('providerSecrets:set', providerId, apiKey),
  syncJdGatewayModels: () => ipcRenderer.invoke('jdGateway:syncModels'),
  syncJoycodeModels: () => ipcRenderer.invoke('joycode:syncModels'),
  syncJoycodeGatewayModels: () => ipcRenderer.invoke('joycodeGateway:syncModels'),
  loginJoycodeGateway: () => ipcRenderer.invoke('joycodeGateway:login'),
  joycodeLoginStatus: () => ipcRenderer.invoke('joycodeGateway:loginStatus'),
  joycodeAuthPathInfo: () => ipcRenderer.invoke('joycodeGateway:authPathInfo'),
  joycodeTerminalActions: JOYCODE_TERMINAL_ACTION,
  joycodeTerminalStatus: () => ipcRenderer.invoke('joycodeGateway:terminalStatus'),
  joycodeTerminalAction: (action) => ipcRenderer.invoke('joycodeGateway:terminalAction', action),
  // 读 ~/.codex/config.toml 的 model 当前值（codex 引擎展示用）
  codexCurrentModel: () => ipcRenderer.invoke('codex:currentModel'),
  // 读取 Claude/Codex CLI 当前模型和推理强度。
  cliDefaults: () => ipcRenderer.invoke('cli:defaults'),
  // 发消息（新签名：{message, convId, attachments, orchestrate}）
  sendMessage: (payload) => ipcRenderer.invoke('msg:send', payload),
  abortGlobalRouting: (pendingQueueId) => ipcRenderer.invoke('msg:abortGlobalRouting', pendingQueueId),
  confirmGlobalDispatch: (payload) => ipcRenderer.invoke('global:confirmDispatch', payload),
  loadPendingQueue: () => ipcRenderer.sendSync('queue:load'),
  savePendingQueue: (queue) => ipcRenderer.sendSync('queue:save', queue),
  loadComposerDrafts: () => ipcRenderer.sendSync('composerDrafts:load'),
  saveComposerDrafts: (drafts) => ipcRenderer.sendSync('composerDrafts:save', drafts),
  confirmRoute: (payload) => ipcRenderer.invoke('route:confirm', payload),
  steerMessage: (payload) => ipcRenderer.invoke('msg:steer', payload),
  // 编排：确认 plan 后开始执行 / 从中断子任务续跑
  startOrchestration: (convId, msgId, editedPlan, resumeFrom, replyContext) => ipcRenderer.invoke('orchestration:start', convId, msgId, editedPlan, resumeFrom, replyContext),
  // 环境信息
  envInfo: () => ipcRenderer.invoke('env:info'),
  cache: {
    scan: () => ipcRenderer.invoke('cache:scan'),
    clear: (categories) => ipcRenderer.invoke('cache:clear', categories),
  },
  openFile: (file) => ipcRenderer.invoke('open:file', file),
  showItemInFolder: (file) => ipcRenderer.invoke('show:itemInFolder', file),
  revealPath: (file, workdir) => ipcRenderer.invoke('reveal:path', file, workdir),
  markdown: {
    read: (file) => ipcRenderer.invoke('markdown:read', file),
    write: (file, content, options) => ipcRenderer.invoke('markdown:write', file, content, options),
    pick: () => ipcRenderer.invoke('markdown:pick'),
    watch: (file, version) => ipcRenderer.invoke('markdown:watch', file, version),
    unwatch: (file) => ipcRenderer.invoke('markdown:unwatch', file),
    ready: () => ipcRenderer.invoke('markdown:ready'),
    onFileChanged: (callback) => {
      const listener = (event, filePath) => callback(filePath);
      ipcRenderer.on('markdown:file-changed', listener);
      return () => ipcRenderer.removeListener('markdown:file-changed', listener);
    },
    onOpenFile: (callback) => {
      const listener = (event, filePath) => callback(filePath);
      ipcRenderer.on('markdown:open-file', listener);
      return () => ipcRenderer.removeListener('markdown:open-file', listener);
    },
  },
  pathExists: (file, workdir) => ipcRenderer.invoke('path:exists', file, workdir),
  readAttachmentImage: (file) => ipcRenderer.invoke('attachment:imageData', file),
  discardTemporaryAttachment: (file) => ipcRenderer.invoke('attachment:discardTemp', file),
  deleteAttachment: (payload) => ipcRenderer.invoke('attachment:delete', payload),
  openExternal: (url) => ipcRenderer.invoke('open:external', url),
  // 会话管理
  listConversations: (query) => ipcRenderer.invoke('conv:list', query),
  getConversation: (id) => ipcRenderer.invoke('conv:get', id),
  createConversation: (projectId, workspaceMode, permissionMode, requirementId, projectIds) => ipcRenderer.invoke('conv:create', projectId, workspaceMode, permissionMode, requirementId, projectIds),
  listRequirements: (projectId) => ipcRenderer.invoke('requirements:list', projectId),
  createRequirement: (...args) => ipcRenderer.invoke('requirements:create', ...args),
  createRequirementFromTask: (...args) => ipcRenderer.invoke('requirements:createFromTask', ...args),
  updateRequirementProjects: (...args) => ipcRenderer.invoke('requirements:updateProjects', ...args),
  onRequirementSetupProgress: (callback) => {
    const listener = (_, progress) => callback(progress);
    ipcRenderer.on('requirements:setupProgress', listener);
    return () => ipcRenderer.removeListener('requirements:setupProgress', listener);
  },
  listRequirementRepositories: (projectId) => ipcRenderer.invoke('requirements:repositories', projectId),
  startRequirement: (...args) => ipcRenderer.invoke('requirements:start', ...args),
  archiveRequirement: (...args) => ipcRenderer.invoke('requirements:archive', ...args),
  releaseRequirement: (...args) => ipcRenderer.invoke('requirements:release', ...args),
  deleteRequirement: (...args) => ipcRenderer.invoke('requirements:delete', ...args),
  removeRequirementRepository: (...args) => ipcRenderer.invoke('requirements:removeRepository', ...args),
  bindRequirementCurrentBranch: (...args) => ipcRenderer.invoke('requirements:bindCurrentBranch', ...args),
  listRequirementBranches: (...args) => ipcRenderer.invoke('requirements:branches', ...args),
  switchRequirementBranch: (...args) => ipcRenderer.invoke('requirements:switchBranch', ...args),
  createRequirementIteration: (...args) => ipcRenderer.invoke('requirements:createIteration', ...args),
  openRequirement: (projectId, id) => ipcRenderer.invoke('requirements:open', projectId, id),
  openRequirementOverview: (projectId) => ipcRenderer.invoke('requirements:openOverview', projectId),
  setWorkspaceEditorOpen: (id, open) => ipcRenderer.send('workspace:editorOpen', id, open),
  openGlobalConversation: () => ipcRenderer.invoke('conv:global'),
  branchConversation: (id, throughMessageId) => ipcRenderer.invoke('conv:branch', id, throughMessageId),
  openSelfDev: () => ipcRenderer.invoke('conv:selfdev'),
  getCapabilities: () => ipcRenderer.invoke('app:capabilities'),
  deleteConversation: (id) => ipcRenderer.invoke('conv:delete', id),
  deleteConversations: (ids) => ipcRenderer.invoke('conv:deleteMany', ids),
  setConversationAlias: (id, alias) => ipcRenderer.invoke('conv:setAlias', id, alias),
  listConversationGroups: () => ipcRenderer.invoke('convGroups:list'),
  setConversationGroupName: (groupId, name) => ipcRenderer.invoke('convGroups:setName', groupId, name),
  setConversationPinned: (id, pinned) => ipcRenderer.invoke('conv:setPinned', id, pinned),
  listConversationTags: () => ipcRenderer.invoke('convTags:list'),
  saveConversationTag: (tag) => ipcRenderer.invoke('convTags:save', tag),
  deleteConversationTag: (tagId) => ipcRenderer.invoke('convTags:delete', tagId),
  setConversationTags: (id, tagIds) => ipcRenderer.invoke('conv:setTags', id, tagIds),
  clearConversation: (id) => ipcRenderer.invoke('conv:clear', id),
  conversationSize: (id) => ipcRenderer.invoke('conv:size', id),
  compactConversation: (id) => ipcRenderer.invoke('conv:compact', id),
  setConversationGoal: (id, objective) => ipcRenderer.invoke('conv:setGoal', id, objective),
  appendSlashCommand: (id, payload) => ipcRenderer.invoke('conv:appendSlashCommand', id, payload),
  setConvModel: (id, model) => ipcRenderer.invoke('conv:setModel', id, model),
  setConvEngine: (id, engine) => ipcRenderer.invoke('conv:setEngine', id, engine),
  setConvEffort: (id, effort) => ipcRenderer.invoke('conv:setEffort', id, effort),
  setConvMultiAgentMode: (id, mode) => ipcRenderer.invoke('conv:setMultiAgentMode', id, mode),
  setConvPermission: (id, permissionMode) => ipcRenderer.invoke('conv:setPermission', id, permissionMode),
  resumeCmd: (id) => ipcRenderer.invoke('conv:resumeCmd', id),
  listExternalSessions: () => ipcRenderer.invoke('externalSessions:list'),
  inspectExternalSession: (payload) => ipcRenderer.invoke('externalSessions:inspect', payload),
  importExternalSession: (payload) => ipcRenderer.invoke('externalSessions:import', payload),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  copyImage: (dataUrl) => ipcRenderer.invoke('clipboard:writeImage', dataUrl),
  saveClipboardImage: () => ipcRenderer.invoke('clipboard:saveImage'),
  markDone: (id, done) => ipcRenderer.invoke('conv:markDone', id, done),
  // 记忆管理
  listMemory: () => ipcRenderer.invoke('memory:list'),
  deleteMemory: (name, line) => ipcRenderer.invoke('memory:delete', name, line),
  invalidateMemory: (name, line) => ipcRenderer.invoke('memory:invalidate', name, line),
  clearMemory: (name) => ipcRenderer.invoke('memory:clear', name),
  correctRoute: (message, toProject, fromProject) => ipcRenderer.invoke('memory:correctRoute', message, toProject, fromProject),
  // 项目注册表
  listProjects: () => ipcRenderer.invoke('projects:list'),
  discoverProjects: (rootPath) => ipcRenderer.invoke('projects:discover', rootPath),
  enrichProjects: (projectIds) => ipcRenderer.invoke('projects:enrich', projectIds),
  onProjectEnriched: (callback) => {
    const listener = (event, result) => callback(result);
    ipcRenderer.on('projects:enriched', listener);
    return () => ipcRenderer.removeListener('projects:enriched', listener);
  },
  updateProject: (id, patch) => ipcRenderer.invoke('projects:update', id, patch),
  addProject: (project) => ipcRenderer.invoke('projects:add', project),
  deleteProject: (id) => ipcRenderer.invoke('projects:delete', id),
  pickProjectDir: (title) => ipcRenderer.invoke('dialog:pickDir', title),
  pickFile: (options) => ipcRenderer.invoke('dialog:pickFile', options),
  // 自检更新
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  performUpdate: () => ipcRenderer.invoke('update:perform'),
  reloadRenderer: () => ipcRenderer.invoke('app:reloadRenderer'),
  // 打断某个正在跑的任务
  abort: (taskId) => ipcRenderer.invoke('msg:abort', taskId),
  setTaskAutoReview: (taskId, enabled) => ipcRenderer.invoke('task:setAutoReview', taskId, enabled),
  runTaskReview: (convId, msgId) => ipcRenderer.invoke('task:runReview', convId, msgId),
  listRunningTasks: () => ipcRenderer.invoke('task:listRunning'),
  // 选本地文件
  pickFiles: () => ipcRenderer.invoke('dialog:pickFiles'),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  // 会话工作区(分支/改动文件/diff/本地应用打开)
  workspaceInfo: (id) => ipcRenderer.invoke('workspace:info', id),
  projectWorkspaceInfo: (projectId, workspaceMode) => ipcRenderer.invoke('workspace:projectInfo', projectId, workspaceMode),
  switchWorkspaceBranch: (id, branch) => ipcRenderer.invoke('workspace:switchBranch', id, branch),
  switchProjectWorkspaceBranch: (projectId, workspaceMode, branch) => ipcRenderer.invoke('workspace:projectSwitchBranch', projectId, workspaceMode, branch),
  workspaceGitAction: (id, action, options, repositoryCwd) => ipcRenderer.invoke('workspace:gitAction', id, action, options, repositoryCwd),
  projectWorkspaceGitAction: (projectId, workspaceMode, action, options) => ipcRenderer.invoke('workspace:projectGitAction', projectId, workspaceMode, action, options),
  workspaceGitStage: (id, action, file, oldPath, repositoryCwd) => ipcRenderer.invoke('workspace:gitStage', id, action, file, oldPath, repositoryCwd),
  workspaceGitHistory: (id, limit, repositoryCwd) => ipcRenderer.invoke('workspace:gitHistory', id, limit, repositoryCwd),
  workspaceFileDiff: (id, file, oldPath, repositoryCwd) => ipcRenderer.invoke('workspace:fileDiff', id, file, oldPath, repositoryCwd),
  projectWorkspaceFileDiff: (projectId, workspaceMode, file, oldPath) => ipcRenderer.invoke('workspace:projectFileDiff', projectId, workspaceMode, file, oldPath),
  workspaceFileContents: (id, file, oldPath, repositoryCwd) => ipcRenderer.invoke('workspace:fileContents', id, file, oldPath, repositoryCwd),
  workspaceGenerateCommitMessage: (id, repositoryCwd) => ipcRenderer.invoke('workspace:generateCommitMessage', id, repositoryCwd),
  workspaceListDirectory: (id, relativePath) => ipcRenderer.invoke('workspace:listDirectory', id, relativePath),
  workspaceSearchFiles: (id, query) => ipcRenderer.invoke('workspace:searchFiles', id, query),
  workspaceSearchText: (id, query) => ipcRenderer.invoke('workspace:searchText', id, query),
  workspaceReadFile: (id, relativePath) => ipcRenderer.invoke('workspace:readFile', id, relativePath),
  workspaceWriteFile: (id, relativePath, content) => ipcRenderer.invoke('workspace:writeFile', id, relativePath, content),
  workspaceRevealEntry: (id, relativePath) => ipcRenderer.invoke('workspace:revealEntry', id, relativePath),
  workspaceRenameEntry: (id, relativePath, nextName) => ipcRenderer.invoke('workspace:renameEntry', id, relativePath, nextName),
  workspaceDeleteEntry: (id, relativePath) => ipcRenderer.invoke('workspace:deleteEntry', id, relativePath),
  workspaceOpeners: () => ipcRenderer.invoke('workspace:openers'),
  openWorkspace: (id, openerId) => ipcRenderer.invoke('workspace:open', id, openerId),
  openProjectWorkspace: (projectId, workspaceMode, openerId) => ipcRenderer.invoke('workspace:projectOpen', projectId, workspaceMode, openerId),
  openVscode: (id) => ipcRenderer.invoke('workspace:openVscode', id),
  workspaceTerminalStart: (id, dimensions, terminalId) => ipcRenderer.invoke('workspace:terminal:start', id, dimensions, terminalId),
  workspaceTerminalWrite: (id, data) => ipcRenderer.invoke('workspace:terminal:write', id, data),
  workspaceTerminalResize: (id, cols, rows) => ipcRenderer.invoke('workspace:terminal:resize', id, cols, rows),
  workspaceTerminalInterrupt: (id) => ipcRenderer.invoke('workspace:terminal:interrupt', id),
  workspaceTerminalStop: (id) => ipcRenderer.invoke('workspace:terminal:stop', id),
  workspaceTerminalDetach: (id) => ipcRenderer.invoke('workspace:terminal:detach', id),
  workspaceTerminalList: () => ipcRenderer.invoke('workspace:terminal:list'),
  onWorkspaceTerminalData: (callback) => {
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('workspace:terminal:data', listener);
    return () => ipcRenderer.removeListener('workspace:terminal:data', listener);
  },
  onWorkspaceTerminalExit: (callback) => {
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('workspace:terminal:exit', listener);
    return () => ipcRenderer.removeListener('workspace:terminal:exit', listener);
  },
  // 事件订阅
  onTaskStart: (cb) => ipcRenderer.on('task:start', (e, d) => cb(d)),
  onTaskStage: (cb) => ipcRenderer.on('task:stage', (e, d) => cb(d)),
  onTaskDone: (cb) => ipcRenderer.on('task:done', (e, d) => cb(d)),
  onConversationUpdated: (cb) => ipcRenderer.on('conv:updated', (e, d) => cb(d)),
  onInboxStatus: (cb) => ipcRenderer.on('inbox:status', (e, d) => cb(d)),
  onOpenConversations: (callback) => {
    const listener = () => callback();
    ipcRenderer.on(APP_OPEN_CONVERSATIONS_CHANNEL, listener);
    return () => ipcRenderer.removeListener(APP_OPEN_CONVERSATIONS_CHANNEL, listener);
  },
  onUpdateAvailable: (callback) => {
    const listener = (event, data) => callback(data);
    ipcRenderer.on('update:available', listener);
    return () => ipcRenderer.removeListener('update:available', listener);
  },
  onUpdateProgress: (callback) => {
    const listener = (event, data) => callback(data);
    ipcRenderer.on('update:progress', listener);
    return () => ipcRenderer.removeListener('update:progress', listener);
  },
});
