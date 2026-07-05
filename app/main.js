'use strict';
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');

// 1) 修复 PATH（必须在任何 spawn 之前）——Finder 启动拿不到 shell PATH
const { fixPath } = require('./fix-path');
const pathInfo = fixPath();

// 2) 打包环境下把可写数据目录指向 userData(asar 内只读)；开发环境用项目目录
//    必须在 require lib 模块之前设置(paths.js 会读这个 env)
const CODE_ROOT = path.join(__dirname, '..');
if (app.isPackaged) {
  const dataDir = app.getPath('userData');
  process.env.MSG_AGENT_DATA = dataDir;
  // 首次运行：把包内基线 projects.json 拷到可写目录(让用户可编辑)
  try {
    const dst = path.join(dataDir, 'projects.json');
    if (!fs.existsSync(dst)) fs.copyFileSync(path.join(CODE_ROOT, 'projects.json'), dst);
  } catch (e) {}
  // 建好可写子目录
  for (const d of ['logs', 'outputs', 'inbox', path.join('inbox', 'processed')]) {
    try { fs.mkdirSync(path.join(dataDir, d), { recursive: true }); } catch (e) {}
  }
}

// 3) 复用现有核心逻辑（此时 paths.js 已能读到 MSG_AGENT_DATA）
const { processMessage } = require('../lib/pipeline');
const { createScheduler } = require('../lib/scheduler');
const { loadConfig, saveConfig, modeToExecOpts } = require('./config');
const { dataPath } = require('../lib/paths');

let mainWindow = null;
let scheduler = null;         // 全局唯一调度器（聊天与 inbox 共用，统一并发）
let inboxWatcher = null;      // fs.watch 句柄
const INBOX = dataPath('inbox');
const PROCESSED = path.join(INBOX, 'processed');
const VALID_EXT = new Set(['.txt', '.md', '.message']);
const inboxDone = new Set();

function getScheduler() {
  const cfg = loadConfig();
  if (!scheduler) scheduler = createScheduler({ maxConcurrent: cfg.concurrent });
  return scheduler;
}

// 向渲染进程推事件
function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 780,
    title: 'msg-agent',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// 处理一条消息：调 processMessage，阶段事件实时推给渲染进程
let msgSeq = 0;
async function handleMessage(message, source) {
  const cfg = loadConfig();
  const { execute, allowWrite } = modeToExecOpts(cfg.execMode);
  const id = `m${++msgSeq}`;
  send('task:start', { id, message, source, execMode: cfg.execMode });

  const r = await processMessage(message, {
    execute,
    allowWrite,
    source,
    scheduler: getScheduler(),
    onStage: (stage, detail) => send('task:stage', { id, stage, detail }),
  });

  send('task:done', { id, status: r.status, decision: r.decision ? {
    projectId: r.decision.projectId,
    scaffold: r.decision.scaffold || null,
    taskType: r.decision.taskType,
    isWrite: r.decision.isWrite,
    confidence: r.decision.confidence,
    taskDescription: r.decision.taskDescription,
    reason: r.decision.reason,
    relatedNote: r.decision.relatedNote || null,
    scaffoldRule: r.decision.scaffoldRule || null,
  } : null, result: r.result || null, reason: r.reason || null, file: r.file || null, isBackup: r.isBackup || false });

  // 桌面通知（复用 notify 模块，避免与终端通知重复实现）
  if (cfg.notify) {
    try { require('../lib/notify').notifyResult(r, message); } catch (e) {}
  }
  return r;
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

// ---- IPC ----
ipcMain.handle('config:get', () => loadConfig());
ipcMain.handle('config:set', (e, patch) => {
  const cfg = saveConfig({ ...loadConfig(), ...patch });
  // 并发数变了要重建调度器（仅在空闲时安全，这里简单重建）
  if (patch.concurrent) scheduler = createScheduler({ maxConcurrent: cfg.concurrent });
  syncInboxWatch();
  return cfg;
});
ipcMain.handle('msg:send', (e, message) => handleMessage(message, 'chat'));
ipcMain.handle('env:info', () => ({ pathFixed: pathInfo.fixed, fallback: !!pathInfo.fallback }));
ipcMain.handle('open:file', (e, file) => { if (file) shell.openPath(file); });

app.whenReady().then(() => {
  createWindow();
  syncInboxWatch();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
