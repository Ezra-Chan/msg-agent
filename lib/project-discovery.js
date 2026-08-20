'use strict';

const fs = require('fs');
const path = require('path');

const PROJECT_MARKERS = new Set([
  '.git',
  'package.json',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  'go.mod',
  'Cargo.toml',
  'pyproject.toml',
  'requirements.txt',
]);

const IGNORED_DIRECTORIES = new Set([
  '.git', '.idea', '.vscode', 'node_modules', 'vendor', 'target', 'dist', 'build',
]);

function normalizePath(value) {
  return path.resolve(String(value || '').trim());
}

function projectId(name) {
  const normalized = String(name || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'project';
}

function containsProjectMarker(directory) {
  try {
    return fs.readdirSync(directory).some((name) => PROJECT_MARKERS.has(name));
  } catch {
    return false;
  }
}

function discoverProjects(rootPath, { existingPaths = [], existingIds = [], maxDepth = 2 } = {}) {
  const root = normalizePath(rootPath);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return { ok: false, error: '请选择存在的目录' };
  }

  const existing = new Set(existingPaths.map(normalizePath));
  const usedIds = new Set(existingIds.map(String));
  const candidates = [];
  const visit = (directory, depth) => {
    if (existing.has(directory)) return;
    if (containsProjectMarker(directory)) {
      const name = path.basename(directory);
      const baseId = projectId(name);
      let id = baseId;
      let suffix = 2;
      while (usedIds.has(id)) id = `${baseId}-${suffix++}`;
      usedIds.add(id);
      candidates.push({ id, name, path: directory });
      return;
    }
    if (depth >= maxDepth) return;

    let entries = [];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || IGNORED_DIRECTORIES.has(entry.name)) continue;
      visit(path.join(directory, entry.name), depth + 1);
    }
  };

  visit(root, 0);
  return { ok: true, root, projects: candidates.sort((left, right) => left.path.localeCompare(right.path)) };
}

module.exports = { PROJECT_MARKERS, discoverProjects };
