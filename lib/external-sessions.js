'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { PERMISSION_MODE } = require('./permissions');

const EXTERNAL_SESSION_ENGINE = Object.freeze({
  CLAUDE: 'claude',
  CODEX: 'codex',
  JOYCODE: 'joycode',
});

const MAX_SCAN_FILES = 300;
const MAX_EDGE_BYTES = 512 * 1024;

function cleanText(value, fallback = '未命名会话') {
  let text = String(value || '').replace(/\s+/g, ' ').trim();
  const taskMessage = text.match(/【本次用户消息】\s*(.+?)(?:\s*[🌐📌（]|$)/);
  if (taskMessage?.[1]) text = taskMessage[1].trim();
  return (text || fallback).slice(0, 100);
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((item) => item && typeof item === 'object' && ['text', 'input_text'].includes(item.type))
    .map((item) => item.text || '')
    .join(' ');
}

function readJsonlEdges(filePath) {
  const stat = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  try {
    let text;
    if (stat.size <= MAX_EDGE_BYTES * 2) {
      text = fs.readFileSync(fd, 'utf8');
    } else {
      const first = Buffer.alloc(MAX_EDGE_BYTES);
      const last = Buffer.alloc(MAX_EDGE_BYTES);
      fs.readSync(fd, first, 0, first.length, 0);
      fs.readSync(fd, last, 0, last.length, stat.size - last.length);
      const tail = last.toString('utf8').replace(/^[^\n]*\n/, '');
      text = `${first.toString('utf8').replace(/\n[^\n]*$/, '\n')}\n${tail}`;
    }
    return {
      rows: text.split('\n').filter(Boolean).map((line) => {
        try { return JSON.parse(line); } catch (_) { return null; }
      }).filter(Boolean),
      stat,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function collectJsonl(rootPath, exclude = () => false) {
  if (!rootPath || !fs.existsSync(rootPath)) return [];
  const files = [];
  const stack = [rootPath];
  while (stack.length && files.length < MAX_SCAN_FILES * 8) {
    const directory = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch (_) { continue; }
    for (const entry of entries) {
      const target = path.join(directory, entry.name);
      if (exclude(target)) continue;
      if (entry.isDirectory()) stack.push(target);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(target);
    }
  }
  return files;
}

function fileTimestamp(filePath) {
  try { return fs.statSync(filePath).mtimeMs; } catch (_) { return 0; }
}

function parseClaudeSession(filePath) {
  const { rows, stat } = readJsonlEdges(filePath);
  let sessionId = path.basename(filePath, '.jsonl');
  let cwd = '';
  let title = '';
  let fallbackTitle = '';
  let timestamp = stat.mtimeMs;
  let model = null;
  let permissionMode = null;
  let source = 'claude-code';
  for (const row of rows) {
    if (row.sessionId) sessionId = row.sessionId;
    if (row.cwd) cwd = row.cwd;
    if (row.type === 'ai-title' && row.aiTitle) title = row.aiTitle;
    if (row.type === 'last-prompt' && row.lastPrompt) fallbackTitle = row.lastPrompt;
    if (!fallbackTitle && row.type === 'user' && row.message?.role === 'user') {
      fallbackTitle = contentText(row.message.content);
    }
    if (row.message?.model) model = row.message.model;
    if (row.permissionMode) permissionMode = row.permissionMode;
    if (row.entrypoint) source = row.entrypoint;
    const currentTimestamp = Date.parse(row.timestamp || '');
    if (Number.isFinite(currentTimestamp)) timestamp = Math.max(timestamp, currentTimestamp);
  }
  if (!sessionId || !cwd) return null;
  return {
    id: `${EXTERNAL_SESSION_ENGINE.CLAUDE}:${sessionId}`,
    engine: EXTERNAL_SESSION_ENGINE.CLAUDE,
    sessionId,
    cwd: path.resolve(cwd),
    title: cleanText(title || fallbackTitle, path.basename(cwd)),
    updatedAt: timestamp,
    source,
    model,
    effort: null,
    permissionMode,
    sandbox: null,
    filePath,
  };
}

function codexPermission(sandbox) {
  if (sandbox === 'danger-full-access') return PERMISSION_MODE.FULL_ACCESS;
  if (sandbox === 'read-only') return PERMISSION_MODE.READ_ONLY;
  return PERMISSION_MODE.WORKSPACE_WRITE;
}

// joycode-cli 的会话 jsonl 与 codex 完全同构，只是落盘在 ~/.joycode/sessions 下，
// 因此共用同一个解析器，engine 由调用方给定。
function parseCodexSession(filePath, engine = EXTERNAL_SESSION_ENGINE.CODEX) {
  const { rows, stat } = readJsonlEdges(filePath);
  let sessionId = '';
  let cwd = '';
  let title = '';
  let timestamp = stat.mtimeMs;
  let source = engine;
  let originator = '';
  let model = null;
  let effort = null;
  let sandbox = 'workspace-write';
  for (const row of rows) {
    const payload = row.payload || {};
    if (row.type === 'session_meta') {
      sessionId = payload.id || payload.session_id || sessionId;
      cwd = payload.cwd || cwd;
      source = payload.source || payload.originator || source;
      originator = payload.originator || originator;
    }
    if (row.type === 'turn_context') {
      cwd = payload.cwd || cwd;
      model = payload.model || model;
      effort = payload.effort || effort;
      sandbox = payload.sandbox_policy?.type || sandbox;
    }
    if (row.type === 'event_msg' && payload.type === 'user_message' && payload.message) {
      title = payload.message;
    } else if (row.type === 'response_item' && payload.role === 'user') {
      title = contentText(payload.content) || title;
    }
    const currentTimestamp = Date.parse(row.timestamp || payload.timestamp || '');
    if (Number.isFinite(currentTimestamp)) timestamp = Math.max(timestamp, currentTimestamp);
  }
  if (!sessionId || !cwd) return null;
  return {
    id: `${engine}:${sessionId}`,
    engine,
    sessionId,
    cwd: path.resolve(cwd),
    title: cleanText(title, path.basename(cwd)),
    updatedAt: timestamp,
    source,
    originator,
    model,
    effort,
    permissionMode: codexPermission(sandbox),
    sandbox,
    filePath,
  };
}

function isProductSession(session) {
  const engine = session?.engine;
  if (engine !== EXTERNAL_SESSION_ENGINE.CODEX && engine !== EXTERNAL_SESSION_ENGINE.JOYCODE) return false;
  const source = String(session.source || '').toLowerCase();
  const originator = String(session.originator || '').toLowerCase();
  return originator === 'msg-agent' || source === 'exec';
}

function collectAttachedSessionKeys(conversations = []) {
  const keys = new Set();
  for (const conversation of conversations) {
    if (conversation?.sessionId) {
      keys.add(`${conversation.sessionEngine || conversation.engine || EXTERNAL_SESSION_ENGINE.CLAUDE}:${conversation.sessionId}`);
    }
    for (const projectSession of Object.values(conversation?.projectSessions || {})) {
      if (projectSession?.sessionId) {
        keys.add(`${projectSession.engine || EXTERNAL_SESSION_ENGINE.CLAUDE}:${projectSession.sessionId}`);
      }
    }
    if (conversation?.importedSession?.sessionId) {
      keys.add(`${conversation.importedSession.engine || EXTERNAL_SESSION_ENGINE.CLAUDE}:${conversation.importedSession.sessionId}`);
    }
  }
  return keys;
}

function rootsFor(options = {}) {
  return {
    claude: options.claudeRoots || [path.join(os.homedir(), '.claude', 'projects')],
    codex: options.codexRoots || [
      path.join(os.homedir(), '.codex', 'sessions'),
      path.join(os.homedir(), '.codex', 'archived_sessions'),
    ],
    joycode: options.joycodeRoots || [
      path.join(os.homedir(), '.joycode', 'sessions'),
      path.join(os.homedir(), '.joycode', 'archived_sessions'),
    ],
  };
}

function sessionFiles(options = {}) {
  const roots = rootsFor(options);
  const claude = roots.claude.flatMap((root) => collectJsonl(root, (target) => target.includes(`${path.sep}subagents${path.sep}`)));
  const codex = roots.codex.flatMap((root) => collectJsonl(root));
  const joycode = roots.joycode.flatMap((root) => collectJsonl(root));
  return {
    claude: claude.sort((left, right) => fileTimestamp(right) - fileTimestamp(left)),
    codex: codex.sort((left, right) => fileTimestamp(right) - fileTimestamp(left)),
    joycode: joycode.sort((left, right) => fileTimestamp(right) - fileTimestamp(left)),
  };
}

function listExternalSessions(options = {}) {
  const limit = Math.max(1, Math.min(Number(options.limit) || 100, MAX_SCAN_FILES));
  const scanLimit = Math.min(MAX_SCAN_FILES, limit * 3);
  const excludedSessionKeys = new Set(options.excludedSessionKeys || []);
  const files = sessionFiles(options);
  const sessions = [];
  for (const filePath of files.claude.slice(0, scanLimit)) {
    try { sessions.push(parseClaudeSession(filePath)); } catch (_) {}
  }
  for (const filePath of files.codex.slice(0, scanLimit)) {
    try { sessions.push(parseCodexSession(filePath)); } catch (_) {}
  }
  for (const filePath of files.joycode.slice(0, scanLimit)) {
    try { sessions.push(parseCodexSession(filePath, EXTERNAL_SESSION_ENGINE.JOYCODE)); } catch (_) {}
  }
  const unique = new Map();
  for (const session of sessions.filter((item) => item && !isProductSession(item) && !excludedSessionKeys.has(item.id))) {
    const previous = unique.get(session.id);
    if (!previous || previous.updatedAt < session.updatedAt) unique.set(session.id, session);
  }
  return [...unique.values()]
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, limit)
    .map((session) => ({
      ...session,
      available: fs.existsSync(session.cwd),
    }));
}

function findExternalSession(engine, sessionId, options = {}) {
  if (!Object.values(EXTERNAL_SESSION_ENGINE).includes(engine) || !sessionId) return null;
  const files = sessionFiles(options)[engine];
  const target = files.find((filePath) => path.basename(filePath, '.jsonl') === sessionId
    || path.basename(filePath, '.jsonl').endsWith(`-${sessionId}`));
  if (!target) return null;
  try {
    const session = engine === EXTERNAL_SESSION_ENGINE.CLAUDE
      ? parseClaudeSession(target)
      : parseCodexSession(target, engine);
    return session ? { ...session, available: fs.existsSync(session.cwd) } : null;
  } catch (_) {
    return null;
  }
}

function shellTokenValue(token) {
  const value = String(token || '').trim();
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/'\\''/g, "'");
  }
  if (value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\([\\"$`])/g, '$1');
  }
  return value.replace(/\\ /g, ' ');
}

function parseResumeInput(input, fallback = {}) {
  const text = String(input || '').trim();
  if (!text) return { ok: false, error: '请输入续接命令或 Session ID' };
  const token = "(?:'(?:[^']|'\\\\'')*'|\"(?:[^\"\\\\]|\\\\.)*\"|[^\\s;&]+)";
  const cwdMatch = text.match(new RegExp(`(?:^|[;&]\\s*)cd\\s+(${token})\\s*&&`, 'i'));
  const codexMatch = text.match(new RegExp(`\\bcodex\\s+(?:exec\\s+)?resume\\s+(${token})`, 'i'));
  const joycodeMatch = text.match(new RegExp(`\\b(?:joycode-cli|jc)\\s+(?:exec\\s+)?resume\\s+(${token})`, 'i'));
  const claudeMatch = text.match(new RegExp(`\\bclaude\\b[^\\n;&]*?--resume(?:=|\\s+)(${token})`, 'i'));
  let engine = fallback.engine || null;
  let sessionId = '';
  if (joycodeMatch) {
    engine = EXTERNAL_SESSION_ENGINE.JOYCODE;
    sessionId = shellTokenValue(joycodeMatch[1]);
  } else if (codexMatch) {
    engine = EXTERNAL_SESSION_ENGINE.CODEX;
    sessionId = shellTokenValue(codexMatch[1]);
  } else if (claudeMatch) {
    engine = EXTERNAL_SESSION_ENGINE.CLAUDE;
    sessionId = shellTokenValue(claudeMatch[1]);
  } else if (/^[a-zA-Z0-9][a-zA-Z0-9._-]{7,}$/.test(text)) {
    sessionId = text;
  }
  if (!engine) return { ok: false, error: '无法识别会话类型，请选择 Codex / JoyCode / Claude' };
  if (!sessionId) return { ok: false, error: '未识别到 Session ID' };
  const cwd = cwdMatch ? shellTokenValue(cwdMatch[1]) : String(fallback.cwd || '').trim();
  return {
    ok: true,
    engine,
    sessionId,
    cwd: cwd ? path.resolve(cwd) : '',
  };
}

module.exports = {
  collectAttachedSessionKeys,
  EXTERNAL_SESSION_ENGINE,
  findExternalSession,
  listExternalSessions,
  parseResumeInput,
};
