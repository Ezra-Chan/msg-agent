'use strict';

const { app, BrowserWindow, ipcMain, screen } = require('electron');
const { existsSync } = require('fs');
const { spawn } = require('child_process');
const path = require('path');
const TASK_STAGE = Object.freeze(require('../lib/task-stages.json'));

const COMPLETED_VISIBLE_MS = 6000;
const WINDOW_WIDTH = 512;
const WINDOW_HEIGHT = 60;
const STICKY_STATUSES = new Set(['needs_input', 'awaiting_orchestration', 'low_confidence']);
const STATUS_META = {
  executed: { tone: 'success', label: '已完成' },
  chat: { tone: 'success', label: '已回复' },
  memory_saved: { tone: 'success', label: '已记忆' },
  needs_input: { tone: 'warning', label: '需拍板' },
  awaiting_orchestration: { tone: 'warning', label: '待确认' },
  low_confidence: { tone: 'warning', label: '待确认' },
  aborted: { tone: 'error', label: '已打断' },
  dispatch_error: { tone: 'error', label: '执行失败' },
  route_error: { tone: 'error', label: '路由失败' },
  no_match: { tone: 'error', label: '未匹配项目' },
  skipped_write: { tone: 'warning', label: '已跳过写入' },
};

function compactText(value, maxLength) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function stageText(stage, detail, reviewing = false) {
  if (typeof detail === 'string') return compactText(detail, 30);
  if (detail && typeof detail === 'object') {
    const text = detail.label || detail.text || detail.message || detail.name;
    if (text) return compactText(text, 30);
  }
  const labels = {
    route: '正在识别项目',
    dispatch: '正在启动执行',
    session: '会话已连接',
    activity: reviewing ? '正在验收' : '正在执行',
    result: '正在整理结果',
    warn: reviewing ? '验收中有提示' : '执行中有提示',
  };
  return labels[stage] || (reviewing ? '正在验收' : '正在处理');
}

function createNotchController({ openMainWindow }) {
  if (process.platform !== 'darwin') return { handleTaskEvent() {}, setEnabled() {} };

  const sessions = new Map();
  const removalTimers = new Map();
  let currentPayload = null;
  let notchWindow = null;
  let nativeHelper = null;
  let isQuitting = false;
  let enabled = true;

  function targetDisplay() {
    return screen.getAllDisplays().find((display) => display.internal) || screen.getPrimaryDisplay();
  }

  function positionWindow() {
    if (!notchWindow || notchWindow.isDestroyed()) return;
    const display = targetDisplay();
    const x = Math.round(display.bounds.x + (display.bounds.width - WINDOW_WIDTH) / 2);
    notchWindow.setBounds({ x, y: display.bounds.y, width: WINDOW_WIDTH, height: WINDOW_HEIGHT });
  }

  function clearFinishedSessions() {
    for (const [id, session] of sessions) {
      if (session.running) continue;
      clearRemovalTimer(id);
      sessions.delete(id);
    }
  }

  function handleOpen() {
    openMainWindow();
    clearFinishedSessions();
    render();
  }

  function helperPath() {
    if (app.isPackaged) return path.join(process.resourcesPath, 'notch-helper');
    return path.join(__dirname, 'native', 'bin', 'notch-helper');
  }

  function createNativeHelper() {
    const executable = helperPath();
    if (!existsSync(executable)) return false;

    const child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    let output = '';
    nativeHelper = child;

    child.stdout.setEncoding('utf8');
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk) => {
      output += chunk;
      let newlineIndex = output.indexOf('\n');
      while (newlineIndex >= 0) {
        const line = output.slice(0, newlineIndex);
        output = output.slice(newlineIndex + 1);
        try {
          const event = JSON.parse(line);
          if (event.event === 'open') handleOpen();
        } catch (_) {}
        newlineIndex = output.indexOf('\n');
      }
    });
    child.once('error', () => {
      if (nativeHelper === child) nativeHelper = null;
      if (!isQuitting) activateFallback();
    });
    child.once('exit', () => {
      if (nativeHelper === child) nativeHelper = null;
      if (!isQuitting) activateFallback();
    });
    return true;
  }

  function createFallbackWindow() {
    if (notchWindow && !notchWindow.isDestroyed()) return;
    notchWindow = new BrowserWindow({
      width: WINDOW_WIDTH,
      height: WINDOW_HEIGHT,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      roundedCorners: false,
      webPreferences: {
        preload: path.join(__dirname, 'notch-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    notchWindow.setAlwaysOnTop(true, 'main-menu', 3);
    notchWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    notchWindow.setIgnoreMouseEvents(true, { forward: true });
    notchWindow.loadFile(path.join(__dirname, 'notch.html'));
    notchWindow.webContents.on('did-finish-load', () => {
      if (currentPayload) notchWindow.webContents.send('notch:status', currentPayload);
    });
    positionWindow();
  }

  function activateFallback() {
    if (nativeHelper || isQuitting) return;
    createFallbackWindow();
    if (currentPayload) sendPayload(currentPayload);
  }

  function sendPayload(payload) {
    currentPayload = payload;
    if (nativeHelper && nativeHelper.stdin.writable) {
      nativeHelper.stdin.write(`${JSON.stringify({ command: 'status', payload })}\n`);
      return;
    }
    if (!notchWindow || notchWindow.isDestroyed() || notchWindow.webContents.isLoading()) return;
    notchWindow.webContents.send('notch:status', payload);
    if (!payload.visible) {
      notchWindow.hide();
      return;
    }
    positionWindow();
    if (!notchWindow.isVisible()) notchWindow.showInactive();
  }

  function render() {
    if (!enabled) {
      sendPayload({ visible: false });
      return;
    }
    const all = [...sessions.values()];
    const active = all.filter((session) => session.running);
    const selected = (active.length ? active : all)
      .sort((left, right) => right.updatedAt - left.updatedAt)[0];

    if (!selected) {
      sendPayload({ visible: false });
      return;
    }

    sendPayload({
      visible: true,
      tone: selected.tone,
      label: active.length > 1 ? `${selected.label} · ${active.length}` : selected.label,
      message: selected.message,
      detail: selected.detail,
      activeCount: active.length,
    });
  }

  function clearRemovalTimer(id) {
    const timer = removalTimers.get(id);
    if (timer) clearTimeout(timer);
    removalTimers.delete(id);
  }

  function handleTaskEvent(channel, payload = {}) {
    if (!channel.startsWith('task:') || !payload.id) return;

    if (channel === 'task:start') {
      clearFinishedSessions();
      clearRemovalTimer(payload.id);
      sessions.set(payload.id, {
        id: payload.id,
        convId: payload.convId,
        running: true,
        stage: null,
        tone: 'running',
        label: '执行中',
        message: compactText(payload.message, 34) || '新会话',
        detail: '正在处理',
        updatedAt: Date.now(),
      });
      render();
      return;
    }

    const session = sessions.get(payload.id);
    if (!session) return;

    if (channel === 'task:stage') {
      if (payload.stage === TASK_STAGE.REVIEWING) {
        session.stage = TASK_STAGE.REVIEWING;
        session.tone = 'running';
        session.label = '验收中';
      } else if (payload.stage === TASK_STAGE.REVIEW_FIXING || payload.stage === TASK_STAGE.REVIEWED) {
        session.stage = payload.stage;
        session.tone = 'running';
        session.label = '执行中';
      }
      session.detail = stageText(payload.stage, payload.detail, session.stage === TASK_STAGE.REVIEWING);
      session.updatedAt = Date.now();
      render();
      return;
    }

    if (channel === 'task:done') {
      const meta = STATUS_META[payload.status] || { tone: 'success', label: '已结束' };
      session.running = false;
      session.tone = meta.tone;
      session.label = meta.label;
      session.detail = compactText(payload.reason || (payload.result && payload.result.summary), 30) || meta.label;
      session.updatedAt = Date.now();
      clearRemovalTimer(payload.id);
      if (!STICKY_STATUSES.has(payload.status)) {
        removalTimers.set(payload.id, setTimeout(() => {
          sessions.delete(payload.id);
          removalTimers.delete(payload.id);
          render();
        }, COMPLETED_VISIBLE_MS));
      }
      render();
    }
  }

  ipcMain.on('notch:open', handleOpen);
  ipcMain.on('notch:interactive', (event, interactive) => {
    if (!notchWindow || notchWindow.isDestroyed() || event.sender !== notchWindow.webContents) return;
    notchWindow.setIgnoreMouseEvents(!interactive, { forward: true });
  });
  const reposition = () => positionWindow();
  screen.on('display-added', reposition);
  screen.on('display-removed', reposition);
  screen.on('display-metrics-changed', reposition);
  function setEnabled(nextEnabled) {
    enabled = !!nextEnabled;
    render();
  }

  app.once('before-quit', () => {
    isQuitting = true;
    if (nativeHelper) nativeHelper.kill();
  });

  if (!createNativeHelper()) createFallbackWindow();

  return { handleTaskEvent, setEnabled };
}

module.exports = { createNotchController };
