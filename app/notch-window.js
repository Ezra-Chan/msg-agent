'use strict';

const path = require('path');
const { BrowserWindow, ipcMain, screen } = require('electron');

const COMPLETED_VISIBLE_MS = 6000;
const WINDOW_WIDTH = 420;
const WINDOW_HEIGHT = 82;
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

function stageText(stage, detail) {
  if (typeof detail === 'string') return compactText(detail, 30);
  if (detail && typeof detail === 'object') {
    const text = detail.label || detail.text || detail.message || detail.name;
    if (text) return compactText(text, 30);
  }
  const labels = {
    route: '正在识别项目',
    dispatch: '正在启动执行',
    session: '会话已连接',
    activity: '正在执行',
    result: '正在整理结果',
    warn: '执行中有提示',
  };
  return labels[stage] || '正在处理';
}

function createNotchController({ openMainWindow }) {
  if (process.platform !== 'darwin') return { handleTaskEvent() {} };

  const sessions = new Map();
  const removalTimers = new Map();
  let currentPayload = null;
  let notchWindow = null;

  function targetDisplay() {
    return screen.getAllDisplays().find((display) => display.internal) || screen.getPrimaryDisplay();
  }

  function positionWindow() {
    if (!notchWindow || notchWindow.isDestroyed()) return;
    const display = targetDisplay();
    const x = Math.round(display.bounds.x + (display.bounds.width - WINDOW_WIDTH) / 2);
    notchWindow.setBounds({ x, y: display.bounds.y, width: WINDOW_WIDTH, height: WINDOW_HEIGHT });
  }

  function sendPayload(payload) {
    currentPayload = payload;
    if (!notchWindow || notchWindow.isDestroyed() || notchWindow.webContents.isLoading()) return;
    notchWindow.webContents.send('notch:status', payload);
  }

  function render() {
    const all = [...sessions.values()];
    const active = all.filter((session) => session.running);
    const selected = (active.length ? active : all)
      .sort((left, right) => right.updatedAt - left.updatedAt)[0];

    if (!selected) {
      sendPayload({ visible: false });
      if (notchWindow && !notchWindow.isDestroyed()) notchWindow.hide();
      return;
    }

    const payload = {
      visible: true,
      tone: selected.tone,
      label: active.length > 1 ? `${active.length} 个会话执行中` : selected.label,
      message: selected.message,
      detail: selected.detail,
      activeCount: active.length,
    };
    sendPayload(payload);
    positionWindow();
    if (!notchWindow.isVisible()) notchWindow.showInactive();
  }

  function clearRemovalTimer(id) {
    const timer = removalTimers.get(id);
    if (timer) clearTimeout(timer);
    removalTimers.delete(id);
  }

  function handleTaskEvent(channel, payload = {}) {
    if (!channel.startsWith('task:') || !payload.id) return;

    if (channel === 'task:start') {
      for (const [id, previous] of sessions) {
        if (previous.convId !== payload.convId) continue;
        clearRemovalTimer(id);
        sessions.delete(id);
      }
      clearRemovalTimer(payload.id);
      sessions.set(payload.id, {
        id: payload.id,
        convId: payload.convId,
        running: true,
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
      session.detail = stageText(payload.stage, payload.detail);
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
    webPreferences: {
      preload: path.join(__dirname, 'notch-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  notchWindow.setAlwaysOnTop(true, 'screen-saver', 1);
  notchWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  notchWindow.loadFile(path.join(__dirname, 'notch.html'));
  notchWindow.webContents.on('did-finish-load', () => {
    if (currentPayload) notchWindow.webContents.send('notch:status', currentPayload);
  });
  positionWindow();

  const reposition = () => positionWindow();
  screen.on('display-added', reposition);
  screen.on('display-removed', reposition);
  screen.on('display-metrics-changed', reposition);
  ipcMain.on('notch:open', () => {
    openMainWindow();
    for (const [id, session] of sessions) {
      if (session.running) continue;
      clearRemovalTimer(id);
      sessions.delete(id);
    }
    render();
  });

  return { handleTaskEvent };
}

module.exports = { createNotchController };
