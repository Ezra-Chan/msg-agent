'use strict';

const fs = require('fs');
const path = require('path');

const PROJECT_MARKERS = new Set([
  '.git', '.msgagent.json', 'package.json', 'pom.xml', 'build.gradle', 'build.gradle.kts',
  'settings.gradle', 'settings.gradle.kts', 'go.mod', 'Cargo.toml', 'pyproject.toml',
  'requirements.txt', 'composer.json', '*.xcodeproj',
]);
const IGNORED_DIRECTORIES = new Set([
  '.git', '.idea', '.vscode', 'node_modules', 'vendor', 'target', 'dist', 'build',
  '.next', '.nuxt', '.cache', 'coverage',
]);
const README_NAMES = ['README.md', 'README.MD', 'readme.md', 'README.txt', 'README'];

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
    const names = fs.readdirSync(directory);
    return names.some((name) => PROJECT_MARKERS.has(name) || name.endsWith('.xcodeproj'));
  } catch (_) {
    return false;
  }
}

function discoverProjects(rootPath, { existingPaths = [], existingIds = [] } = {}) {
  const root = normalizePath(rootPath);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return { ok: false, error: '请选择存在的目录' };
  }

  const existing = new Set(existingPaths.map(normalizePath));
  const usedIds = new Set(existingIds.map(String));
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (error) {
    return { ok: false, error: `读取扫描目录失败：${error.message}` };
  }

  const projects = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || IGNORED_DIRECTORIES.has(entry.name)) continue;
    const directory = path.join(root, entry.name);
    if (existing.has(normalizePath(directory)) || !containsProjectMarker(directory)) continue;
    const baseId = projectId(entry.name);
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) id = `${baseId}-${suffix++}`;
    usedIds.add(id);
    projects.push({ id, name: entry.name, path: directory });
  }

  return { ok: true, root, projects: projects.sort((left, right) => left.path.localeCompare(right.path)) };
}

function cleanDescription(value) {
  return String(value || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[([^\]]+)\]\([^\)]+\)/g, '$1')
    .replace(/^[#>*\-\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

async function readText(filePath) {
  try {
    return await fs.promises.readFile(filePath, 'utf8');
  } catch (_) {
    return '';
  }
}

async function inspectProject(projectPath) {
  const descriptionCandidates = [];
  const keywords = new Set();
  const packageText = await readText(path.join(projectPath, 'package.json'));
  if (packageText) {
    try {
      const pkg = JSON.parse(packageText);
      descriptionCandidates.push(pkg.description);
      const packageKeywords = Array.isArray(pkg.keywords) ? pkg.keywords : String(pkg.keywords || '').split(',');
      packageKeywords.filter(Boolean).forEach((keyword) => keywords.add(String(keyword).trim()));
      const dependencies = { ...pkg.dependencies, ...pkg.devDependencies };
      ['react', 'vue', 'next', 'nuxt', 'electron', 'express', 'nestjs', 'typescript'].forEach((name) => {
        if (dependencies[name] || dependencies[`@${name}/core`]) keywords.add(name);
      });
      keywords.add('nodejs');
    } catch (_) {}
  }

  const markerKeywords = [
    ['pom.xml', ['java', 'maven']],
    ['build.gradle', ['java', 'gradle']],
    ['build.gradle.kts', ['kotlin', 'gradle']],
    ['go.mod', ['go']],
    ['Cargo.toml', ['rust']],
    ['pyproject.toml', ['python']],
    ['requirements.txt', ['python']],
    ['composer.json', ['php']],
  ];
  for (const [marker, values] of markerKeywords) {
    try {
      await fs.promises.access(path.join(projectPath, marker));
      values.forEach((value) => keywords.add(value));
    } catch (_) {}
  }

  const pomText = await readText(path.join(projectPath, 'pom.xml'));
  const pomDescription = pomText.match(/<description>([\s\S]*?)<\/description>/i)?.[1];
  descriptionCandidates.push(pomDescription);

  for (const readmeName of README_NAMES) {
    const readme = await readText(path.join(projectPath, readmeName));
    if (!readme) continue;
    const paragraph = readme.split(/\r?\n/).map(cleanDescription).find((line) => line.length >= 12);
    descriptionCandidates.push(paragraph);
    break;
  }

  return {
    description: descriptionCandidates.map(cleanDescription).find(Boolean) || '',
    keywords: [...keywords].filter(Boolean).slice(0, 20),
  };
}

module.exports = { PROJECT_MARKERS, discoverProjects, inspectProject };
