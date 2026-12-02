'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('普通新任务与全局助理使用独立入口', () => {
  const app = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');
  const sidebar = fs.readFileSync('app/renderer/src/components/Sidebar.jsx', 'utf8');
  const header = fs.readFileSync('app/renderer/src/components/Header.jsx', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));

  assert.match(sidebar, /发起新任务[\s\S]*?backToInbox\(\)/);
  assert.match(sidebar, /global-assistant-entry[\s\S]*?全局助理/);
  assert.match(sidebar, /openGlobalEntry\(\)/);
  assert.match(sidebar, /const listed = convs\.filter\(isInboxConversation\)/);
  assert.match(sidebar, /isGlobalAssistantProcessing\(\{[\s\S]*?liveProgress/);
  assert.match(sidebar, /global-assistant-entry__status[\s\S]*?处理中/);
  assert.match(sidebar, /globalAssistantProcessing \? ' is-processing'/);
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');
  assert.match(styles, /global-assistant-entry\.is-processing[\s\S]*?global-assistant-icon-pulse/);
  assert.match(styles, /global-assistant-entry__status i[\s\S]*?global-assistant-dot-pulse/);
  assert.match(header, /aria-label="切换到会话页签"/);
  assert.doesNotMatch(app, /onOpenConversations=\{\(\) => \{[\s\S]{0,120}openGlobalEntry\(\)/);
  assert.match(app, /shortcuts\.newConversation[\s\S]*?backToInbox\(\)/);
  assert.match(chat, /请先选择项目，再发起新任务/);
  assert.doesNotMatch(chat, /selectedProjectId[\s\S]{0,100}openGlobalConversation\(\)/);
  assert.match(pkg.scripts.prestart, /build:app/);
  assert.match(pkg.scripts['prestart:owner'], /build:app/);
  assert.match(pkg.scripts['build:app'], /build:renderer/);
});

test('顶栏 logo 不显示未执行和已完成，保留其他状态徽标', () => {
  const header = fs.readFileSync('app/renderer/src/components/Header.jsx', 'utf8');

  assert.match(header, /const HIDDEN_BRAND_STATES = new Set\(\['done', 'idle'\]\)/);
  assert.match(header, /selfDevState && !HIDDEN_BRAND_STATES\.has\(selfDevState\) \? <StatusBadge state=\{selfDevState\}/);
});

test('全局助理分发后停留在全局会话并使用轻量卡片', () => {
  const events = fs.readFileSync('app/renderer/src/utils/useTaskEvents.js', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const card = fs.readFileSync('app/renderer/src/components/GlobalAssistantMessage.jsx', 'utf8');
  const list = fs.readFileSync('app/renderer/src/components/ConvList.jsx', 'utf8');

  assert.match(events, /d\.originConvId[\s\S]*?reloadCurrent\(\)/);
  assert.doesNotMatch(events, /d\.originConvId[\s\S]{0,100}openConv\(d\.convId\)/);
  assert.match(chat, /conv\?\.globalEntry[\s\S]*?<GlobalAssistantMessage/);
  assert.match(chat, /if \(globalEntry\) \{[\s\S]*?item\.sending[\s\S]*?已发送，正在处理/);
  assert.match(chat, /queueDeliveryLabel\(item, conv\?\.globalEntry\)/);
  assert.match(chat, /const isEmpty = !messages\.length && !queue\.length && !running && !conv\?\.selfDev && !liveIds\.length/);
  assert.match(chat, /!conv\?\.globalEntry && !conv\?\.discussionOnly && \(conv\?\.requirementId \|\| !isEmpty[\s\S]*?<WorkspacePanel convId=\{currentConvId\}/);
  assert.match(chat, /selectedProjectId[\s\S]*?<WorkspacePanel projectId=\{selectedProjectId\}/);
  assert.match(chat, /const fixedFullAccess = conv\?\.selfDev \|\| conv\?\.globalEntry/);
  assert.match(chat, /全局助理'\}会话固定为完全访问/);
  assert.match(card, /processing \? '处理中'/);
  assert.match(card, /正在查询任务看板…/);
  assert.match(card, /global-assistant-message__processing/);
  assert.match(card, /查看项目会话/);
  assert.match(card, /确认并分发/);
  assert.match(card, /确认并分发全部/);
  assert.match(card, /pendingBatchDispatch/);
  assert.match(list, /filter\(isInboxConversation\)/);
});

test('全局助理的待拍板问题渲染为可交互选项卡片', () => {
  const card = fs.readFileSync('app/renderer/src/components/GlobalAssistantMessage.jsx', 'utf8');
  const needsInput = fs.readFileSync('app/renderer/src/components/NeedsInput.jsx', 'utf8');
  const taskCard = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const markers = fs.readFileSync('app/renderer/src/utils/markers.js', 'utf8');

  assert.match(card, /import NeedsInput from '\.\/NeedsInput\.jsx'/);
  assert.match(card, /msg\?\.status === 'needs_input'/);
  assert.match(card, /questions\?\.length \? <NeedsInput questions=\{questions\}/);
  assert.match(card, /stripMarkers\(text\)/);
  assert.match(card, /screenshots\.length/);
  assert.match(card, /查看本地截图/);
  assert.match(markers, /NEEDS_INPUT/);
  assert.match(needsInput, /需要你拍板才能继续/);
  assert.match(needsInput, /replyToMessageId: messageId/);
  assert.match(needsInput, /submitMessage\(convId/);
  assert.match(taskCard, /import NeedsInput from '\.\/NeedsInput\.jsx'/);
  assert.doesNotMatch(taskCard, /function NeedsInput/);
});

test('全局助理无法确定项目时可直接在通用会话处理', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const card = fs.readFileSync('app/renderer/src/components/GlobalAssistantMessage.jsx', 'utf8');

  // 决策没找到项目时，不再只留一句“请补充项目名称”，要给出通用会话出口。
  assert.match(main, /if \(!projectId\) \{[\s\S]*?globalRouteDecision: \{ intent: 'task', projectId: null/);
  assert.match(main, /skipUserMessage: true[\s\S]*?existingAttachments/);
  assert.match(card, /!data\.pendingDispatch\?\.projectId[\s\S]*?不进入项目，直接处理/);
  // 全局助理会话固定完全访问，通用会话才能排查本机系统。
  assert.match(main, /\(allowMerge \|\| conv\.globalEntry\) && !isSelfDev \? \{ permissionMode \}/);
});

test('全局助理不打开内置编辑器或终端', () => {
  const app = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');

  assert.match(app, /if \(!currentConvId \|\| globalEntry \|\| discussionOnly\) setCodeMode\(false\)/);
  assert.match(app, /const toggleBuiltInEditor = useCallback\(\(\) => \{\s*if \(useStore\.getState\(\)\.currentConv\?\.globalEntry\) return/);
  assert.equal((app.match(/if \(!convId \|\| currentConv\?\.globalEntry\) return/g) || []).length, 2);
  assert.match(app, /if \(!st\.currentConvId \|\| st\.currentConv\?\.globalEntry\) return/);
  assert.match(app, /const splitMode = codeMode && !requirementView && !globalEntry/);
});

test('全局助理路由可停止，超时不会再次调用完整 AI', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const store = fs.readFileSync('app/renderer/src/store.js', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const card = fs.readFileSync('app/renderer/src/components/GlobalAssistantMessage.jsx', 'utf8');

  assert.match(main, /globalRouting\.set\(extraOpts\.pendingQueueId, abortController\)/);
  assert.match(main, /timeoutMs: GLOBAL_ROUTE_TIMEOUT_MS,[\s\S]*?signal: extraOpts\.signal/);
  assert.match(main, /setTimeout\(\(\) => extraOpts\.abortController\.abort\(GLOBAL_ROUTE_TIMEOUT_REASON\), GLOBAL_ROUTE_TIMEOUT_MS\)/);
  assert.match(main, /finally \{[\s\S]*?clearTimeout\(deadline\)/);
  assert.match(main, /timedOut \? '理解请求超时（60 秒），请重试。'/);
  assert.match(main, /'msg:abortGlobalRouting'[\s\S]*?controller\.abort\(\)/);
  assert.match(main, /理解请求失败：[\s\S]*?请重试/);
  assert.match(preload, /abortGlobalRouting:.*msg:abortGlobalRouting/);
  assert.match(store, /stopGlobalRouting:[\s\S]*?abortGlobalRouting\(itemId\)/);
  assert.match(chat, /onStop=\{conv\?\.globalEntry && item\.sending/);
  assert.match(card, /window\.agent\.abort\(taskId\)/);
});

test('需求详情页双击 logo 进入 selfDev 时清空需求视图', async () => {
  const previousWindow = global.window;
  global.window = {
    agent: {
      openSelfDev: async () => ({ id: 'selfdev-conversation' }),
      listConversations: async () => [],
    },
  };
  try {
    const { useStore } = await import('../app/renderer/src/store.js');
    useStore.setState({ requirementViewId: 'requirement-a', currentConvId: null, currentConv: null });
    await useStore.getState().openSelfDev();
    assert.equal(useStore.getState().requirementViewId, null);
    assert.equal(useStore.getState().currentConvId, 'selfdev-conversation');
    assert.equal(useStore.getState().currentConv.id, 'selfdev-conversation');
  } finally {
    global.window = previousWindow;
  }
});
