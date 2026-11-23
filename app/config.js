'use strict';
const fs = require('fs');
const { dataPath } = require('../lib/paths');
const { DEFAULT_PERMISSION_MODE } = require('../lib/permissions');
const {
  DEFAULT_CUSTOM_MODELS,
  DEFAULT_ENGINE_MODEL_CONFIG,
  DEFAULT_MODEL_CATALOG,
  MODEL_CONFIG_VERSION,
  normalizeModelConfiguration,
} = require('../lib/model-config');
const { DEFAULT_HEADROOM_CONFIG, normalizeHeadroomConfig } = require('../lib/headroom-config');
const { DEFAULT_JOYANYWHERE_CONFIG } = require('../lib/joyanywhere/constants');
const { normalizeConfig: normalizeJoyAnywhereConfig } = require('../lib/joyanywhere/bridge');
const { normalizeReasoningEffort } = require('../lib/reasoning-effort');
const { DEFAULT_SCREENSHOT_MAX_MB, normalizeComputerUseConfig } = require('../lib/computer-use-service');
const { stripRemovedConfigKeys } = require('../lib/legacy-cleanup');

const CONFIG_PATH = dataPath('config.json');
const LEGACY_NEW_CONVERSATION_SHORTCUT = 'CommandOrControl+N';

// 默认配置（开关）
const DEFAULTS = {
  concurrent: 3,           // 并发任务上限
  inboxWatch: false,       // 是否内置 inbox 文件夹监听
  notify: true,            // 完成后是否发桌面通知
  completionSound: true,   // 任务完成的桌面通知是否播放提示音
  autoReview: true,        // 代码任务完成后是否默认执行轻量验收
  showNotch: true,         // 是否展示灵动岛状态窗
  builtInBrowserEnabled: true,
  computerUse: {          // 电脑操作：默认关闭，按应用授权，截图只进缓存
    enabled: false,
    allowedApps: [],       // 用户选择“始终允许”的应用 bundle id
    screenshotMaxMB: DEFAULT_SCREENSHOT_MAX_MB,
  },
  joyAnywhere: DEFAULT_JOYANYWHERE_CONFIG,
  shortcuts: {
    showApp: 'CommandOrControl+1',
    search: 'CommandOrControl+F',
    openTerminal: 'CommandOrControl+T',
    newConversation: 'Control+N',
    switchRunningConversation: 'CommandOrControl+E',
    toggleNotch: 'CommandOrControl+L',
    toggleBookmarkBar: 'CommandOrControl+B',
  },
  theme: 'light',          // 外观主题：light(浅) | dark(深) | auto(跟随系统)
  defaultModel: '',        // 全局默认模型(空=claude CLI 默认)；会话可单独覆盖
  defaultEngine: 'claude', // 全局默认执行引擎：claude | codex | deepseek；会话可单独覆盖
  defaultEffort: null, // 全局默认推理强度(null=跟随引擎默认)；会话可单独覆盖
  quickProfiles: [], // 会话引擎/模型/推理强度右键快捷组合
  defaultWorkspaceOpener: 'vscode', // 工作区默认打开方式；可在设置中切换
  modelCatalog: DEFAULT_MODEL_CATALOG,
  modelProviders: [],
  modelConfigVersion: MODEL_CONFIG_VERSION,
  customModels: DEFAULT_CUSTOM_MODELS,
  engineModelConfig: DEFAULT_ENGINE_MODEL_CONFIG,
  jdGateway: {
    autoFailover: true,
    lastSyncedAt: 0,
    keyCount: 0,
    modelCount: 0,
    unsupportedCount: 0,
  },
  joycodeGateway: {
    lastSyncedAt: 0,
    available: false,
    modelCount: 0,
  },
  firstRunSetup: {         // 首次登录后的自动初始化：模型同步、JoyCode CLI、登录与网关同步
    version: 1,
    completedAt: 0,
  },
  headroom: DEFAULT_HEADROOM_CONFIG,
  defaultPermissionMode: DEFAULT_PERMISSION_MODE,
  quickMessages: ['继续'], // 输入框上方的快捷发送内容
  requirementWorkspaceDir: '', // 需求 worktree 父目录，空=应用数据目录；已有需求不迁移
  sourceDir: '',           // 源码目录(git 仓库)，空=默认 ~/msg-agent；用于自检更新
  joycodeAuthPath: '',     // JoyCode 登录态文件，空=~/.joycode/auth.json（用户自己的登录态）
};

function loadConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const stored = JSON.parse(raw);
    const cfg = { ...DEFAULTS, ...stored };
    cfg.shortcuts = { ...DEFAULTS.shortcuts, ...(stored.shortcuts || {}) };
    if (cfg.shortcuts.newConversation === LEGACY_NEW_CONVERSATION_SHORTCUT) {
      cfg.shortcuts.newConversation = DEFAULTS.shortcuts.newConversation;
    }
    if (!Object.prototype.hasOwnProperty.call(stored, 'modelConfigVersion')) {
      cfg.modelConfigVersion = 0;
      cfg.customModels = undefined;
      cfg.engineModelConfig = undefined;
    }
    cfg.jdGateway = { ...DEFAULTS.jdGateway, ...(cfg.jdGateway || {}) };
    cfg.joycodeGateway = { ...DEFAULTS.joycodeGateway, ...(cfg.joycodeGateway || {}) };
    cfg.firstRunSetup = { ...DEFAULTS.firstRunSetup, ...(cfg.firstRunSetup || {}) };
    Object.assign(cfg, normalizeModelConfiguration(cfg));
    cfg.defaultEffort = normalizeReasoningEffort(cfg.defaultEngine, cfg.defaultEffort);
    cfg.headroom = normalizeHeadroomConfig(cfg.headroom);
    cfg.joyAnywhere = normalizeJoyAnywhereConfig(cfg.joyAnywhere);
    cfg.computerUse = normalizeComputerUseConfig(cfg.computerUse);
    cfg.joycodeAuthPath = typeof cfg.joycodeAuthPath === 'string' ? cfg.joycodeAuthPath.trim() : '';
    // 已删除的邮件/语音插件：旧配置里的键不再返回给调用方
    stripRemovedConfigKeys(cfg);
    return cfg;
  } catch (e) {
    return { ...DEFAULTS, headroom: { ...DEFAULT_HEADROOM_CONFIG } };
  }
}

function saveConfig(cfg) {
  const modelConfig = normalizeModelConfiguration({
    ...DEFAULTS,
    ...(cfg || {}),
    jdGateway: { ...DEFAULTS.jdGateway, ...(cfg && cfg.jdGateway || {}) },
    joycodeGateway: { ...DEFAULTS.joycodeGateway, ...(cfg && cfg.joycodeGateway || {}) },
  });
  const merged = {
    ...DEFAULTS,
    ...cfg,
    ...modelConfig,
    defaultEffort: normalizeReasoningEffort(modelConfig.defaultEngine, cfg && cfg.defaultEffort),
    jdGateway: { ...DEFAULTS.jdGateway, ...modelConfig.jdGateway },
    firstRunSetup: { ...DEFAULTS.firstRunSetup, ...(cfg && cfg.firstRunSetup || {}) },
    headroom: normalizeHeadroomConfig(cfg && cfg.headroom),
    joyAnywhere: normalizeJoyAnywhereConfig(cfg && cfg.joyAnywhere),
    computerUse: normalizeComputerUseConfig(cfg && cfg.computerUse),
    joycodeAuthPath: typeof cfg?.joycodeAuthPath === 'string' ? cfg.joycodeAuthPath.trim() : '',
  };
  stripRemovedConfigKeys(merged);
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2) + '\n');
  return merged;
}

module.exports = { loadConfig, saveConfig, DEFAULTS, CONFIG_PATH };
