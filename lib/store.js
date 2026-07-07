'use strict';
// 会话持久化：类 Claude desktop 的多对话存储。
// - 每个对话一个 JSON 文件：conversations/<convId>.json（含全部消息+阶段+附件引用）
// - 一个轻量索引：conversations/index.json（列表用的摘要，避免读全部对话）
// - 附件副本：attachments/<convId>/<msgId>/<file>（复制一份，便于统计空间/整体删除/防原文件失效）
// 只在 app 层使用；CLI/watch 不碰，保持简洁。

const fs = require('fs');
const path = require('path');
const { dataPath, ensureDir } = require('./paths');

const CONV_DIR = dataPath('conversations');
const ATTACH_DIR = dataPath('attachments');
const INDEX = path.join(CONV_DIR, 'index.json');

function now() { return Date.now(); }

// 生成简单唯一 id（时间戳 + 随机后缀），无外部依赖
let seq = 0;
function genId(prefix) {
  seq = (seq + 1) % 100000;
  return `${prefix}${now().toString(36)}${seq.toString(36)}`;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}
function writeJson(file, obj) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}

function convPath(id) { return path.join(CONV_DIR, `${id}.json`); }

// ---- 索引 ----
function loadIndex() { return readJson(INDEX, { conversations: [] }); }
function saveIndex(idx) { writeJson(INDEX, idx); }

// 从对话对象生成索引摘要
function summarize(conv) {
  return {
    id: conv.id,
    title: conv.title || '新对话',
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
    msgCount: (conv.messages || []).length,
    lastProject: lastProjectOf(conv),
    lastStatus: lastStatusOf(conv),
    selfDev: !!conv.selfDev,
    children: (conv.children || []).map((c) => ({
      id: c.id, projectId: c.projectId, title: c.title, msgCount: c.msgCount || 0, updatedAt: c.updatedAt,
      lastStatus: c.lastStatus || null,
    })),
  };
}

// 会话最后一条 agent 消息的持久化状态(供列表区分执行中/完成/需拍板/出错)。
// 内存里正跑的任务另由前端 runningByConv 叠加，这里只反映落盘状态。
function lastStatusOf(conv) {
  const msgs = conv.messages || [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role === 'agent' && msgs[i].status) return msgs[i].status;
  }
  return null;
}

function lastProjectOf(conv) {
  const msgs = conv.messages || [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const d = msgs[i].decision;
    if (d && d.projectId) return d.projectId;
  }
  return null;
}

// 更新索引里某对话的摘要（不存在则追加），并按 updatedAt 倒序
// 只有父节点(parentId==null)进顶层索引；子节点靠父的 children[] 展开，不进列表
function touchIndex(conv) {
  if (conv.parentId) return;
  const idx = loadIndex();
  const s = summarize(conv);
  const i = idx.conversations.findIndex((c) => c.id === conv.id);
  if (i >= 0) idx.conversations[i] = s;
  else idx.conversations.push(s);
  idx.conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  saveIndex(idx);
}

// ---- 对话 CRUD ----
function listConversations() {
  return loadIndex().conversations || [];
}

function getConversation(id) {
  const conv = readJson(convPath(id), null);
  if (conv) {
    // 旧数据兼容：补默认字段
    if (!Array.isArray(conv.children)) conv.children = [];
    if (conv.parentId === undefined) conv.parentId = null;
  }
  return conv;
}

function createConversation(title, extra) {
  const conv = {
    id: genId('c'),
    title: title || '新对话',
    createdAt: now(),
    updatedAt: now(),
    parentId: (extra && extra.parentId) || null,   // 父对话为 null；子节点指向父 id
    projectId: (extra && extra.projectId) || null,  // 子节点：所属项目
    sessionId: (extra && extra.sessionId) || null,  // 子节点：直连的 subAgent 会话
    workdir: (extra && extra.workdir) || null,       // 子节点：subAgent 工作目录
    selfDev: (extra && extra.selfDev) || false,      // 元会话：开发 agent 自身，固定直连 msg-agent
    projectSessions: {},   // { projectId: { sessionId, workdir } } —— 父节点路由续接用
    children: [],          // 子节点摘要 [{ id, projectId, title, sessionId, workdir, updatedAt }]
    messages: [],
  };
  writeJson(convPath(conv.id), conv);
  touchIndex(conv);
  return conv;
}

function saveConversation(conv) {
  conv.updatedAt = now();
  writeJson(convPath(conv.id), conv);
  touchIndex(conv);
  return conv;
}

// 首条用户消息 → 自动标题（截断，去换行）
function autoTitle(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 24);
  return t || '新对话';
}

// 路由后回填父对话标题：「项目中文名 · 任务摘要」
// projectLabel 优先中文名(调用方从 description 的【】提取)，无则 projectId
function composeTitle(projectLabel, summary) {
  const label = String(projectLabel || '').trim();
  const sum = String(summary || '').replace(/\s+/g, ' ').trim().slice(0, 20);
  if (label && sum) return `${label} · ${sum}`;
  return label || sum || '新对话';
}

// 更新对话标题(并同步索引)
function setTitle(convId, title) {
  const conv = getConversation(convId);
  if (!conv || !title) return;
  conv.title = title;
  saveConversation(conv);
}

// 追加一条消息，返回消息对象（含生成的 id）
function appendMessage(convId, msg) {
  const conv = getConversation(convId);
  if (!conv) return null;
  const m = {
    id: msg.id || genId('m'),
    role: msg.role || 'agent',
    text: msg.text || '',
    attachments: msg.attachments || [],
    status: msg.status || null,
    decision: msg.decision || null,
    result: msg.result || null,
    questions: msg.questions || null,
    reason: msg.reason || null,
    file: msg.file || null,
    isBackup: msg.isBackup || false,
    stages: msg.stages || [],
    ts: msg.ts || now(),
  };
  conv.messages.push(m);
  // 首条用户消息且标题仍是默认 → 用它做标题
  if (m.role === 'user' && (conv.title === '新对话' || !conv.title)) {
    conv.title = autoTitle(m.text);
  }
  saveConversation(conv);
  return m;
}

// 局部更新某条消息（合并 patch）；stages 用追加语义由调用方自己 push 后整体传入
function updateMessage(convId, msgId, patch) {
  const conv = getConversation(convId);
  if (!conv) return null;
  const m = conv.messages.find((x) => x.id === msgId);
  if (!m) return null;
  Object.assign(m, patch);
  saveConversation(conv);
  return m;
}

// 往某消息追加一个阶段事件
function appendStage(convId, msgId, stage, detail) {
  const conv = getConversation(convId);
  if (!conv) return;
  const m = conv.messages.find((x) => x.id === msgId);
  if (!m) return;
  if (!Array.isArray(m.stages)) m.stages = [];
  m.stages.push({ stage, detail: detail || {}, ts: now() });
  saveConversation(conv);
}

// 记录/更新某项目在本对话的 subAgent 会话（续接用）
function updateProjectSession(convId, projectId, sessionId, workdir) {
  if (!projectId || !sessionId) return;
  const conv = getConversation(convId);
  if (!conv) return;
  if (!conv.projectSessions) conv.projectSessions = {};
  conv.projectSessions[projectId] = { sessionId, workdir: workdir || null, updatedAt: now() };
  saveConversation(conv);
}

// 取某项目在本对话已有的会话（用于决定是否 --resume）
function getProjectSession(convId, projectId) {
  const conv = getConversation(convId);  if (!conv || !conv.projectSessions) return null;
  return conv.projectSessions[projectId] || null;
}

// 记录某对话最近一次的上下文占用（token 数 + 窗口大小），供底部展示百分比。
// 主会话与子节点(subAgent)都是独立 conv 文件，通用。
function setContextUsage(convId, tokens, window) {
  const conv = getConversation(convId);
  if (!conv) return;
  const t = Number(tokens) || 0;
  if (t <= 0) return; // 拿不到用量就不覆盖旧值
  conv.contextTokens = t;
  conv.contextWindow = Number(window) || 200000;
  conv.contextAt = now();
  saveConversation(conv);
}

// ---- 子节点（subAgent 树）----
// 在父对话下按 projectId 找/建子节点。子节点是独立 conv 文件(带 parentId/projectId/sessionId/workdir)。
// 返回子 conv。同一项目在同一父下只建一个。
function ensureChild(parentId, projectId, info) {
  info = info || {};
  const parent = getConversation(parentId);
  if (!parent) return null;
  if (!Array.isArray(parent.children)) parent.children = [];
  let entry = parent.children.find((c) => c.projectId === projectId);
  let child;
  if (entry) {
    child = getConversation(entry.id);
    // 更新会话信息(可能拿到新的 sessionId)
    if (child) {
      if (info.sessionId) child.sessionId = info.sessionId;
      if (info.workdir) child.workdir = info.workdir;
      saveConversation(child);
    }
  } else {
    child = createConversation(info.title || projectId, {
      parentId, projectId, sessionId: info.sessionId || null, workdir: info.workdir || null,
    });
    entry = { id: child.id, projectId, title: child.title, sessionId: child.sessionId, workdir: child.workdir, msgCount: 0, updatedAt: now() };
    parent.children.push(entry);
  }
  // 同步摘要
  entry.sessionId = child ? child.sessionId : info.sessionId || null;
  entry.workdir = child ? child.workdir : info.workdir || null;
  entry.updatedAt = now();
  entry.msgCount = child ? (child.messages || []).length : 0;
  saveConversation(parent);
  return child;
}

// 更新父 children[] 里某子节点的摘要（消息数/时间/标题）
function touchChild(parentId, childId) {
  const parent = getConversation(parentId);
  if (!parent || !Array.isArray(parent.children)) return;
  const entry = parent.children.find((c) => c.id === childId);
  if (!entry) return;
  const child = getConversation(childId);
  if (child) {
    entry.title = child.title;
    entry.sessionId = child.sessionId;
    entry.workdir = child.workdir;
    entry.msgCount = (child.messages || []).length;
    entry.updatedAt = child.updatedAt;
    entry.lastStatus = lastStatusOf(child);
  }
  saveConversation(parent);
}

// 取父的子节点摘要列表（树渲染用）
function getChildren(parentId) {
  const parent = getConversation(parentId);
  return (parent && parent.children) || [];
}


// ---- 删除 ----
function rmrf(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) {}
}

function deleteConversation(id) {
  const conv = getConversation(id);
  // 级联删子节点(conv 文件 + 附件)
  if (conv && Array.isArray(conv.children)) {
    for (const c of conv.children) {
      rmrf(convPath(c.id));
      rmrf(path.join(ATTACH_DIR, c.id));
    }
  }
  rmrf(convPath(id));
  rmrf(path.join(ATTACH_DIR, id));  // 连带删附件副本
  // 若删的是子节点，从父的 children[] 摘除
  if (conv && conv.parentId) {
    const parent = getConversation(conv.parentId);
    if (parent && Array.isArray(parent.children)) {
      parent.children = parent.children.filter((c) => c.id !== id);
      saveConversation(parent);
    }
  }
  const idx = loadIndex();
  idx.conversations = (idx.conversations || []).filter((c) => c.id !== id);
  saveIndex(idx);
}


// 清空会话内容但保留会话本身：清消息/session/上下文用量/子节点/项目会话，附件副本一并清理。
function clearConversation(id) {
  const conv = getConversation(id);
  if (!conv) return null;
  if (Array.isArray(conv.children)) {
    const idx = loadIndex();
    for (const c of conv.children) {
      rmrf(convPath(c.id));
      rmrf(path.join(ATTACH_DIR, c.id));
      idx.conversations = (idx.conversations || []).filter((x) => x.id !== c.id);
    }
    saveIndex(idx);
  }
  rmrf(path.join(ATTACH_DIR, id));
  conv.messages = [];
  conv.children = [];
  conv.projectSessions = {};
  conv.sessionId = null;
  if (!conv.selfDev) conv.workdir = null;
  delete conv.lastRoutedProject;
  delete conv.contextTokens;
  delete conv.contextWindow;
  delete conv.contextAt;
  saveConversation(conv);
  return conv;
}

// ---- 空间占用 ----
function dirSize(p) {
  let total = 0;
  let entries;
  try { entries = fs.readdirSync(p, { withFileTypes: true }); } catch (e) { return 0; }
  for (const e of entries) {
    const full = path.join(p, e.name);
    if (e.isDirectory()) total += dirSize(full);
    else { try { total += fs.statSync(full).size; } catch (_) {} }
  }
  return total;
}

function ownSize(id) {
  let bytes = 0;
  try { bytes += fs.statSync(convPath(id)).size; } catch (e) {}
  bytes += dirSize(path.join(ATTACH_DIR, id));
  return bytes;
}

// 当前对话占用：自身(JSON + 附件) + 所有子节点(递归)
function conversationSize(id) {
  let bytes = ownSize(id);
  const conv = getConversation(id);
  if (conv && Array.isArray(conv.children)) {
    for (const c of conv.children) bytes += ownSize(c.id);
  }
  return bytes;
}

// ---- 附件 ----
// 把用户选的文件复制到 attachments/<convId>/<msgId>/，返回 [{name, path, size}]
function copyAttachments(convId, msgId, filePaths) {
  if (!Array.isArray(filePaths) || !filePaths.length) return [];
  const destDir = ensureDir(path.join(ATTACH_DIR, convId, msgId));
  const out = [];
  for (const src of filePaths) {
    try {
      const name = path.basename(src);
      const dest = path.join(destDir, name);
      fs.copyFileSync(src, dest);
      out.push({ name, path: dest, size: fs.statSync(dest).size });
    } catch (e) { /* 单个文件复制失败跳过 */ }
  }
  return out;
}

module.exports = {
  CONV_DIR, ATTACH_DIR,
  genId,
  listConversations, getConversation, createConversation, saveConversation,
  appendMessage, updateMessage, appendStage,
  updateProjectSession, getProjectSession, setContextUsage,
  ensureChild, touchChild, getChildren,
  deleteConversation, clearConversation, conversationSize,
  copyAttachments, autoTitle, composeTitle, setTitle,
};
