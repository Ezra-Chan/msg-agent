'use strict';
const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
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
  // projects.json 同步：首次直接拷贝；已存在则增量合并——
  // 把包内新增的项目补进用户副本(按 id 去重)，并刷新顶层元数据(runAccessTypes/platforms/scaffolding 等)，
  // 但保留用户对已有项目的编辑(frequent/description/keywords/runAccess/dev)。
  try {
    const dst = path.join(dataDir, 'projects.json');
    const srcRaw = JSON.parse(fs.readFileSync(path.join(CODE_ROOT, 'projects.json'), 'utf8'));
    if (!fs.existsSync(dst)) {
      fs.copyFileSync(path.join(CODE_ROOT, 'projects.json'), dst);
    } else {
      const cur = JSON.parse(fs.readFileSync(dst, 'utf8'));
      const curProjects = Array.isArray(cur) ? cur : (cur.projects || []);
      const srcProjects = Array.isArray(srcRaw) ? srcRaw : (srcRaw.projects || []);
      const haveIds = new Set(curProjects.map((p) => p.id));
      let added = 0;
      for (const sp of srcProjects) {
        if (!haveIds.has(sp.id)) { curProjects.push(sp); added++; }
      }
      // 顶层元数据以包内为准(用户一般不编辑这些)，项目列表用合并后的
      const merged = (Array.isArray(srcRaw) ? {} : { ...srcRaw });
      merged.projects = curProjects;
      if (added > 0 || !Array.isArray(cur)) {
        fs.writeFileSync(dst, JSON.stringify(merged, null, 2), 'utf8');
      }
    }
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
const store = require('../lib/store');
const projectsStore = require('../lib/projects-store');
const updater = require('../lib/updater');

let mainWindow = null;
let scheduler = null;         // 全局唯一调度器（聊天与 inbox 共用，统一并发）
let inboxWatcher = null;      // fs.watch 句柄
const INBOX = dataPath('inbox');
const PROCESSED = path.join(INBOX, 'processed');
const VALID_EXT = new Set(['.txt', '.md', '.message']);
const inboxDone = new Set();
const running = new Map();     // msgId -> AbortController（用于打断）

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

// 从项目注册表取中文名(description 开头的【xxx】)，无则回落 projectId
function projectLabel(projectId) {
  try {
    const { loadProjects } = require('../lib/router');
    const p = loadProjects().find((x) => x.id === projectId);
    const m = ((p && p.description) || '').match(/^【([^】]+)】/);
    return (m && m[1]) || projectId;
  } catch (e) { return projectId; }
}

// 处理一条消息：路由 → (按会话)续接执行 → 存储 → 阶段事件实时推给渲染进程
let msgSeq = 0;
async function handleMessage(message, source, convId, attachmentPaths) {
  const cfg = loadConfig();
  const { execute, allowWrite } = modeToExecOpts(cfg.execMode);
  const id = `m${++msgSeq}`;

  // 会话：没传 convId(如 inbox)则新建一个对话
  let conv = convId ? store.getConversation(convId) : null;
  if (!conv) conv = store.createConversation(source === 'inbox' ? '📥 ' + store.autoTitle(message) : null);
  convId = conv.id;

  // 子节点直连：conv 有 parentId → 跳过路由，直接 --resume 该项目 subAgent
  const isChild = !!conv.parentId;
  let directDispatch = null;
  if (isChild) {
    const { loadProjects } = require('../lib/router');
    const project = loadProjects().find((p) => p.id === conv.projectId) || null;
    // 写权限跟随全局模式：full/bypass 才允许写；否则只读
    const canWrite = cfg.execMode === 'full';
    directDispatch = { project, projectId: conv.projectId, taskType: 'chat', isWrite: canWrite };
  }

  // 元会话(开发 agent 自身)：跳过路由，直连 msg-agent 项目，默认可写(acceptEdits)
  const isSelfDev = !!conv.selfDev;
  if (isSelfDev) {
    const { loadProjects } = require('../lib/router');
    let project = loadProjects().find((p) => p.id === 'msg-agent') || null;
    // 兜底：项目注册表里没有 msg-agent(如旧副本未同步)时，用本仓库根目录直接构造
    if (!project) {
      project = { id: 'msg-agent', path: CODE_ROOT, selfDev: true, capabilities: ['code', 'query'] };
    }
    directDispatch = { project, projectId: 'msg-agent', taskType: 'code', isWrite: true };
  }

  // 父会话续发：若上一条已路由到某项目，默认沿用它、直连该项目 subAgent，不再重新路由。
  // 仅当本条消息明确命中"别的项目"关键词时，才放行走正常路由(下方 else 分支)。
  let followProjectId = null;
  if (!isChild && !isSelfDev && conv.lastRoutedProject) {
    const { loadProjects, matchOtherProject } = require('../lib/router');
    const hitOther = matchOtherProject(message, conv.lastRoutedProject);
    if (!hitOther) {
      const project = loadProjects().find((p) => p.id === conv.lastRoutedProject) || null;
      if (project) {
        const canWrite = cfg.execMode === 'full';
        directDispatch = { project, projectId: conv.lastRoutedProject, taskType: 'chat', isWrite: canWrite };
        followProjectId = conv.lastRoutedProject;
      }
    }
  }

  // 合并意图识别：上一条 agent 消息是"是否合并到预发"的 needs_input，且本条回复含确认词 → 带 allowMerge
  let allowMerge = false;
  try {
    const msgs = conv.messages || [];
    const lastAgent = [...msgs].reverse().find((m) => m.role === 'agent');
    const askedMerge = lastAgent && lastAgent.status === 'needs_input'
      && (lastAgent.questions || []).some((q) => /合并|推送|预发|push|pre/i.test(q));
    const confirmed = /^(是|好|好的|合|合并|确认|推|推送|可以|ok|yes|go)\b|合并|推送|确认/i.test(message.trim());
    if (askedMerge && confirmed) allowMerge = true;
  } catch (e) {}

  // 存用户消息(含附件副本)
  const userMsg = store.appendMessage(convId, { role: 'user', text: message, attachments: [] });
  const attachments = store.copyAttachments(convId, userMsg.id, attachmentPaths || []);
  if (attachments.length) store.updateMessage(convId, userMsg.id, { attachments });

  // 先建一条 agent 占位消息，阶段进度往它身上追加
  const agentMsg = store.appendMessage(convId, { role: 'agent', text: '', status: 'running', stages: [] });

  send('task:start', { id, convId, msgId: agentMsg.id, message, source, execMode: cfg.execMode, attachments, isChild });

  const ac = new AbortController();
  running.set(id, ac);

  const r = await processMessage(message, {
    execute,
    allowWrite,
    source,
    attachments,
    signal: ac.signal,
    allowMerge,
    // 合并任务需要写权限执行 checkout/merge/push
    ...(allowMerge && !isChild && !isSelfDev ? { permissionMode: 'acceptEdits' } : {}),
    // 元会话：直连 msg-agent、全权限(bypassPermissions,跳过所有拦截)、用本会话存的 session 续接
    ...(isSelfDev ? {
      directDispatch,
      permissionMode: 'bypassPermissions',
      resumeSessionId: conv.sessionId || null,
      lockedWorkdir: conv.workdir || null,
    } : isChild ? {
      // 子节点：直连(跳过路由/写确认)，用子节点存的 session+workdir 续接
      directDispatch,
      resumeSessionId: conv.sessionId || null,
      lockedWorkdir: conv.workdir || null,
    } : followProjectId ? {
      // 父会话续发：沿用上次项目，直连并续接该项目在本会话已存的 session+workdir
      directDispatch,
      resumeSessionId: (store.getProjectSession(convId, followProjectId) || {}).sessionId || null,
      lockedWorkdir: (store.getProjectSession(convId, followProjectId) || {}).workdir || null,
    } : {
      scheduler: getScheduler(),
      // 智能续接：路由出项目后，查本对话该项目是否已有 session，有则续接
      resolveResume: (projectId) => store.getProjectSession(convId, projectId),
    }),
    // 权限模式：仅在写任务且开了 bypass 时覆盖(只读任务仍走 default 白名单)
    ...(cfg.bypass && !isSelfDev ? { permissionMode: 'bypassPermissions' } : {}),
    onStage: (stage, detail) => {
      // warn 是纯瞬时预警(临近超时)，todos 每次全量重推(实时展示即可)，这两类不持久化避免污染历史；
      // activity(subAgent 工具调用/说话)逐条持久化，任务结束/重启后仍可完整回放。
      if (stage !== 'warn' && stage !== 'todos' && stage !== 'usage') store.appendStage(convId, agentMsg.id, stage, detail);
      send('task:stage', { id, stage, detail });
      // 父会话正常路由：确定要执行(dispatching)时就先把 subAgent 子节点挂到树上，
      // 不必等整轮跑完(结束时 ensureChild 幂等，会用真实 sessionId 更新同一节点)。
      if (stage === 'dispatching' && !isChild && !isSelfDev && detail && detail.projectId) {
        try {
          store.ensureChild(convId, detail.projectId, { title: projectLabel(detail.projectId) });
          send('tree:update', {});
        } catch (e) { /* 提前挂子节点失败不阻断任务 */ }
      }
    },
  });

  running.delete(id);

  const projectId = r.decision && r.decision.projectId;

  // 更新 agent 消息落库
  const agentPatch = {
    status: r.status,
    result: r.result || null,
    reason: r.reason || null,
    questions: r.questions || null,
    file: r.file || null,
    isBackup: r.isBackup || false,
    durationMs: r.durationMs || null,
    tokensUsed: r.tokensUsed || null,
    tokenBreakdown: r.tokenBreakdown || null,
    decision: r.decision ? {
      projectId: r.decision.projectId,
      scaffold: r.decision.scaffold || null,
      taskType: r.decision.taskType,
      isWrite: r.decision.isWrite,
      confidence: r.decision.confidence,
      taskDescription: r.decision.taskDescription,
      reason: r.decision.reason,
      relatedNote: r.decision.relatedNote || null,
      scaffoldRule: r.decision.scaffoldRule || null,
    } : null,
  };
  store.updateMessage(convId, agentMsg.id, agentPatch);

  let ctxTargetConvId = null; // 本轮上下文占用记到哪个会话(元会话/子节点自身，或父节点下的项目子节点)
  if (isSelfDev) {
    // 元会话：更新自身 session(续接产生的 id)，便于下条消息继续
    if (r.sessionId) { const c = store.getConversation(convId); if (c) { c.sessionId = r.sessionId; if (r.workdir) c.workdir = r.workdir; store.saveConversation(c); } }
    store.setContextUsage(convId, r.contextTokens, r.contextWindow);
    ctxTargetConvId = convId;
  } else if (isChild) {
    // 子节点：更新自身 session(可能续接产生新 id)，并刷新父的 children 摘要
    if (r.sessionId) { const c = store.getConversation(convId); if (c) { c.sessionId = r.sessionId; if (r.workdir) c.workdir = r.workdir; store.saveConversation(c); } }
    store.setContextUsage(convId, r.contextTokens, r.contextWindow);
    ctxTargetConvId = convId;
    store.touchChild(conv.parentId, convId);
    send('tree:update', {});
  } else if (projectId && r.sessionId) {
    // 父节点：记录 projectSession(续接用) + 自动挂/更新该项目子节点，把这条 agent 消息也存进子节点
    store.updateProjectSession(convId, projectId, r.sessionId, r.workdir || null);
    // 记住父会话最近路由到的项目：下条消息默认沿用它、不再重新路由
    { const pc = store.getConversation(convId); if (pc) { pc.lastRoutedProject = projectId; store.saveConversation(pc); } }
    // 项目中文名：从 project.description 开头的【xxx】提取，无则用 projectId
    const label = projectLabel(projectId);
    // 回填父对话标题为「中文名 · 任务摘要」(仅当标题还是自动生成的，不覆盖用户自定义)
    const parentConv = store.getConversation(convId);
    if (parentConv && (!parentConv.title || parentConv.title === '新对话' || parentConv.title === store.autoTitle(message))) {
      store.setTitle(convId, store.composeTitle(label, r.decision.taskDescription || message));
    }
    const child = store.ensureChild(convId, projectId, {
      title: label, sessionId: r.sessionId, workdir: r.workdir || null,
    });
    if (child) {
      // 子节点里也留一份完整往来：用户消息 + agent 结果
      store.appendMessage(child.id, { role: 'user', text: message, attachments });
      store.appendMessage(child.id, { role: 'agent', ...agentPatch, text: '', stages: agentMsg.stages || [] });
      // 上下文占用产生在 subAgent 会话上，记到子节点
      store.setContextUsage(child.id, r.contextTokens, r.contextWindow);
      ctxTargetConvId = child.id;
      store.touchChild(convId, child.id);
    }
    send('tree:update', {});
  } else if (projectId && !isChild && !isSelfDev) {
    // 提前在 dispatching 挂过子节点，但本轮没拿到 sessionId(打断/超时/失败)：
    // 若该子节点是本轮新建的空壳(无任何消息)，清掉它，别在树上留一个点进去空白的节点。
    // 有历史消息的续接节点(续发场景)则保留。
    try {
      const parent = store.getConversation(convId);
      const entry = parent && (parent.children || []).find((c) => c.projectId === projectId);
      if (entry) {
        const childConv = store.getConversation(entry.id);
        if (childConv && !(childConv.messages || []).length) {
          store.deleteConversation(entry.id);
          send('tree:update', {});
        }
      }
    } catch (e) { /* 清理失败不阻断 */ }
  }

  const ctxConv = ctxTargetConvId ? store.getConversation(ctxTargetConvId) : null;
  send('task:done', { id, convId, msgId: agentMsg.id, status: r.status, decision: agentPatch.decision, result: r.result || null, reason: r.reason || null, file: r.file || null, isBackup: r.isBackup || false, questions: r.questions || null, durationMs: r.durationMs || null, tokensUsed: r.tokensUsed || null, tokenBreakdown: r.tokenBreakdown || null,
    ctxConvId: ctxTargetConvId || null,
    contextTokens: ctxConv ? (ctxConv.contextTokens || 0) : 0,
    contextWindow: ctxConv ? (ctxConv.contextWindow || 200000) : 200000,
  });

  // 桌面通知（复用 notify 模块，避免与终端通知重复实现）
  if (cfg.notify) {
    try { require('../lib/notify').notifyResult(r, message); } catch (e) {}
  }
  return { ...r, convId };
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
ipcMain.handle('msg:send', (e, payload) => {
  // 兼容旧签名(纯字符串)与新签名({message, convId, attachments})
  if (typeof payload === 'string') return handleMessage(payload, 'chat');
  const { message, convId, attachments } = payload || {};
  return handleMessage(message, 'chat', convId || null, attachments || []);
});
ipcMain.handle('env:info', () => ({ pathFixed: pathInfo.fixed, fallback: !!pathInfo.fallback, version: app.getVersion(), commit: (updater.readBuiltCommit() || '').slice(0, 7) }));
ipcMain.handle('open:file', (e, file) => { if (file) shell.openPath(file); });
ipcMain.handle('open:external', (e, url) => { if (url && /^https?:\/\//.test(url)) shell.openExternal(url); });

// ---- 会话 CRUD / 打断 / 选文件 ----
ipcMain.handle('conv:list', () => store.listConversations());
ipcMain.handle('conv:get', (e, id) => store.getConversation(id));
ipcMain.handle('conv:children', (e, id) => store.getChildren(id));
ipcMain.handle('conv:create', () => store.createConversation());
// 元会话(开发 agent 自身)：全局唯一，存在则复用，否则新建
ipcMain.handle('conv:selfdev', () => {
  const existing = store.listConversations().find((c) => c.selfDev);
  if (existing) return store.getConversation(existing.id);
  const c = store.createConversation('🛠 开发 msg-agent', { selfDev: true, projectId: 'msg-agent' });
  return c;
});
ipcMain.handle('conv:delete', (e, id) => { store.deleteConversation(id); return store.listConversations(); });
ipcMain.handle('conv:clear', (e, id) => store.clearConversation(id));
ipcMain.handle('conv:size', (e, id) => store.conversationSize(id));
// 压缩上下文：对该会话的 subAgent/元会话 session 跑 `/compact`，压缩后回填新的上下文用量。
// id 传当前底部展示所针对的会话(元会话自身 / 子节点自身 / 或父节点下的项目子节点)。
ipcMain.handle('conv:compact', async (e, id) => {
  const conv = store.getConversation(id);
  if (!conv) return { ok: false, error: '会话不存在' };
  if (!conv.sessionId) return { ok: false, error: '该会话还没有可压缩的历史(尚未执行过任务)' };
  const { callClaude, usageToContextTokens } = require('../lib/claude');
  const cwd = conv.workdir || CODE_ROOT;
  try {
    const res = await callClaude('/compact', {
      cwd,
      jsonOutput: true,
      permissionMode: 'default',
      resumeSessionId: conv.sessionId,
      timeoutMs: 180000,
    });
    // 压缩会新起一段被压缩后的上下文，session_id 可能变化——续接到最新的
    if (res.sessionId) { conv.sessionId = res.sessionId; store.saveConversation(conv); }
    const tokens = usageToContextTokens(res.usage);
    if (tokens > 0) store.setContextUsage(id, tokens, res.contextWindow || conv.contextWindow || 200000);
    const fresh = store.getConversation(id);
    return {
      ok: true,
      note: res.result || '',
      contextTokens: fresh ? (fresh.contextTokens || 0) : 0,
      contextWindow: fresh ? (fresh.contextWindow || 200000) : 200000,
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('projects:list', () => projectsStore.listProjects());
ipcMain.handle('projects:update', (e, id, patch) => projectsStore.updateProject(id, patch));
ipcMain.handle('update:check', () => updater.checkUpdate(loadConfig()));
ipcMain.handle('update:perform', async () => {
  const r = await updater.performUpdate(loadConfig(), (step) => send('update:progress', { step }));
  if (r.ok) { setTimeout(() => { app.relaunch(); app.quit(); }, 800); }
  return r;
});
ipcMain.handle('msg:abort', (e, taskId) => {
  const ac = running.get(taskId);
  if (ac) { ac.abort(); return true; }
  return false;
});
ipcMain.handle('dialog:pickFiles', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择要发给 subAgent 的文件',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] },
      { name: '文本/代码', extensions: ['txt', 'md', 'json', 'js', 'ts', 'tsx', 'jsx', 'vue', 'css', 'less', 'scss', 'html', 'log', 'yml', 'yaml'] },
      { name: '全部文件', extensions: ['*'] },
    ],
  });
  if (res.canceled) return [];
  return res.filePaths.map((p) => ({ name: path.basename(p), path: p, size: (() => { try { return fs.statSync(p).size; } catch (_) { return 0; } })() }));
});

app.whenReady().then(() => {
  createWindow();
  syncInboxWatch();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  // 启动后延迟清理旧归档(保留天数/个数可在设置里配)，非阻塞
  setTimeout(() => {
    try {
      const c = loadConfig();
      const n = require('../lib/results').cleanupOutputs({ maxAgeDays: c.outputsRetainDays, maxCount: c.outputsMaxCount });
      if (n > 0) console.log(`[cleanup] 清理了 ${n} 个旧归档`);
    } catch (e) {}
  }, 5000);
  // 启动后延迟自动检测更新（非阻塞，失败静默）
  setTimeout(async () => {
    try {
      const info = await updater.checkUpdate(loadConfig());
      if (info && info.hasUpdate) send('update:available', info);
    } catch (e) {}
  }, 3000);
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
