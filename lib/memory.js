'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { dataPath, codePath, ensureDir } = require('./paths');
const { rankLines, rankLinesHybrid } = require('./text-retrieval');

const MEM_DIR = dataPath('memory');
const CODE_MEM_DIR = codePath('memory');
const META_FILE = path.join(MEM_DIR, '.meta.json');
const BRANCH_CLEANUP_FILE = path.join(MEM_DIR, '.branch-cleanup.json');
const DEFAULT_MAX = 60;
const STALE_AFTER_DAYS = 90;
const STALE_SCORE_FACTOR = 0.5;
const MAX_HITS_PER_READ = 12;
const MAX_SEMANTIC_HITS_PER_READ = 4;
const SEMANTIC_CANDIDATE_RATIO = 0.1;
const SEMANTIC_SCORE_MARGIN = 0.025;
const MIN_HIT_SCORE = 0.08;
const RELATIVE_HIT_FACTOR = 0.55;
const GLOBAL_FILE = '_global';
const PREF_FILE = '_preferences';
const ROUTING_FILE = '_routing';
const LEGACY_DECISION_PREFERENCE_RE = /遇到必须由用户拍板|NEEDS_INPUT|不要靠猜硬做|有限几个选项/i;

function safeId(value) {
  return String(value || '').replace(/[^a-zA-Z0-9._-]/g, '_');
}

function encodeRepositoryPart(value) {
  return Buffer.from(String(value || ''), 'utf8').toString('base64url');
}

function decodeRepositoryPart(value) {
  return Buffer.from(String(value || ''), 'base64url').toString('utf8');
}

function repositoryMemoryScopes(project) {
  if (!project?.requirement) return project?.id ? [{ id: project.id, name: project.name || project.id }] : [];
  const requirement = project.requirement;
  const workspaces = requirement.workspaces?.length ? requirement.workspaces : [requirement];
  return workspaces.filter((item) => item.repoPath || item.cwd).map((item) => {
    const name = item.name || path.basename(item.repoPath || item.cwd);
    const projectId = item.projectId || project.id;
    const identity = `${projectId}\0${path.resolve(item.repoPath || item.cwd)}`;
    const hash = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 16);
    return { id: `repo--${encodeRepositoryPart(projectId)}--${encodeRepositoryPart(name)}--${hash}`, name };
  });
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

function readRelevantForUse(name, query, options = {}) {
  const lines = mergedLines(name);
  if (!lines.length) return { text: '', hits: [] };
  const meta = readMeta();
  const now = Date.now();
  const details = lines.map((line) => lineDetail(name, line, meta, now)).filter((item) => !item.invalidatedAt);
  const ranked = rankLines(query, details.map((item) => item.line))
    .map((item) => ({ ...item, score: item.score * (details[item.index].stale ? STALE_SCORE_FACTOR : 1) }))
    .sort((left, right) => right.score - left.score || left.index - right.index);
  const topScore = ranked[0]?.score || 0;
  const selected = (options.alwaysInclude
    ? ranked
    : ranked.filter((item) => item.score >= MIN_HIT_SCORE && item.score >= topScore * RELATIVE_HIT_FACTOR))
    .slice(0, MAX_HITS_PER_READ);

  for (const item of options.trackHits === false ? [] : selected) {
    const detail = details[item.index];
    const key = metaKey(name, detail.line);
    meta[key] = {
      ...(meta[key] || {}),
      createdAt: detail.createdAt,
      lastHitAt: now,
      hitCount: detail.hitCount + 1,
      invalidatedAt: null,
    };
    detail.stale = false;
    detail.lastHitAt = now;
    detail.hitCount += 1;
  }
  if (selected.length && options.trackHits !== false) writeMeta(meta);

  const hits = selected.map((item) => {
    const detail = details[item.index];
    return { scope: name, line: detail.line, score: item.score, stale: detail.stale };
  });
  return {
    text: hits.map((item) => item.stale ? `${item.line} [待复核：长期未命中]` : item.line).join('\n'),
    hits,
  };
}

async function readRelevantForUseHybrid(name, query, options = {}) {
  if (!query) return readRelevantForUse(name, query, options);
  const lines = mergedLines(name);
  if (!lines.length) return { text: '', hits: [] };
  const meta = readMeta();
  const now = Date.now();
  const details = lines.map((line) => lineDetail(name, line, meta, now)).filter((item) => !item.invalidatedAt);
  const ranked = (await rankLinesHybrid(query, details.map((item) => item.line)))
    .map((item) => {
      const staleFactor = details[item.index].stale ? STALE_SCORE_FACTOR : 1;
      return {
        ...item,
        score: item.score * staleFactor,
        keywordScore: Number.isFinite(item.keywordScore) ? item.keywordScore * staleFactor : item.keywordScore,
        semanticScore: Number.isFinite(item.semanticScore) ? item.semanticScore * staleFactor : item.semanticScore,
      };
    })
    .sort((left, right) => right.score - left.score || left.index - right.index);
  const hybridEnabled = ranked.some((item) => item.semanticRank);
  const keywordScores = ranked.map((item) => hybridEnabled ? item.keywordScore : item.score);
  const topKeywordScore = Math.max(0, ...keywordScores);
  const semanticScores = ranked.map((item) => item.semanticScore).filter(Number.isFinite);
  const topSemanticScore = semanticScores.length ? Math.max(...semanticScores) : 0;
  const semanticLimit = Math.min(
    MAX_SEMANTIC_HITS_PER_READ,
    Math.max(1, Math.ceil(details.length * SEMANTIC_CANDIDATE_RATIO)),
  );
  const selected = (options.alwaysInclude ? ranked : ranked.filter((item) => {
    const keywordScore = hybridEnabled ? item.keywordScore : item.score;
    const keywordHit = keywordScore >= MIN_HIT_SCORE && keywordScore >= topKeywordScore * RELATIVE_HIT_FACTOR;
    const semanticHit = hybridEnabled
      && item.semanticRank <= semanticLimit
      && item.semanticScore >= topSemanticScore - SEMANTIC_SCORE_MARGIN;
    return keywordHit || semanticHit;
  })).slice(0, MAX_HITS_PER_READ);

  for (const item of selected) {
    const detail = details[item.index];
    const key = metaKey(name, detail.line);
    meta[key] = {
      createdAt: detail.createdAt,
      lastHitAt: now,
      hitCount: detail.hitCount + 1,
      invalidatedAt: null,
    };
    detail.stale = false;
    detail.lastHitAt = now;
    detail.hitCount += 1;
  }
  if (selected.length && options.trackHits !== false) writeMeta(meta);

  const hits = selected.map((item) => {
    const detail = details[item.index];
    return {
      scope: name,
      line: detail.line,
      score: item.score,
      keywordScore: hybridEnabled ? item.keywordScore : item.score,
      semanticScore: hybridEnabled ? item.semanticScore : null,
      stale: detail.stale,
    };
  });
  return { text: hits.map((item) => item.line).join('\n'), hits };
}

function readMemory(projectId, query) {
  return projectId ? readRelevantForUse(projectId, query).text : '';
}

async function readMemoryHybrid(projectId, query, sharedProjectId = null) {
  const own = projectId ? (await readRelevantForUseHybrid(projectId, query)).text : '';
  const shared = [];
  const sharedScopes = Array.isArray(sharedProjectId) ? sharedProjectId : [sharedProjectId];
  const uniqueScopes = [...new Map(sharedScopes.filter(Boolean).map((item) => {
    const scope = typeof item === 'string' ? { id: item } : item;
    return [scope.id, scope];
  })).values()];
  for (const scope of uniqueScopes.filter((item) => item.id && item.id !== projectId)) {
    const result = await readRelevantForUseHybrid(scope.id, query);
    if (result.text) shared.push(uniqueScopes.length > 1 && scope.name ? `【仓库：${scope.name}】\n${result.text}` : result.text);
  }
  return [...shared, own].filter(Boolean).join('\n');
}

function readGlobalMemory(query) {
  const globalMemory = readRelevantForUse(GLOBAL_FILE, query).text;
  const preferences = readRelevantForUse(PREF_FILE, query, { alwaysInclude: true }).text;
  return [globalMemory, preferences ? `【用户偏好】\n${preferences}` : ''].filter(Boolean).join('\n');
}

function readPreferences(query) {
  return readRelevantForUse(PREF_FILE, query, { alwaysInclude: true, trackHits: false }).text;
}

function readRoutingHints(query) {
  return readRelevantForUse(ROUTING_FILE, query).text.split('\n').filter(Boolean);
}

function readMemoryContext(projectId, query, sharedProjectId = null) {
  const globalMemory = readRelevantForUse(GLOBAL_FILE, query);
  const preferences = readRelevantForUse(PREF_FILE, query, { alwaysInclude: true });
  const projectMemory = projectId ? readRelevantForUse(projectId, query) : { text: '', hits: [] };
  const sharedProjectMemory = [];
  const sharedScopes = Array.isArray(sharedProjectId) ? sharedProjectId : [sharedProjectId];
  const uniqueScopes = [...new Map(sharedScopes.filter(Boolean).map((item) => {
    const scope = typeof item === 'string' ? { id: item } : item;
    return [scope.id, scope];
  })).values()];
  for (const scope of uniqueScopes.filter((item) => item.id && item.id !== projectId)) {
    const result = readRelevantForUse(scope.id, query);
    sharedProjectMemory.push({ ...result, text: result.text && uniqueScopes.length > 1 && scope.name ? `【仓库：${scope.name}】\n${result.text}` : result.text });
  }
  return {
    global: [globalMemory.text, preferences.text].filter(Boolean).join('\n'),
    project: [...sharedProjectMemory.map((item) => item.text), projectMemory.text].filter(Boolean).join('\n'),
    hits: [...globalMemory.hits, ...preferences.hits, ...sharedProjectMemory.flatMap((item) => item.hits), ...projectMemory.hits],
  };
}

async function readMemoryContextHybrid(projectId, query, sharedProjectId = null) {
  const globalMemory = await readRelevantForUseHybrid(GLOBAL_FILE, query);
  const projectMemory = projectId
    ? await readRelevantForUseHybrid(projectId, query)
    : { text: '', hits: [] };
  const sharedProjectMemory = [];
  const sharedScopes = Array.isArray(sharedProjectId) ? sharedProjectId : [sharedProjectId];
  const uniqueScopes = [...new Map(sharedScopes.filter(Boolean).map((item) => {
    const scope = typeof item === 'string' ? { id: item } : item;
    return [scope.id, scope];
  })).values()];
  for (const scope of uniqueScopes.filter((item) => item.id && item.id !== projectId)) {
    const result = await readRelevantForUseHybrid(scope.id, query);
    sharedProjectMemory.push({ ...result, text: result.text && uniqueScopes.length > 1 && scope.name ? `【仓库：${scope.name}】\n${result.text}` : result.text });
  }
  const preferences = readRelevantForUse(PREF_FILE, query, { alwaysInclude: true });
  return {
    global: [globalMemory.text, preferences.text].filter(Boolean).join('\n'),
    project: [...sharedProjectMemory.map((item) => item.text), projectMemory.text].filter(Boolean).join('\n'),
    hits: [...globalMemory.hits, ...preferences.hits, ...sharedProjectMemory.flatMap((item) => item.hits), ...projectMemory.hits],
  };
}

function titleFor(name) {
  if (name === GLOBAL_FILE) return '全局记忆（跨项目通用经验）';
  if (name === PREF_FILE) return '用户偏好';
  if (name === ROUTING_FILE) return '路由纠正样例';
  if (name.startsWith('repo--')) {
    const parts = name.split('--');
    if (parts.length === 4) {
      try { return `${decodeRepositoryPart(parts[2])} 仓库记忆（${decodeRepositoryPart(parts[1])}）`; } catch (e) { /* ignore */ }
    }
    return `${name.slice(6).replace(/--/g, ' / ')} 仓库记忆`;
  }
  return `${name} 项目记忆`;
}

function compareMemoryNames(left, right) {
  const specialOrder = [GLOBAL_FILE, PREF_FILE, ROUTING_FILE];
  const leftIndex = specialOrder.indexOf(left);
  const rightIndex = specialOrder.indexOf(right);
  if (leftIndex >= 0 || rightIndex >= 0) {
    if (leftIndex < 0) return 1;
    if (rightIndex < 0) return -1;
    return leftIndex - rightIndex;
  }
  return left.localeCompare(right, 'zh-CN');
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
  if (/^(?:\.\.\.|…)$/.test(text) || /任务「.*曾失败/.test(text)) return false;
  if (scope === 'project' && category === '需求') {
    const branch = extractRequirementBranch(`[需求] ${text}`);
    if (!branch || ['main', 'master'].includes(branch)) return false;
  }
  if (scope === 'global') return appendGlobalMemory(text, ts);
  if (scope === 'pref') return appendPreference(text, ts);
  return appendMemory(projectId, text, ts, category);
}

function saveRepositoryMark(project, raw, ts) {
  const { scope, category, text } = parseMemoryMark(raw);
  if (scope !== 'project') return saveMark(null, raw, ts);
  const scopes = repositoryMemoryScopes(project);
  const repositoryTag = category.match(/^(?:仓库|repo)[:：]\s*(.+)$/i);
  let matches;
  if (repositoryTag) {
    const target = repositoryTag[1].trim().toLowerCase();
    matches = scopes.filter((item) => item.name.toLowerCase() === target || item.id.toLowerCase() === target);
  } else if (scopes.length === 1) matches = scopes;
  else matches = [];
  if (matches.length !== 1) return false;
  return saveMark(matches[0].id, repositoryTag || !category ? text : `${category}|${text}`, ts);
}

function listAll() {
  const names = new Set();
  for (const dir of [MEM_DIR, CODE_MEM_DIR]) {
    try {
      fs.readdirSync(dir).filter((file) => file.endsWith('.md')).forEach((file) => names.add(file.replace(/\.md$/, '')));
    } catch (e) { /* ignore */ }
  }
  const meta = readMeta();
  return [...names].sort(compareMemoryNames).map((name) => {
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

function readBranchCleanupState() {
  try { return JSON.parse(fs.readFileSync(BRANCH_CLEANUP_FILE, 'utf8')); } catch (e) { return {}; }
}

function localDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function extractRequirementBranch(line) {
  if (!/\[需求\]|需求对应分支|对应分支/.test(String(line || ''))) return '';
  const match = String(line).match(/对应分支\s+([^\s，,；;（）()]+)/);
  if (!match) return '';
  return match[1].replace(/^refs\/heads\//, '').replace(/^origin\//, '');
}

function pruneTransientMemories() {
  ensureDir(MEM_DIR);
  let removed = 0;
  let normalized = 0;
  for (const file of fs.readdirSync(MEM_DIR).filter((name) => name.endsWith('.md'))) {
    const name = file.replace(/\.md$/, '');
    const lines = readLines(path.join(MEM_DIR, file));
    const seenBranches = new Set();
    const kept = [];

    for (const line of [...lines].reverse()) {
      const text = line.replace(/^\s*-\s*/, '').trim();
      const placeholder = /^(?:\([^)]*\)\s*)?(?:\[[^\]]+\]\s*)?(?:\.\.\.|…)$/.test(text);
      if (/任务「.*曾失败/.test(line) || /已初始化本项目记忆/.test(line) || placeholder) {
        removed++;
        continue;
      }

      const branch = extractRequirementBranch(line);
      if (branch && ['main', 'master'].includes(branch)) {
        removed++;
        continue;
      }
      if (/\[需求\]/.test(line) && !branch) {
        removed++;
        continue;
      }
      if (branch) {
        if (seenBranches.has(branch)) {
          removed++;
          continue;
        }
        seenBranches.add(branch);
        const match = line.match(/^(\s*-\s*(?:\([^)]*\))?\s*\[需求\]\s*)(.*?)\s*对应分支\s+/);
        if (match) {
          const concise = `${match[1]}${match[2].trim()} 对应分支 ${branch}`;
          if (concise !== line) normalized++;
          kept.push(concise);
          continue;
        }
      }
      kept.push(line);
    }

    kept.reverse();
    const changed = kept.length !== lines.length || kept.some((line, index) => line !== lines[index]);
    if (!changed) continue;
    if (kept.length) fs.writeFileSync(path.join(MEM_DIR, file), `${titleFor(name)}\n\n${kept.join('\n')}\n`);
    else fs.unlinkSync(path.join(MEM_DIR, file));
  }
  return { removed, normalized };
}

function runGit(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, timeout: 120000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve(stdout);
    });
  });
}

function removeMemoryLines(name, removedLines) {
  const removedKeys = new Set(removedLines.map(normLine));
  const kept = readLines(memFile(name)).filter((line) => !removedKeys.has(normLine(line)));
  if (kept.length) fs.writeFileSync(memFile(name), `${titleFor(name)}\n\n${kept.join('\n')}\n`);
  else {
    try { fs.unlinkSync(memFile(name)); } catch (e) { /* ignore */ }
  }

  const meta = readMeta();
  for (const line of removedLines) delete meta[metaKey(name, line)];
  writeMeta(meta);
}

async function cleanupMergedRequirementBranches(projects, options = {}) {
  const today = localDateKey(options.now ? new Date(options.now) : new Date());
  const state = readBranchCleanupState();
  if (!options.force && state.lastRunDate === today) {
    return { skipped: true, date: today, removed: [], failed: [] };
  }

  const removed = [];
  const failed = [];
  const projectList = Array.isArray(projects) ? projects : ((projects && projects.projects) || []);
  for (const project of projectList) {
    if (!project || !project.id || !project.path) continue;
    const lines = readLines(memFile(project.id));
    const mappings = lines
      .map((line) => ({ line, branch: extractRequirementBranch(line) }))
      .filter((item) => item.branch && !['main', 'master'].includes(item.branch));
    if (!mappings.length) continue;

    try {
      await runGit(project.path, ['fetch', 'origin', '--prune']);
    } catch (error) {
      failed.push({ projectId: project.id, error: String(error.stderr || error.message || error).trim() });
      continue;
    }

    const staleLines = [];
    for (const mapping of mappings) {
      try {
        await runGit(project.path, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${mapping.branch}`]);
      } catch (error) {
        if (error.code !== 1) {
          failed.push({ projectId: project.id, error: String(error.stderr || error.message || error).trim() });
          continue;
        }
        staleLines.push(mapping.line);
        removed.push({ projectId: project.id, branch: mapping.branch, line: mapping.line });
      }
    }
    if (staleLines.length) removeMemoryLines(project.id, staleLines);
  }

  ensureDir(MEM_DIR);
  fs.writeFileSync(BRANCH_CLEANUP_FILE, JSON.stringify({
    lastRunDate: today,
    lastRunAt: new Date().toISOString(),
    removedCount: removed.length,
    failedProjectIds: failed.map((item) => item.projectId),
  }, null, 2));
  return { skipped: false, date: today, removed, failed };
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
  readMemoryHybrid,
  readGlobalMemory,
  readPreferences,
  readRoutingHints,
  repositoryMemoryScopes,
  readMemoryContext,
  readMemoryContextHybrid,
  appendMemory,
  appendGlobalMemory,
  appendPreference,
  appendRoutingHint,
  removeLegacyDecisionPreferences,
  parseMemoryMark,
  saveMark,
  saveRepositoryMark,
  listAll,
  deleteLine,
  invalidateLine,
  clearFile,
  extractRequirementBranch,
  pruneTransientMemories,
  cleanupMergedRequirementBranches,
  migrateDevToMemory,
  memFile,
  MEM_DIR,
  GLOBAL_FILE,
  PREF_FILE,
  ROUTING_FILE,
  compareMemoryNames,
};
