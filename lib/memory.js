'use strict';
const fs = require('fs');
const path = require('path');
const { dataPath, codePath, ensureDir } = require('./paths');

// 项目/全局记忆：让 agent 越用越聪明。存在 msg-agent 的 memory/ 下。
// - 项目记忆：memory/<projectId>.md，每行一条 `- (日期)[类别] note`
// - 全局记忆：memory/_global.md，跨项目通用经验
// - 偏好：memory/_preferences.md，用户编码/技术选型偏好
// - 路由纠正：memory/_routing.md，用户改投的路由样例(供 router 回流)
// 强化点(相对最初版)：双目录合并读取、写入去重、条数上限、作用域分类、增删查 API。

const MEM_DIR = dataPath('memory');
const CODE_MEM_DIR = codePath('memory');   // 开发版/打包版另一处，读取时合并

const DEFAULT_MAX = 60;   // 单文件条数上限，超出保留最新

const GLOBAL_FILE = '_global';
const PREF_FILE = '_preferences';
const ROUTING_FILE = '_routing';
const LEGACY_DECISION_PREFERENCE_RE = /^\s*-\s+\([^)]*\)\s+遇到「.*」时，选择：/;

function safeId(id) { return String(id || '').replace(/[^a-zA-Z0-9_.-]/g, '_'); }
function memFile(name) { return path.join(MEM_DIR, `${safeId(name)}.md`); }

// 归一化用于去重比较：去时间戳/类别前缀/空格标点，比较正文
function normLine(line) {
  return String(line)
    .replace(/^-\s*\([^)]*\)\s*/, '')       // 去 "- (日期)"
    .replace(/^\[[^\]]*\]\s*/, '')           // 去 "[类别]"
    .replace(/[\s，,。.、；;：:]/g, '')
    .toLowerCase()
    .trim();
}

// 读一个 md 文件的条目行(以 - 开头)
function readLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter((l) => /^\s*-\s+/.test(l));
  } catch (e) { return []; }
}

// 合并两处目录的同名文件条目(去重)，返回条目行数组
function mergedLines(name) {
  const a = readLines(path.join(MEM_DIR, `${safeId(name)}.md`));
  const b = readLines(path.join(CODE_MEM_DIR, `${safeId(name)}.md`));
  const seen = new Set();
  const out = [];
  for (const line of [...a, ...b]) {
    const key = normLine(line);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(line.trim());
  }
  return name === PREF_FILE ? out.filter((line) => !LEGACY_DECISION_PREFERENCE_RE.test(line)) : out;
}

// 读取某项目记忆(合并双目录 + 去重)，返回拼好的正文
function readMemory(projectId) {
  if (!projectId) return '';
  return mergedLines(projectId).join('\n');
}

// 读取全局记忆(全局知识 + 偏好)，供每次任务注入
function readGlobalMemory() {
  const g = mergedLines(GLOBAL_FILE);
  const p = mergedLines(PREF_FILE);
  const parts = [];
  if (g.length) parts.push(g.join('\n'));
  if (p.length) parts.push('【用户偏好】\n' + p.join('\n'));
  return parts.join('\n');
}

// 读路由纠正样例(供 router.js 回流)，返回条目行数组
function readRoutingHints() {
  return mergedLines(ROUTING_FILE);
}

function titleFor(name) {
  if (name === GLOBAL_FILE) return '全局记忆(跨项目通用经验)';
  if (name === PREF_FILE) return '用户偏好';
  if (name === ROUTING_FILE) return '路由纠正样例';
  return `${name} 项目记忆`;
}

// 内部：写一条到指定文件名(去重 + 上限)。category 可选，作为 [类别] 前缀。
function appendTo(name, note, ts, category) {
  if (!note) return null;
  ensureDir(MEM_DIR);
  const f = memFile(name);
  const existing = readLines(f);
  const cat = category ? `[${category}]` : '';
  const stamp = ts || new Date().toISOString().slice(0, 10);
  const newLine = `- (${stamp})${cat} ${String(note).trim()}`;
  const key = normLine(newLine);
  if (existing.some((l) => normLine(l) === key)) return f;   // 去重
  existing.push(newLine);
  const kept = existing.slice(-DEFAULT_MAX);                  // 上限
  fs.writeFileSync(f, `# ${titleFor(name)}\n\n${kept.join('\n')}\n`);
  return f;
}

// 追加项目记忆(带类别)。category: '' | '坑' | '待办' 等
function appendMemory(projectId, note, ts, category) {
  if (!projectId) return null;
  return appendTo(projectId, note, ts, category);
}
function appendGlobalMemory(note, ts) { return appendTo(GLOBAL_FILE, note, ts); }
function appendPreference(note, ts) { return appendTo(PREF_FILE, note, ts); }
function appendRoutingHint(note, ts) { return appendTo(ROUTING_FILE, note, ts); }

function removeLegacyDecisionPreferences() {
  const file = memFile(PREF_FILE);
  const lines = readLines(file);
  const kept = lines.filter((line) => !LEGACY_DECISION_PREFERENCE_RE.test(line));
  if (kept.length === lines.length) return 0;
  if (!kept.length) {
    try { fs.unlinkSync(file); } catch (_) {}
  } else {
    fs.writeFileSync(file, `# ${titleFor(PREF_FILE)}\n\n${kept.join('\n')}\n`);
  }
  return lines.length - kept.length;
}

// 解析 [[MEMORY: ...]] 的作用域/类别语法：
//   [[MEMORY: 正文]]                 → 项目记忆
//   [[MEMORY:global| 正文]]          → 全局
//   [[MEMORY:偏好| 正文]]            → 偏好
//   [[MEMORY:坑| 正文]]              → 项目记忆(类别=坑)
//   [[MEMORY:需求| 品牌激励金对应分支 feature/xxx]] → 项目记忆(类别=需求,记需求↔分支)
function parseMemoryMark(raw) {
  const m = String(raw).match(/^\s*(global|全局|pref|偏好|坑|待办|约定|需求)\s*[|｜]\s*(.+)$/);
  if (!m) return { scope: 'project', category: '', text: String(raw).trim() };
  const tag = m[1];
  const text = m[2].trim();
  if (tag === 'global' || tag === '全局') return { scope: 'global', category: '', text };
  if (tag === 'pref' || tag === '偏好') return { scope: 'pref', category: '', text };
  return { scope: 'project', category: tag, text };   // 坑/待办/约定/需求
}

// 把一条 [[MEMORY]] 标记按作用域落库
function saveMark(projectId, raw, ts) {
  const { scope, category, text } = parseMemoryMark(raw);
  if (!text) return null;
  if (scope === 'global') return appendGlobalMemory(text, ts);
  if (scope === 'pref') return appendPreference(text, ts);
  return appendMemory(projectId, text, ts, category);
}

// ---- 管理 API(供 UI) ----
function listAll() {
  const names = new Set();
  for (const dir of [MEM_DIR, CODE_MEM_DIR]) {
    try { fs.readdirSync(dir).filter((f) => f.endsWith('.md')).forEach((f) => names.add(f.replace(/\.md$/, ''))); } catch (e) {}
  }
  return [...names].sort().map((name) => ({
    name,
    title: titleFor(name),
    kind: name.startsWith('_') ? 'special' : 'project',
    lines: mergedLines(name),
  }));
}

// 删除某文件的某条(按归一化 key 匹配)，写回合并去重后的结果
function deleteLine(name, lineText) {
  const key = normLine(lineText);
  const kept = mergedLines(name).filter((l) => normLine(l) !== key);
  ensureDir(MEM_DIR);
  const f = memFile(name);
  if (!kept.length) { try { fs.unlinkSync(f); } catch (e) {} return true; }
  fs.writeFileSync(f, `# ${titleFor(name)}\n\n${kept.join('\n')}\n`);
  return true;
}

function clearFile(name) {
  try { fs.unlinkSync(memFile(name)); } catch (e) {}
  return true;
}

// 一次性迁移：把旧 projects.json 里的 project.dev(单需求↔分支)转成项目记忆的「需求」类记录，
// 迁移后删掉 dev 字段。幂等：若该项目记忆里已含对应分支名则跳过。
// projectsFile 传 dataPath('projects.json')(实际读取的可写副本)。
function migrateDevToMemory(projectsFile) {
  let changed = false;
  let data;
  try { data = JSON.parse(fs.readFileSync(projectsFile, 'utf8')); }
  catch (e) { return { migrated: 0 }; }
  const arr = Array.isArray(data) ? data : (data.projects || []);
  let migrated = 0;
  for (const p of arr) {
    const d = p && p.dev;
    if (!d || !(d.featureBranch || d.requirement)) { if (p && p.dev !== undefined) { delete p.dev; changed = true; } continue; }
    const req = (d.requirement || '').trim() || '(未描述需求)';
    const feat = (d.featureBranch || '').trim();
    const pre = (d.preBranch || '').trim();
    let note = feat ? `${req} 对应分支 ${feat}` : req;
    if (pre) note += `（预发分支 ${pre}）`;
    // 幂等：记忆里已提到该分支名(或该需求文案)就不重复写
    const mem = readMemory(p.id) || '';
    const already = (feat && mem.includes(feat)) || (req !== '(未描述需求)' && mem.includes(req));
    if (!already) { appendMemory(p.id, note, undefined, '需求'); migrated++; }
    delete p.dev;
    changed = true;
  }
  if (changed) {
    try { fs.writeFileSync(projectsFile, JSON.stringify(data, null, 2)); }
    catch (e) { /* 回写失败不致命，记忆已写入 */ }
  }
  return { migrated };
}

module.exports = {
  readMemory, readGlobalMemory, readRoutingHints,
  appendMemory, appendGlobalMemory, appendPreference, appendRoutingHint,
  removeLegacyDecisionPreferences,
  parseMemoryMark, saveMark,
  listAll, deleteLine, clearFile, migrateDevToMemory,
  memFile, MEM_DIR, GLOBAL_FILE, PREF_FILE, ROUTING_FILE,
};
