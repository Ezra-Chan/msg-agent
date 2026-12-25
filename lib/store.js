'use strict';
// 会话持久化：收件箱模型。
// - 每个"收件箱条目"一个 JSON 文件：conversations/<convId>.json
//   一个条目 = 一串消息(user/agent 交替)，扁平，无父子。agent 消息(turn)自带
//   projectId/sessionId/result/stages 等，同一条目里可跨多轮续接不同项目。
// - 轻量索引 conversations/index.json：列表摘要(状态/项目/时间)。
// - 附件副本：attachments/<convId>/<msgId>/<file>。
// 只在 app 层使用；CLI/watch 不碰。
//
// 兼容：老数据是"父会话+子节点"结构(带 parentId/children)。读取时旧的父会话仍能展示；
// 子节点文件不再进列表(老的 children 摘要在渲染层忽略)。新消息一律走扁平模型。

const fs = require('fs');
const path = require('path');
const { dataPath, ensureDir } = require('./paths');
const { PERMISSION_MODE, DEFAULT_PERMISSION_MODE, LEGACY_PERMISSION_MODE, normalizePermissionMode } = require('./permissions');
const { rebuildTaskState } = require('./task-context');
const { ENGINE } = require('./engines');

const CONV_DIR = dataPath('conversations');
const ATTACH_DIR = dataPath('attachments');
const TAGS_INDEX = dataPath('conversation-tags.json');
const GROUP_NAMES_INDEX = dataPath('conversation-group-names.json');
const INDEX = path.join(CONV_DIR, 'index.json');
const MAX_CONVERSATION_GOAL_LENGTH = 2000;
const MAX_CONVERSATION_GROUP_NAME_LENGTH = 80;
const GLOBAL_ENTRY_TITLE = '🌐 全局任务入口';

function now() { return Date.now(); }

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
  const tempFile = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    fs.writeFileSync(tempFile, JSON.stringify(obj, null, 2));
    fs.renameSync(tempFile, file);
  } catch (error) {
    try { fs.unlinkSync(tempFile); } catch (_) {}
    throw error;
  }
}

function convPath(id) { return path.join(CONV_DIR, `${id}.json`); }

// ---- 索引 ----
function loadIndex() { return readJson(INDEX, { conversations: [] }); }
function saveIndex(idx) { writeJson(INDEX, idx); }
function loadTags() { return readJson(TAGS_INDEX, []); }
function saveTags(tags) { writeJson(TAGS_INDEX, tags); }
function loadGroupNames() {
  const names = readJson(GROUP_NAMES_INDEX, {});
  return names && typeof names === 'object' && !Array.isArray(names) ? names : {};
}
function saveGroupNames(names) { writeJson(GROUP_NAMES_INDEX, names); }

// 从对话对象生成索引摘要(收件箱列表用)
function summarize(conv) {
  return {
    id: conv.id,
    title: conv.title || '新消息',
    alias: conv.alias || '',
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
    msgCount: (conv.messages || []).length,
    lastProject: lastProjectOf(conv),
    initialProjectIds: initialProjectIdsOf(conv),
    lastStatus: lastStatusOf(conv),
    projects: projectsOf(conv),   // 本条目涉及的所有项目(多项目消息)
    tags: Array.isArray(conv.tags) ? [...conv.tags] : [],
    pinned: !!conv.pinned,
    selfDev: !!conv.selfDev,
    globalEntry: !!conv.globalEntry,
    requirementId: conv.requirementId || null,
    discussionOnly: !!conv.discussionOnly,
    manuallyDone: !!conv.manualDoneAt && lastStatusOf(conv) === 'executed',   // 是否被手动标记为已完成(且当前仍生效)
  };
}

// 最后一条 agent 消息的持久化状态(收件箱按此分组：待处理/进行中/需拍板/完成/出错)
// 手动标记「已完成」优先：conv.manualDoneAt 记录标记那刻最后一条 agent 消息的 id，
// 只要之后没有更新的 agent 消息(没新进展),就覆盖返回 'executed'；一旦有新回复自动失效。
function lastStatusOf(conv) {
  const msgs = conv.messages || [];
  let lastAgent = null;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (!conv.globalEntry && msgs[i].assistantKind) continue;
    if (msgs[i].role === 'agent' && msgs[i].status) { lastAgent = msgs[i]; break; }
  }
  if (conv.manualDoneAt && (!lastAgent || lastAgent.id === conv.manualDoneAt)) return 'executed';
  return lastAgent ? lastAgent.status : null;
}

// 最近一次路由到的项目
function lastProjectOf(conv) {
  const msgs = conv.messages || [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const p = msgs[i].projectId || (msgs[i].decision && msgs[i].decision.projectId);
    if (p) return p;
  }
  return conv.initialProjectId || null;
}

// 本条目涉及的所有项目(去重，保序)
function projectsOf(conv) {
  const seen = initialProjectIdsOf(conv);
  for (const m of conv.messages || []) {
    const p = m.projectId || (m.decision && m.decision.projectId);
    if (p && !seen.includes(p)) seen.push(p);
  }
  return seen;
}

// 新任务主动选择的项目集合；旧会话只有主项目，自动路由会话回退到当前涉及的首个项目。
function initialProjectIdsOf(conv) {
  const ids = [];
  const add = (projectId) => {
    const id = String(projectId || '').trim();
    if (id && !ids.includes(id)) ids.push(id);
  };
  add(conv.initialProjectId);
  for (const projectId of Array.isArray(conv.initialProjectIds) ? conv.initialProjectIds : []) add(projectId);
  return ids;
}

function createInitialProjectIds(primaryProjectId, projectIds) {
  const ids = [];
  const primary = String(primaryProjectId || '').trim();
  if (primary) ids.push(primary);
  for (const projectId of Array.isArray(projectIds) ? projectIds : []) {
    const id = String(projectId || '').trim();
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

// 更新索引摘要(不存在则追加)，按 updatedAt 倒序。老的子节点(有 parentId)不进列表。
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

// 搜索「会话里看得到的文字」：用户输入、附件名、agent 的任务描述与回复。
// 不搜 sessionId / 工作目录 / stages 这类界面上看不到的字段，否则会搜出一堆
// 点进去也找不到关键词的会话（例如 repack 命中 24 条，实际只有 1 条真的聊过）。
const SNIPPET_BEFORE = 24;
const SNIPPET_AFTER = 56;

function squeezeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function clipSnippet(text, keyword) {
  const flat = squeezeText(text);
  const index = flat.toLowerCase().indexOf(keyword);
  if (index < 0) return '';
  const start = Math.max(0, index - SNIPPET_BEFORE);
  const end = Math.min(flat.length, index + keyword.length + SNIPPET_AFTER);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}

function visibleMessageTexts(conversation) {
  const texts = [];
  for (const message of conversation.messages || []) {
    if (message.role === 'user') {
      texts.push(message.text);
      for (const attachment of message.attachments || []) texts.push(attachment.name);
    } else {
      texts.push(
        message.decision && message.decision.taskDescription,
        message.text,
        message.liveText,
        message.result,
      );
    }
  }
  return texts.filter((text) => typeof text === 'string' && text.trim());
}

// ---- 条目 CRUD ----
// query 为空返回全部摘要；非空时按「别名 / 标题 / 项目 id 与中文名 / 会话正文」匹配，
// 正文命中时额外带 matchSnippet(命中处的一小段上下文，列表里做预览高亮)。
function listConversations(query = '', options = {}) {
  const projectNames = options.projectNames || {};
  const index = loadIndex();
  let changed = false;
  const conversations = (index.conversations || []).map((summary) => {
    if (String(summary.title || '').length !== 24) return summary;
    const conversation = getConversation(summary.id);
    if (!conversation) return summary;
    const candidate = expandedAutoTitle(conversation);
    if (!candidate || candidate === summary.title) return summary;
    changed = true;
    return { ...summary, title: candidate };
  });
  if (changed) saveIndex({ ...index, conversations });
  const keyword = String(query || '').trim().toLowerCase();
  if (!keyword) return conversations;
  const matched = [];
  for (const summary of conversations) {
    const conversation = getConversation(summary.id);
    if (!conversation) continue;
    const projectIds = [...(summary.projects || [])];
    if (summary.lastProject && !projectIds.includes(summary.lastProject)) projectIds.push(summary.lastProject);
    const head = [
      summary.alias,
      summary.title,
      ...projectIds,
      ...projectIds.map((id) => projectNames[id]),
    ].filter(Boolean).join(' ').toLowerCase();
    if (head.includes(keyword)) {
      matched.push({ ...summary, matchSnippet: '' });
      continue;
    }
    for (const text of visibleMessageTexts(conversation)) {
      const snippet = clipSnippet(text, keyword);
      if (snippet) {
        matched.push({ ...summary, matchSnippet: snippet });
        break;
      }
    }
  }
  return matched;
}

function getConversation(id) {
  const conv = readJson(convPath(id), null);
  if (conv) {
    if (conv.parentId === undefined) conv.parentId = null;
    if (!conv.projectSessions) conv.projectSessions = {};
    if (!Array.isArray(conv.messages)) conv.messages = [];
    // 兼容旧数据：老父会话自身 messages 为空、内容在子节点里。
    // 只读合并子节点消息用于展示(不写回，不影响新模型)。
    if (!conv.messages.length && Array.isArray(conv.children) && conv.children.length) {
      const merged = [];
      for (const c of conv.children) {
        const child = readJson(convPath(c.id), null);
        if (child && Array.isArray(child.messages)) {
          for (const m of child.messages) merged.push({ ...m, projectId: m.projectId || c.projectId });
        }
      }
      if (merged.length) conv.messages = merged;
    }
  }
  return conv;
}

function normalizeAlias(alias) {
  return String(alias || '').trim().slice(0, 80);
}

function createConversation(title, extra) {
  extra = extra || {};
  const alias = normalizeAlias(extra.alias);
  const initialProjectIds = createInitialProjectIds(extra.initialProjectId, extra.initialProjectIds);
  const conv = {
    id: genId('c'),
    title: title || '新消息',
    createdAt: now(),
    updatedAt: now(),
    parentId: null,
    selfDev: !!extra.selfDev,           // 元条目：开发 msg-agent 自身
    globalEntry: !!extra.globalEntry,
    originConversationId: extra.originConversationId || null,
    sourceConversationId: extra.sourceConversationId || null,
    engine: extra.engine || null,
    model: extra.model || null,
    effort: extra.effort || null,
    multiAgentMode: extra.multiAgentMode || null,
    permissionMode: normalizePermissionMode(extra.permissionMode, DEFAULT_PERMISSION_MODE),
    goal: extra.goal || null,
    initialProjectId: initialProjectIds[0] || null,
    initialProjectIds,
    initialWorkspace: extra.initialWorkspace || null,
    initialWorkdir: extra.initialWorkdir || null,
    requirementId: extra.requirementId || null,
    requirementContext: extra.requirementContext || null,
    discussionOnly: !!extra.discussionOnly,
    importedSession: extra.importedSession || null,
    projectSessions: {},                // { projectId: { sessionId, workdir, contextState } } 续接用
    activeTask: null,
    workdir: extra.workdir || null,     // selfDev 固定工作目录
    sessionId: extra.sessionId || null, // selfDev 自身 session
    ...(alias ? { alias } : {}),
    messages: [],
  };
  writeJson(convPath(conv.id), conv);
  touchIndex(conv);
  return conv;
}

function getOrCreateGlobalConversation(extra = {}) {
  const existing = listConversations().find((conversation) => conversation.globalEntry);
  if (existing) {
    const conversation = getConversation(existing.id);
    if (conversation.permissionMode !== PERMISSION_MODE.FULL_ACCESS) {
      conversation.permissionMode = PERMISSION_MODE.FULL_ACCESS;
      return saveConversation(conversation);
    }
    return conversation;
  }
  return createConversation(GLOBAL_ENTRY_TITLE, {
    ...extra,
    globalEntry: true,
    permissionMode: PERMISSION_MODE.FULL_ACCESS,
  });
}

function saveConversation(conv) {
  conv.updatedAt = now();
  writeJson(convPath(conv.id), conv);
  touchIndex(conv);
  return conv;
}

function setConversationGoal(id, objective) {
  const conv = getConversation(id);
  if (!conv) return null;
  const goal = String(objective || '').trim().slice(0, MAX_CONVERSATION_GOAL_LENGTH);
  conv.goal = goal || null;
  return saveConversation(conv);
}

function branchConversation(id, throughMessageId) {
  const source = getConversation(id);
  if (!source) return null;
  const sourceMessages = source.messages || [];
  let messages = sourceMessages;
  if (throughMessageId) {
    const messageIndex = sourceMessages.findIndex((message) => message.id === throughMessageId);
    if (messageIndex < 0) throw new Error('分支消息不存在');
    messages = sourceMessages.slice(0, messageIndex + 1);
  }
  const title = source.title && source.title !== '新消息' ? `${source.title}（分支）` : '新消息（分支）';
  const branch = createConversation(title, {
    initialProjectId: source.initialProjectId || null,
    initialProjectIds: initialProjectIdsOf(source),
    initialWorkspace: source.initialWorkspace || null,
    initialWorkdir: source.initialWorkdir || null,
    requirementId: source.requirementId,
    requirementContext: source.requirementContext || null,
    discussionOnly: source.discussionOnly,
  });
  branch.branchedFrom = source.id;
  branch.branchedAtMessageId = throughMessageId || null;
  branch.engine = source.engine || null;
  branch.model = source.model || null;
  branch.effort = source.effort || null;
  branch.multiAgentMode = source.multiAgentMode || null;
  branch.permissionMode = normalizePermissionMode(source.permissionMode, LEGACY_PERMISSION_MODE);
  branch.goal = source.goal || null;
  branch.messages = JSON.parse(JSON.stringify(messages));
  branch.activeTask = source.activeTask
    ? (messages.length < sourceMessages.length
      ? rebuildTaskState(source.activeTask, branch.messages)
      : JSON.parse(JSON.stringify(source.activeTask)))
    : null;
  if (source.contextCompaction) {
    const covered = Array.isArray(source.contextCompaction.coveredMessageIds)
      ? source.contextCompaction.coveredMessageIds.filter(Boolean)
      : [];
    const allCoveredInBranch = covered.length
      ? covered.every((messageId) => branch.messages.some((message) => message.id === messageId))
      : !!source.contextCompaction.throughMessageId
        && branch.messages.some((message) => message.id === source.contextCompaction.throughMessageId);
    if (allCoveredInBranch) {
      branch.contextCompaction = {
        ...source.contextCompaction,
        coveredMessageIds: [...(source.contextCompaction.coveredMessageIds || [])],
      };
    }
  }
  for (const message of branch.messages) {
    if (!Array.isArray(message.attachments) || !message.attachments.length) continue;
    message.attachments = copyAttachments(branch.id, message.id, message.attachments.map((attachment) => attachment.path));
  }
  return saveConversation(branch);
}

function autoTitle(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 48);
  return t || '新消息';
}

// 兼容旧调用：收件箱模型标题就用消息本身，这里保留签名
function composeTitle(projectLabel, summary) {
  const sum = String(summary || '').replace(/\s+/g, ' ').trim().slice(0, 48);
  return sum || String(projectLabel || '').trim() || '新消息';
}

function expandedAutoTitle(conv) {
  const current = String(conv.title || '').trim();
  const messages = Array.isArray(conv.messages) ? conv.messages : [];
  const decisionSummary = messages.find((message) => message?.decision?.taskDescription)?.decision?.taskDescription;
  const userSummary = messages.find((message) => message?.role === 'user' && message.text && !message.commandOnly)?.text;
  const candidate = String(decisionSummary || userSummary || '').replace(/\s+/g, ' ').trim();
  if (!candidate || candidate.length <= current.length || candidate.slice(0, 24) !== current) return current;
  return candidate.slice(0, 48);
}

function setTitle(convId, title) {
  const conv = getConversation(convId);
  if (!conv || !title) return;
  conv.title = title;
  saveConversation(conv);
}

function setAlias(convId, alias) {
  const conv = getConversation(convId);
  if (!conv) return null;
  const normalizedAlias = normalizeAlias(alias);
  if (normalizedAlias) conv.alias = normalizedAlias;
  else delete conv.alias;
  saveConversation(conv);
  return normalizedAlias;
}

function listConversationGroupNames() {
  return loadGroupNames();
}

function setConversationGroupName(groupId, name) {
  const key = String(groupId || '').trim();
  if (!key) throw new Error('分组不存在');
  const names = loadGroupNames();
  const normalized = String(name || '').trim().slice(0, MAX_CONVERSATION_GROUP_NAME_LENGTH);
  if (normalized) names[key] = normalized;
  else delete names[key];
  saveGroupNames(names);
  return normalized;
}

function setPinned(convId, pinned = true) {
  const conv = getConversation(convId);
  if (!conv) return false;
  if (pinned) conv.pinned = true;
  else delete conv.pinned;
  saveConversation(conv);
  return true;
}

function listConversationTags() {
  return loadTags().filter((tag) => tag && tag.id && tag.name);
}

function normalizeTagName(name) {
  return String(name || '').trim().slice(0, 20);
}

function saveConversationTags(convId, tagIds) {
  const conv = getConversation(convId);
  if (!conv) return null;
  const available = new Set(listConversationTags().map((tag) => tag.id));
  const normalized = [...new Set((Array.isArray(tagIds) ? tagIds : []).map(String).filter(Boolean))]
    .filter((tagId) => available.has(tagId));
  if (normalized.length) conv.tags = normalized;
  else delete conv.tags;
  saveConversation(conv);
  return normalized;
}

function upsertConversationTag(tag) {
  const tags = loadTags();
  const name = normalizeTagName(tag?.name);
  if (!name) throw new Error('标签名称不能为空');
  if (tags.some((item) => item.name === name && item.id !== tag.id)) throw new Error('标签名称已存在');
  const existing = tag.id ? tags.findIndex((item) => item.id === tag.id) : -1;
  if (tag.id && existing < 0) throw new Error('标签不存在');
  if (existing >= 0) tags[existing] = { ...tags[existing], ...tag, name };
  else tags.push({ id: tag.id || genId('tag_'), name, createdAt: Date.now() });
  saveTags(tags);
  return tags.find((item) => item.id === tag.id) || tags[tags.length - 1];
}

function deleteConversationTag(tagId) {
  const tags = loadTags();
  const nextTags = tags.filter((tag) => tag.id !== tagId);
  if (nextTags.length === tags.length) return false;
  saveTags(nextTags);
  const index = loadIndex();
  for (const summary of index.conversations || []) {
    if (!Array.isArray(summary.tags) || !summary.tags.includes(tagId)) continue;
    const conv = getConversation(summary.id);
    if (!conv) continue;
    const nextConvTags = conv.tags.filter((id) => id !== tagId);
    if (nextConvTags.length) conv.tags = nextConvTags;
    else delete conv.tags;
    saveConversation(conv);
  }
  return true;
}

// 手动把会话标记为「已完成」。用于需拍板/中断但其实无需再处理的会话。
// 记锚点=当前最后一条 agent 消息的 id(没有则记 '__none__'),lastStatusOf 据此覆盖状态,
// 一旦之后来了新 agent 消息就自动失效。done=false 可撤销标记。
function setManualDone(convId, done = true) {
  const conv = getConversation(convId);
  if (!conv) return false;
  if (!done) { delete conv.manualDoneAt; saveConversation(conv); return true; }
  const msgs = conv.messages || [];
  let anchor = '__none__';
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (!conv.globalEntry && msgs[i].assistantKind) continue;
    if (msgs[i].role === 'agent' && msgs[i].status) { anchor = msgs[i].id; break; }
  }
  conv.manualDoneAt = anchor;
  saveConversation(conv);
  return true;
}

// 追加一条消息(user 或 agent turn)。agent turn 自带 projectId/sessionId 等。
function appendMessage(convId, msg) {
  const conv = getConversation(convId);
  if (!conv) return null;
  const m = {
    id: msg.id || genId('m'),
    role: msg.role || 'agent',
    text: msg.text || '',
    attachments: msg.attachments || [],
    editorContext: msg.editorContext || null,
    source: msg.source || null,
    remoteDeliveryId: msg.remoteDeliveryId || null,
    pendingQueueId: msg.pendingQueueId || null,
    slashCommand: msg.slashCommand || null,   // 触发本条消息的 / 快捷命令，仅用于展示
    commandOnly: msg.commandOnly === true,     // 纯命令记录(/goal /compact /plan /review)，不进对话上下文与任务锚点
    status: msg.status || null,
    decision: msg.decision || null,
    projectId: msg.projectId || null,     // 该 turn 路由到的项目
    sessionId: msg.sessionId || null,      // 该 turn 的 subAgent session(续接用)
    workdir: msg.workdir || null,
    result: msg.result || null,
    assistantKind: msg.assistantKind || null,
    assistantData: msg.assistantData || null,
    liveText: msg.liveText || '',          // 段级流式累积的回复正文
    questions: msg.questions || null,
    requestMessageId: msg.requestMessageId || null,
    replyToMessageId: msg.replyToMessageId || null,
    questionId: msg.questionId || null,
    answers: Array.isArray(msg.answers) ? msg.answers : null,
    reason: msg.reason || null,
    isBackup: msg.isBackup || false,
    durationMs: msg.durationMs || null,
    tokensUsed: msg.tokensUsed || null,
    tokenBreakdown: msg.tokenBreakdown || null,
    stages: msg.stages || [],
    ts: msg.ts || now(),
  };
  conv.messages.push(m);
  if (m.role === 'user' && !m.commandOnly && (conv.title === '新消息' || !conv.title)) {
    conv.title = autoTitle(m.text);
  }
  saveConversation(conv);
  return m;
}

function updateMessage(convId, msgId, patch) {
  const conv = getConversation(convId);
  if (!conv) return null;
  const m = conv.messages.find((x) => x.id === msgId);
  if (!m) return null;
  Object.assign(m, patch);
  saveConversation(conv);
  return m;
}

function moveMessageToEnd(convId, msgId) {
  const conv = getConversation(convId);
  if (!conv) return null;
  const index = conv.messages.findIndex((message) => message.id === msgId);
  if (index < 0 || index === conv.messages.length - 1) return conv;
  const [message] = conv.messages.splice(index, 1);
  conv.messages.push(message);
  return saveConversation(conv);
}

// 编排：把 patch 合并进某 agent turn 的 orchestration 对象(整体字段，如 status/plan/resumeFrom)
function patchOrchestration(convId, msgId, patch) {
  const conv = getConversation(convId);
  if (!conv) return null;
  const m = conv.messages.find((x) => x.id === msgId);
  if (!m) return null;
  if (!m.orchestration) m.orchestration = {};
  Object.assign(m.orchestration, patch);
  saveConversation(conv);
  return m.orchestration;
}

// 编排：只更新某个子任务(worker)的字段，不整表覆盖(避免并发 stage 快照互相冲掉)。
// worker 不存在则按 {subtaskId, ...patch} 追加进 workers[]。
function patchWorker(convId, msgId, subtaskId, patch) {
  const conv = getConversation(convId);
  if (!conv) return null;
  const m = conv.messages.find((x) => x.id === msgId);
  if (!m) return null;
  if (!m.orchestration) m.orchestration = {};
  if (!Array.isArray(m.orchestration.workers)) m.orchestration.workers = [];
  let w = m.orchestration.workers.find((x) => String(x.subtaskId) === String(subtaskId));
  if (!w) { w = { subtaskId: String(subtaskId) }; m.orchestration.workers.push(w); }
  Object.assign(w, patch);
  saveConversation(conv);
  return w;
}

function appendStage(convId, msgId, stage, detail) {
  const conv = getConversation(convId);
  if (!conv) return;
  const m = conv.messages.find((x) => x.id === msgId);
  if (!m) return;
  if (!Array.isArray(m.stages)) m.stages = [];
  m.stages.push({ stage, detail: detail || {}, ts: now() });
  saveConversation(conv);
}

// 段级流式：往某 agent turn 的 liveText 追加一段(实时回复)
function appendLiveText(convId, msgId, chunk) {
  const conv = getConversation(convId);
  if (!conv) return;
  const m = conv.messages.find((x) => x.id === msgId);
  if (!m) return;
  m.liveText = (m.liveText || '') + (m.liveText ? '\n\n' : '') + chunk;
  saveConversation(conv);
}

// 记录某项目在本条目的最新 subAgent 会话(同条目内追问续接用)。
// engine/model：产生该 sessionId 的执行引擎和模型。续接前需同时校验，
// 避免跨引擎复用 sessionId，或跨模型重放不兼容的加密推理内容。
function updateProjectSession(convId, projectId, sessionId, workdir, engine, sandbox, mcpBridgeVersion, contextState, model) {
  if (!projectId || !sessionId) return;
  const conv = getConversation(convId);
  if (!conv) return;
  if (!conv.projectSessions) conv.projectSessions = {};
  const previous = conv.projectSessions[projectId] || {};
  const previousContextState = previous.sessionId === sessionId ? previous.contextState || null : null;
  const previousModel = previous.sessionId === sessionId ? previous.model : undefined;
  conv.projectSessions[projectId] = {
    sessionId,
    engine: engine === undefined ? previous.engine || null : engine || null,
    sandbox: sandbox === undefined ? previous.sandbox || null : sandbox || null,
    mcpBridgeVersion: mcpBridgeVersion === undefined ? previous.mcpBridgeVersion || null : mcpBridgeVersion || null,
    model: model === undefined ? previousModel : model || null,
    workdir: workdir === undefined ? previous.workdir || null : workdir || null,
    contextState: contextState === undefined ? previousContextState : contextState,
    updatedAt: now(),
  };
  saveConversation(conv);
}

function setActiveTask(convId, activeTask) {
  const conv = getConversation(convId);
  if (!conv) return null;
  conv.activeTask = activeTask || null;
  saveConversation(conv);
  return conv.activeTask;
}

// 只更新某项目的工作目录(保留已有 sessionId/engine)。派发时提前落库 workdir 用，
// 此时可能还没有 sessionId — 不能走 updateProjectSession(它要求 sessionId 才写)。
function setProjectWorkdir(convId, projectId, workdir) {
  if (!projectId || !workdir) return;
  const conv = getConversation(convId);
  if (!conv) return;
  if (!conv.projectSessions) conv.projectSessions = {};
  const prev = conv.projectSessions[projectId] || {};
  conv.projectSessions[projectId] = { ...prev, sessionId: prev.sessionId || null, engine: prev.engine || null, workdir, updatedAt: now() };
  saveConversation(conv);
}

function getProjectSession(convId, projectId) {
  const conv = getConversation(convId);
  if (!conv || !conv.projectSessions) return null;
  return conv.projectSessions[projectId] || null;
}

function replaceProjectWorkdir(projectId, previousWorkdir, nextWorkdir) {
  if (!projectId || !previousWorkdir || !nextWorkdir || previousWorkdir === nextWorkdir) return 0;
  let updated = 0;
  for (const summary of loadIndex().conversations || []) {
    const conv = getConversation(summary.id);
    const projectSession = conv && conv.projectSessions && conv.projectSessions[projectId];
    if (!projectSession || projectSession.workdir !== previousWorkdir) continue;
    projectSession.workdir = nextWorkdir;
    projectSession.updatedAt = now();
    writeJson(convPath(conv.id), conv);
    updated += 1;
  }
  return updated;
}

function setContextUsage(convId, tokens, window) {
  const conv = getConversation(convId);
  if (!conv) return;
  const t = Number(tokens) || 0;
  if (t <= 0) return;
  conv.contextTokens = t;
  conv.contextWindow = Number(window) || 200000;
  conv.contextAt = now();
  saveConversation(conv);
}

// DSH 没有可交给引擎的 /compact：把较早对话压成摘要，后续 prompt 用摘要 + 未覆盖的新消息。
function setContextCompaction(convId, compaction) {
  const conv = getConversation(convId);
  if (!conv) return null;
  if (!compaction || !String(compaction.summary || '').trim()) {
    delete conv.contextCompaction;
    saveConversation(conv);
    return null;
  }
  conv.contextCompaction = {
    summary: String(compaction.summary).trim(),
    throughMessageId: compaction.throughMessageId || null,
    coveredMessageIds: (Array.isArray(compaction.coveredMessageIds) ? compaction.coveredMessageIds : [])
      .map((messageId) => String(messageId || ''))
      .filter(Boolean),
    createdAt: Number(compaction.createdAt) || Date.now(),
    before: Number(compaction.before) || 0,
  };
  if (conv.sessionEngine === ENGINE.DEEPSEEK) {
    conv.sessionId = null;
    conv.sessionContextState = null;
  }
  for (const session of Object.values(conv.projectSessions || {})) {
    if (session.engine !== ENGINE.DEEPSEEK) continue;
    session.sessionId = null;
    session.contextState = null;
  }
  saveConversation(conv);
  return conv.contextCompaction;
}

// ---- 删除 ----
function rmrf(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) {}
}

function deleteConversations(ids) {
  const targets = [...new Set((ids || []).map(String).filter(Boolean))];
  for (const id of targets) {
    const conv = getConversation(id);
    // 兼容老数据：若有 children 一并删
    if (conv && Array.isArray(conv.children)) {
      for (const child of conv.children) {
        rmrf(convPath(child.id));
        rmrf(path.join(ATTACH_DIR, child.id));
      }
    }
    rmrf(convPath(id));
    rmrf(path.join(ATTACH_DIR, id));
  }
  const idx = loadIndex();
  const targetSet = new Set(targets);
  idx.conversations = (idx.conversations || []).filter((conversation) => !targetSet.has(conversation.id));
  saveIndex(idx);
}

function deleteConversation(id) {
  deleteConversations([id]);
}

// 清空条目内容但保留条目本身
function clearConversation(id) {
  const conv = getConversation(id);
  if (!conv) return null;
  if (Array.isArray(conv.children) && !conv.globalEntry) {
    const idx = loadIndex();
    for (const c of conv.children) {
      rmrf(convPath(c.id));
      rmrf(path.join(ATTACH_DIR, c.id));
      idx.conversations = (idx.conversations || []).filter((x) => x.id !== c.id);
    }
    saveIndex(idx);
    conv.children = [];
  }
  rmrf(path.join(ATTACH_DIR, id));
  conv.messages = [];
  conv.projectSessions = {};
  conv.activeTask = null;
  conv.sessionId = null;
  conv.importedSession = null;
  conv.goal = null;
  if (!conv.selfDev) conv.workdir = null;
  delete conv.contextCompaction;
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

function conversationSize(id) {
  let bytes = ownSize(id);
  const conv = getConversation(id);
  if (conv && Array.isArray(conv.children)) {
    for (const c of conv.children) bytes += ownSize(c.id);
  }
  return bytes;
}

// ---- 附件 ----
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
    } catch (e) {}
  }
  return out;
}

function deleteAttachment(convId, msgId, filePath) {
  const conv = getConversation(convId);
  if (!conv) return { ok: false, error: '会话不存在' };
  const message = (conv.messages || []).find((item) => item.id === msgId);
  if (!message) return { ok: false, error: '消息不存在' };

  const attachmentRoot = path.resolve(ATTACH_DIR, convId, msgId);
  const resolvedPath = path.resolve(String(filePath || ''));
  if (resolvedPath !== attachmentRoot && !resolvedPath.startsWith(`${attachmentRoot}${path.sep}`)) {
    return { ok: false, error: '附件路径无效' };
  }

  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  const exists = attachments.some((attachment) => path.resolve(String(attachment.path || '')) === resolvedPath);
  if (!exists) return { ok: false, error: '附件不存在' };

  rmrf(resolvedPath);
  message.attachments = attachments.filter((attachment) => path.resolve(String(attachment.path || '')) !== resolvedPath);
  saveConversation(conv);
  try {
    if (!fs.readdirSync(attachmentRoot).length) rmrf(attachmentRoot);
  } catch (_) {}
  return { ok: true, attachments: message.attachments };
}

module.exports = {
  CONV_DIR, ATTACH_DIR,
  genId,
  listConversations, getConversation, createConversation, getOrCreateGlobalConversation, branchConversation, saveConversation, setConversationGoal,
  appendMessage, updateMessage, moveMessageToEnd, patchOrchestration, patchWorker, appendStage, appendLiveText,
  updateProjectSession, getProjectSession, setProjectWorkdir, replaceProjectWorkdir, setContextUsage, setContextCompaction,
  setActiveTask,
  deleteConversation, deleteConversations, clearConversation, conversationSize,
  copyAttachments, deleteAttachment, autoTitle, composeTitle, setTitle, setAlias, setPinned, setManualDone,
  listConversationGroupNames, setConversationGroupName,
  listConversationTags, saveConversationTags, upsertConversationTag, deleteConversationTag,
};
