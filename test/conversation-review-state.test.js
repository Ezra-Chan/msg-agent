'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createRequire } = require('node:module');

test('验收期间工具动作、文本、会话、用量与警告不覆盖验收状态', async () => {
  const { TASK_STAGE, advanceTaskStage } = await import('../app/renderer/src/constants/taskStages.js');
  let stage = advanceTaskStage(null, TASK_STAGE.REVIEWING);
  for (const progressStage of [TASK_STAGE.ACTIVITY, TASK_STAGE.TEXT, TASK_STAGE.SESSION, TASK_STAGE.USAGE, TASK_STAGE.WARN, TASK_STAGE.TODOS, TASK_STAGE.MEMORY_HIT, TASK_STAGE.WORKER]) {
    stage = advanceTaskStage(stage, progressStage);
    assert.equal(stage, TASK_STAGE.REVIEWING);
  }
  assert.equal(advanceTaskStage(stage, TASK_STAGE.REVIEW_FIXING), TASK_STAGE.REVIEW_FIXING);
  assert.equal(advanceTaskStage(stage, TASK_STAGE.REVIEWED), TASK_STAGE.REVIEWED);
  assert.equal(advanceTaskStage(stage, null), null);
});

test('恢复运行任务时从完整事件记录还原验收阶段', async () => {
  const { TASK_STAGE, advanceTaskStage } = await import('../app/renderer/src/constants/taskStages.js');
  const events = [TASK_STAGE.ROUTED, TASK_STAGE.REVIEWING, TASK_STAGE.ACTIVITY, TASK_STAGE.TEXT, TASK_STAGE.WARN, TASK_STAGE.WORKER];
  assert.equal(events.reduce(advanceTaskStage, null), TASK_STAGE.REVIEWING);
  assert.equal([...events, TASK_STAGE.REVIEW_FIXING, TASK_STAGE.ACTIVITY].reduce(advanceTaskStage, null), TASK_STAGE.REVIEW_FIXING);
});

test('进行中筛选包含执行中与验收中，不包含已结束会话', async () => {
  const { TASK_STAGE } = await import('../app/renderer/src/constants/taskStages.js');
  const { CONVERSATION_STATE, deriveState, isActiveState } = await import('../app/renderer/src/utils/convStatus.mjs');
  const reviewing = deriveState(true, 'executed', false, TASK_STAGE.REVIEWING);
  const running = deriveState(true, 'executed', false, TASK_STAGE.REVIEW_FIXING);
  assert.equal(reviewing, CONVERSATION_STATE.REVIEWING);
  assert.equal(running, CONVERSATION_STATE.RUNNING);
  assert.equal(isActiveState(reviewing), true);
  assert.equal(isActiveState(running), true);
  assert.equal(isActiveState(deriveState(false, 'executed', false, TASK_STAGE.REVIEWING)), false);
  assert.equal(isActiveState(deriveState(false, 'needs_input')), false);
  assert.equal(deriveState(false, 'running'), CONVERSATION_STATE.ERROR);
  assert.equal(deriveState(false, null, true), CONVERSATION_STATE.IDLE);
});

test('会话状态更新与任务订阅使用统一阶段与进行中判断', async () => {
  const { useStore } = await import('../app/renderer/src/store.js');
  const { TASK_STAGE } = await import('../app/renderer/src/constants/taskStages.js');
  const { deriveState, isActiveState, CONVERSATION_STATE } = await import('../app/renderer/src/utils/convStatus.mjs');
  const taskId = 'review-state-test';
  useStore.getState().setTaskStage(taskId, TASK_STAGE.REVIEWING);
  useStore.getState().setTaskStage(taskId, TASK_STAGE.TEXT);
  useStore.getState().setTaskStage(taskId, TASK_STAGE.ACTIVITY);
  useStore.getState().setTaskStage(taskId, TASK_STAGE.WORKER);
  const stage = useStore.getState().taskStageById[taskId];
  assert.equal(stage, TASK_STAGE.REVIEWING);
  assert.equal(deriveState(true, 'executed', false, stage), CONVERSATION_STATE.REVIEWING);
  assert.equal(isActiveState(deriveState(true, 'executed', false, stage)), true);
  useStore.getState().setTaskStage(taskId, null);
  assert.equal(useStore.getState().taskStageById[taskId], undefined);
  const list = fs.readFileSync('app/renderer/src/components/ConvList.jsx', 'utf8');
  const events = fs.readFileSync('app/renderer/src/utils/useTaskEvents.js', 'utf8');
  assert.match(list, /statusFilter === 'active' && !isActiveState\(conversation\._state\)/);
  // 验收中同样是「进行中」：保持高亮行样式，且不能标记为已完成。
  assert.match(list, /!isActiveState\(conversation\._state\) && conversation\._state !== 'done'/);
  assert.match(list, /isActiveState\(conversation\._state\) \? ' conv-row-running' : ''/);
  assert.match(events, /events\.reduce\(\(stage, event\) => advanceTaskStage\(stage, event\.stage\), null\)/);
});

test('编排验收阶段落库后可在刷新页面时还原会话状态', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');
  const handler = source.slice(source.indexOf("ipcMain.handle('orchestration:start'"));
  assert.match(handler, /onStage: \(evt, detail\) => \{\s*if \(\[TASK_STAGE\.REVIEWING, TASK_STAGE\.REVIEW_FIXING, TASK_STAGE\.REVIEWED\]\.includes\(evt\)\) \{\s*store\.appendStage\(convId, msgId, evt, detail\)/);
});

function loadNotchController() {
  const payloads = [];
  const sourcePath = path.resolve('app/notch-window.js');
  const localRequire = createRequire(sourcePath);
  class BrowserWindow {
    constructor() {
      this.webContents = {
        on() {},
        isLoading: () => false,
        send: (channel, payload) => payloads.push(payload),
      };
    }
    isDestroyed() { return false; }
    isVisible() { return true; }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents() {}
    loadFile() {}
    setBounds() {}
    hide() {}
  }
  const display = { internal: true, bounds: { x: 0, y: 0, width: 1600 } };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(sourcePath, 'utf8'), {
    module,
    __dirname: path.dirname(sourcePath),
    process: { platform: 'darwin' },
    Date,
    setTimeout: () => 1,
    clearTimeout() {},
    require: (name) => {
      if (name === 'electron') return {
        app: { once() {}, isPackaged: false },
        ipcMain: { on() {} },
        BrowserWindow,
        screen: { getAllDisplays: () => [display], on() {} },
      };
      if (name === 'fs') return { existsSync: () => false };
      return localRequire(name);
    },
  });
  return { controller: module.exports.createNotchController({ openMainWindow() {} }), payloads };
}

test('灵动岛持续显示验收中，修复和完成后切换状态', () => {
  const TASK_STAGE = require('../lib/task-stages.json');
  const { controller, payloads } = loadNotchController();
  const emit = (stage, detail) => controller.handleTaskEvent('task:stage', { id: 'task-1', stage, detail });
  controller.handleTaskEvent('task:start', { id: 'task-1', convId: 'conv-1', message: '验收任务' });
  assert.equal(payloads.at(-1).label, '执行中');
  emit(TASK_STAGE.REVIEWING);
  assert.equal(payloads.at(-1).label, '验收中');
  emit(TASK_STAGE.ACTIVITY);
  assert.equal(payloads.at(-1).label, '验收中');
  assert.equal(payloads.at(-1).detail, '正在验收');
  emit(TASK_STAGE.WORKER, { inner: { stage: TASK_STAGE.ACTIVITY } });
  assert.equal(payloads.at(-1).label, '验收中');
  emit(TASK_STAGE.WARN);
  assert.equal(payloads.at(-1).detail, '验收中有提示');
  emit(TASK_STAGE.REVIEW_FIXING);
  assert.equal(payloads.at(-1).label, '执行中');
  emit(TASK_STAGE.WORKER, { workers: [{ status: 'running' }] });
  assert.equal(payloads.at(-1).label, '执行中');
  emit(TASK_STAGE.REVIEWING);
  assert.equal(payloads.at(-1).label, '验收中');
  emit(TASK_STAGE.REVIEWED);
  assert.equal(payloads.at(-1).label, '执行中');
  controller.handleTaskEvent('task:done', { id: 'task-1', status: 'executed' });
  assert.equal(payloads.at(-1).label, '已完成');
});

test('多会话并行时灵动岛显示当前会话的验收状态而不是固定执行中', () => {
  const TASK_STAGE = require('../lib/task-stages.json');
  const { controller, payloads } = loadNotchController();
  controller.handleTaskEvent('task:start', { id: 'task-1', convId: 'conv-1' });
  controller.handleTaskEvent('task:start', { id: 'task-2', convId: 'conv-2' });
  controller.handleTaskEvent('task:stage', { id: 'task-1', stage: TASK_STAGE.REVIEWING });
  controller.handleTaskEvent('task:stage', { id: 'task-2', stage: TASK_STAGE.REVIEWING });
  assert.equal(payloads.at(-1).label, '验收中 · 2');
  assert.equal(payloads.at(-1).activeCount, 2);
});
