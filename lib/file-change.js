'use strict';

const path = require('path');

function contentLineCount(content) {
  const text = String(content || '').replace(/\n$/, '');
  return text ? text.split('\n').length : 0;
}

function diffStats(diff) {
  let additions = 0;
  let deletions = 0;

  for (const line of String(diff || '').split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }

  return { additions, deletions };
}

function changeKind(change) {
  if (!change) return 'update';
  if (typeof change.kind === 'string') return change.kind;
  if (change.kind && typeof change.kind.type === 'string') return change.kind.type;
  if (typeof change.type === 'string') return change.type;
  return 'update';
}

function normalizeChange(filePath, change) {
  const kind = changeKind(change);
  const diff = change && (change.diff || change.unified_diff || change.unifiedDiff) || '';
  let { additions, deletions } = diffStats(diff);

  if (!diff && change && change.content) {
    const lineCount = contentLineCount(change.content);
    if (kind === 'add') additions = lineCount;
    if (kind === 'delete') deletions = lineCount;
  }

  const normalizedPath = String(filePath || '').trim();
  return {
    path: normalizedPath,
    name: normalizedPath ? path.basename(normalizedPath) : '未知文件',
    kind,
    additions,
    deletions,
  };
}

function normalizeFileChanges(item) {
  const changes = item && item.changes;
  if (Array.isArray(changes)) {
    return changes.map((change) => normalizeChange(change && change.path, change)).filter((change) => change.path);
  }
  if (changes && typeof changes === 'object') {
    return Object.entries(changes).map(([filePath, change]) => normalizeChange(filePath, change));
  }
  return [];
}

function buildFileChangeStatus(item) {
  const files = normalizeFileChanges(item);
  const label = files.length === 1 ? `已编辑 ${files[0].name}` : files.length > 1 ? `已编辑 ${files.length} 个文件` : '已编辑文件';
  return {
    kind: 'file_change',
    label,
    files,
    changeId: item && item.id || null,
  };
}

module.exports = { buildFileChangeStatus, normalizeFileChanges };
