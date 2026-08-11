'use strict';

const fs = require('fs');
const path = require('path');
const { dataPath, codePath, ensureDir } = require('./paths');
const { rankLines } = require('./text-retrieval');

const MEM_DIR = dataPath('memory');
const CODE_MEM_DIR = codePath('memory');
const META_FILE = path.join(MEM_DIR, '.meta.json');
const DEFAULT_MAX = 60;
const STALE_AFTER_DAYS = 90;
const STALE_SCORE_FACTOR = 0.5;
const MAX_HITS_PER_READ = 12;
const GLOBAL_FILE = '_global';
const PREF_FILE = '_preferences';
const ROUTING_FILE = '_routing';
const LEGACY_DECISION_PREFERENCE_RE = /遇到必须由用户拍板|NEEDS_INPUT|不要靠猜硬做|有限几个选项/i;

function safeId(value) {
  return String(value || '').replace(/[^a-zA-Z0-9._-]/g, '_');
}

function memFile(name) {
  return path.join(MEM_DIR, `${safeId(name)}.md`);
}

function normLine(line) {
  return String(line || '')
    .replace(/^\s*-\s*/, '')
    .replace(/^\([^)]*\)\s*/, '')
    .replace(/^\[[^\]]*\]\s*/, '')
    .replace(/[\s，,。.、；;：:]/g, '')
    .toLowerCase()
    .trim();
}

function readLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter((line) => /^\s*-\s+/.test(line));
  } catch (e) {
    return [];
  }
}

function mergedLines(name) {
  const lines = [
    ...readLines(path.join(MEM_DIR, `${safeId(name)}.md`)),
    ...readLines(path.join(CODE_MEM_DIR, `${safeId(name)}.md`)),
  ];
  const seen = new Set();
  const result = [];
  for (const line of lines) {
    const key = normLine(line);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(line.trim());
  }
  return name === PREF_FILE ? result.filter((line) => !LEGACY_DECISION_PREFERENCE_RE.test(line)) : result;
}

function readMeta() {
  try {
    return JSON.parse(fs.readFileSync(META_FILE, 'utf8')) || {};
  } catch (e) {
    return {};
  }
}

function writeMeta(meta) {
  ensureDir(path.dirname(META_FILE));
  fs.writeFileSync(META_FILE, JSON.stringify(meta, null, 2));
}

function metaKey(name, line) {
  return `${safeId(name)}:${normLine(line)}`;
}

function lineCreatedAt(line) {
  const match = String(line || '').match(/^\s*-\s*\((\d{4}-\d{2}-\d{2})\)/);
  const value = match ? new Date(`${match[1]}T00:00:00`).getTime() : 0;
  return Number.isFinite(value) ? value : 0;
}

function lineDetail(name, line, meta, now = Date.now()) {
  const saved = meta[metaKey(name, line)] || {};
  const createdAt = saved.createdAt || lineCreatedAt(line) || now;
  const lastActiveAt = saved.lastHitAt || createdAt;
  return {
    line,
    createdAt,
    lastHitAt: saved.lastHitAt || null,
    hitCount: saved.hitCount || 0,
    invalidatedAt: saved.invalidatedAt || null,
    stale: !saved.invalidatedAt && now - lastActiveAt >= STALE_AFTER_DAYS * 24 * 60 * 60 * 1000,
  };
}

function readForUse(name, query) {
  const lines = mergedLines(name);
  if (!lines.length) return '';
  const meta = readMeta();
  const now = Date.now();
  const details = lines.map((line) => lineDetail(name, line, meta, now)).filter((item) => !item.invalidatedAt);
  const ranked = rankLines(query, details.map((item) => item.line))
    .map((item) => ({ ...item, score: item.score * (details[item.index].stale ? STALE_SCORE_FACTOR : 1) }))
    .sort((left, right) => right.score - left.score || left.index - right.index);
  let changed = false;
  for (const item of ranked.filter((item) => item.score > 0).slice(0, MAX_HITS_PER_READ)) {
    const detail = details[item.index];
    const key = metaKey(name, detail.line);
    meta[key] = { ...(meta[key] || {}), createdAt: detail.createdAt, lastHitAt: now, hitCount: detail.hitCount + 1, invalidatedAt: null };
    detail.stale = false;
    detail.lastHitAt = now;
    detail.hitCount += 1;
    changed = true;
  }
  if (changed) writeMeta(meta);
  return ranked.map((item) => {
    const detail = details[item.index];
    return detail.stale ? `${detail.line} [待复核：长期未命中]` : detail.line;
  }).join('\n');
}

function readMemory(projectId, query) {
  return projectId ? readForUse(projectId, query) : '';
}

function readGlobalMemory(query) {
  const globalMemory = readForUse(GLOBAL_FILE, query);
  const preferences = readForUse(PREF_FILE, query);
  return [globalMemory, preferences ? `【用户偏好】\n${preferences}` : ''].filter(Boolean).join('\n');
}

function readPreferences(query) {
  return readForUse(PREF_FILE, query);
}

function readRoutingHints(query) {
  return readForUse(ROUTING_FILE, query).split('\n').filter(Boolean);
}

function titleFor(name) {
  if (name === GLOBAL_FILE) return '全局记忆（跨项目通用经验）';
  if (name === PREF_FILE) return '用户偏好';
  if (name === ROUTING_FILE) return '路由纠正样例';
  return `${name} 项目记忆`;
}

function appendTo(name, note, ts, category) {
  if (!name || !String(note || '').trim()) return false;
  ensureDir(MEM_DIR);
  const existing = mergedLines(name);
  const stamp = new Date(ts || Date.now()).toISOString().slice(0, 10);
  const cat = category ? ` [${category}]` : '';
  const newLine = `- (${stamp})${cat} ${String(note).trim()}`;
  const key = normLine(newLine);
  const duplicate = existing.find((line) => normLine(line) === key);
  const line = duplicate || newLine;
  if (!duplicate) existing.push(newLine);
  const kept = existing.slice(-DEFAULT_MAX);
  fs.writeFileSync(memFile(name), `# ${titleFor(name)}\n\n${kept.join('\n')}\n`);
  const meta = readMeta();
  const itemKey = metaKey(name, line);
  meta[itemKey] = { ...(meta[itemKey] || {}), createdAt: meta[itemKey]?.createdAt || Number(ts) || Date.now(), invalidatedAt: null };
  writeMeta(meta);
  return !duplicate;
}

function appendMemory(projectId, note, ts, category) {
  return projectId ? appendTo(projectId, note, ts, category) : false;
}

function appendGlobalMemory(note, ts) { return appendTo(GLOBAL_FILE, note, ts); }
function appendPreference(note, ts) { return appendTo(PREF_FILE, note, ts); }
function appendRoutingHint(note, ts) { return appendTo(ROUTING_FILE, note, ts); }

function removeLegacyDecisionPreferences() {
  const file = memFile(PREF_FILE);
  const lines = readLines(file);
  const kept = lines.filter((line) => !LEGACY_DECISION_PREFERENCE_RE.test(line));
  if (kept.length === lines.length) return 0;
  ensureDir(MEM_DIR);
  if (!kept.length) {
    try { fs.unlinkSync(file); } catch (e) { /* ignore */ }
  } else {
    fs.writeFileSync(file, `# ${titleFor(PREF_FILE)}\n\n${kept.join('\n')}\n`);
  }
  return lines.length - kept.length;
}

function parseMemoryMark(raw) {
  const value = String(raw || '').trim();
  const separators = [value.indexOf('|'), value.indexOf('｜')].filter((index) => index >= 0);
  const separator = separators.length ? Math.min(...separators) : -1;
  if (separator < 0) return { scope: 'project', category: '', text: value };
  const tag = value.slice(0, separator).trim();
  const text = value.slice(separator + 1).trim();
  if (/^(global|全局)$/i.test(tag)) return { scope: 'global', category: '', text };
  if (/^(偏好|preference|pref)$/i.test(tag)) return { scope: 'pref', category: '', text };
  return { scope: 'project', category: tag, text };
}

function saveMark(projectId, raw, ts) {
  const { scope, category, text } = parseMemoryMark(raw);
  if (!text) return null;
  if (scope === 'global') return appendGlobalMemory(text, ts);
  if (scope === 'pref') return appendPreference(text, ts);
  return appendMemory(projectId, text, ts, category);
}

function listAll() {
  const names = new Set();
  for (const dir of [MEM_DIR, CODE_MEM_DIR]) {
    try {
      fs.readdirSync(dir).filter((file) => file.endsWith('.md')).forEach((file) => names.add(file.replace(/\.md$/, '')));
    } catch (e) { /* ignore */ }
  }
  const meta = readMeta();
  return [...names].sort().map((name) => {
    const lines = mergedLines(name);
    return {
      name,
      title: titleFor(name),
      kind: name.startsWith('_') ? 'special' : 'project',
      lines,
      details: lines.map((line) => lineDetail(name, line, meta)),
    };
  });
}

function deleteLine(name, lineText) {
  const key = normLine(lineText);
  const kept = mergedLines(name).filter((line) => normLine(line) !== key);
  ensureDir(MEM_DIR);
  if (kept.length) fs.writeFileSync(memFile(name), `# ${titleFor(name)}\n\n${kept.join('\n')}\n`);
  else try { fs.unlinkSync(memFile(name)); } catch (e) { /* ignore */ }
  const meta = readMeta();
  delete meta[metaKey(name, lineText)];
  writeMeta(meta);
  return true;
}

function invalidateLine(name, lineText) {
  const line = mergedLines(name).find((item) => normLine(item) === normLine(lineText));
  if (!line) return false;
  const meta = readMeta();
  const key = metaKey(name, line);
  meta[key] = { ...(meta[key] || {}), createdAt: meta[key]?.createdAt || lineCreatedAt(line) || Date.now(), invalidatedAt: Date.now() };
  writeMeta(meta);
  return true;
}

function clearFile(name) {
  try { fs.unlinkSync(memFile(name)); } catch (e) { /* ignore */ }
  const meta = readMeta();
  const prefix = `${safeId(name)}:`;
  for (const key of Object.keys(meta)) if (key.startsWith(prefix)) delete meta[key];
  writeMeta(meta);
  return true;
}

function migrateDevToMemory(projectsFile) {
  let data;
  try { data = JSON.parse(fs.readFileSync(projectsFile, 'utf8')); } catch (e) { return { migrated: 0 }; }
  const projects = Array.isArray(data) ? data : (data.projects || []);
  let migrated = 0;
  let changed = false;
  for (const project of projects) {
    const dev = project && project.dev;
    if (!dev || !(dev.featureBranch || dev.requirement)) {
      if (project && project.dev !== undefined) {
        delete project.dev;
        changed = true;
      }
      continue;
    }
    const requirement = String(dev.requirement || '').trim() || '(未描述需求)';
    const feature = String(dev.featureBranch || '').trim();
    const preBranch = String(dev.preBranch || '').trim();
    let note = feature ? `${requirement} 对应分支 ${feature}` : requirement;
    if (preBranch) note += `（预发分支 ${preBranch}）`;
    const memory = readMemory(project.id) || '';
    const already = (feature && memory.includes(feature)) || (requirement !== '(未描述需求)' && memory.includes(requirement));
    if (!already) {
      appendMemory(project.id, note, undefined, '需求');
      migrated++;
    }
    delete project.dev;
    changed = true;
  }
  if (changed) {
    try { fs.writeFileSync(projectsFile, JSON.stringify(data, null, 2)); } catch (e) { /* ignore */ }
  }
  return { migrated };
}

module.exports = {
  readMemory,
  readGlobalMemory,
  readPreferences,
  readRoutingHints,
  appendMemory,
  appendGlobalMemory,
  appendPreference,
  appendRoutingHint,
  removeLegacyDecisionPreferences,
  parseMemoryMark,
  saveMark,
  listAll,
  deleteLine,
  invalidateLine,
  clearFile,
  migrateDevToMemory,
  memFile,
  MEM_DIR,
  GLOBAL_FILE,
  PREF_FILE,
  ROUTING_FILE,
};
