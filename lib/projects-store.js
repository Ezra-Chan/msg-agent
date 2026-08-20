'use strict';

const fs = require('fs');
const path = require('path');
const { dataPath, codePath } = require('./paths');
const { PROJECT_FIELDS, configPath, projectFields, readProjectConfig, writeProjectConfig } = require('./project-config');
const { withInternalIntegrations } = require('./internal-integrations');

function registryPath() {
  const file = process.env.MSG_AGENT_PROJECTS_FILE || dataPath('projects.json');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(codePath('resources', 'projects.template.json'), file);
  }
  return file;
}

function loadRegistryFile() {
  return JSON.parse(fs.readFileSync(registryPath(), 'utf8'));
}

function saveRegistry(registry) {
  fs.writeFileSync(registryPath(), `${JSON.stringify(registry, null, 2)}\n`);
}

function normalizeProjectPath(value) {
  const requestedPath = String(value || '').trim();
  if (!requestedPath) return '';
  const absolutePath = path.resolve(requestedPath);
  try {
    return fs.realpathSync.native(absolutePath);
  } catch (_) {
    return absolutePath;
  }
}

function validateProjectDirectory(value) {
  const projectPath = normalizeProjectPath(value);
  if (!projectPath) return { ok: false, error: '项目目录不能为空' };
  if (!fs.existsSync(projectPath)) return { ok: false, error: '项目目录不存在' };
  try {
    if (!fs.statSync(projectPath).isDirectory()) return { ok: false, error: '项目路径不是目录' };
  } catch (_) {
    return { ok: false, error: '项目目录不可访问' };
  }
  return { ok: true, path: projectPath };
}

function isPathBound(registry, projectPath, excludedEntry) {
  return (registry.projects || []).some((entry) => (
    entry !== excludedEntry && normalizeProjectPath(entry.path) === projectPath
  ));
}

function validateProjectConfigOwnership(projectPath, projectId) {
  const local = readProjectConfig(projectPath);
  if (local.error) return `无法读取已有项目配置：${local.error}`;
  if (!local.config) return '';
  const existingId = String((local.project || {}).id || '').trim();
  if (!existingId) return '目标目录已有 .msgagent.json，但未标识所属项目';
  if (existingId !== projectId) return `目标目录已属于项目「${existingId}」`;
  return '';
}

function resolveProject(entry) {
  if (!entry || !entry.path) return { ...(entry || {}) };
  const local = readProjectConfig(entry.path);
  const project = local.project ? { ...entry, ...local.project } : { ...entry };
  project.path = entry.path;
  if (local.error) project.configError = local.error;
  project.configPath = local.file;
  project.selfDescribed = !!local.project;
  return project;
}

function loadResolvedRegistry() {
  const registry = loadRegistryFile();
  const projects = (registry.projects || []).map(resolveProject);
  const resolved = withInternalIntegrations({ ...registry, projects });
  for (const entry of registry.projects || []) {
    if (!entry.path) continue;
    const local = readProjectConfig(entry.path);
    if (!local.config) continue;
    if (local.config.runAccessTypes) {
      resolved.runAccessTypes = { ...(resolved.runAccessTypes || {}), ...local.config.runAccessTypes };
    }
    if (local.config.platforms) resolved.platforms = { ...resolved.platforms, ...local.config.platforms };
    if (local.config.scaffolding) resolved.scaffolding = { ...(resolved.scaffolding || {}), ...local.config.scaffolding };
  }
  return resolved;
}

function chineseName(project) {
  const name = String(project.name || '').trim();
  if (name) return name;
  const match = String(project.description || '').match(/^【([^】]+)】/);
  return (match && match[1]) || project.id;
}

function listProjects() {
  const registry = loadResolvedRegistry();
  const projects = (registry.projects || []).filter((project) => !project.selfDev).map((project) => ({
    id: project.id,
    name: chineseName(project),
    path: project.path,
    backupPath: (registry.backupWorkspaces && registry.backupWorkspaces[project.id]) || '',
    description: project.description || '',
    keywords: project.keywords || [],
    capabilities: project.capabilities || [],
    frequent: !!project.frequent,
    runAccess: (project.runAccess && project.runAccess.type) || '',
    platform: project.platform || '',
    configPath: project.configPath || configPath(project.path),
    selfDescribed: !!project.selfDescribed,
    configError: project.configError || '',
  }));
  return { projects, runAccessTypes: registry.runAccessTypes || {}, platforms: registry.platforms || {} };
}

function findRegistryProject(registry, id) {
  return (registry.projects || []).find((entry) => entry.id === id || resolveProject(entry).id === id);
}

function normalizeKeywords(keywords) {
  return Array.isArray(keywords)
    ? keywords.map((value) => String(value).trim()).filter(Boolean)
    : String(keywords || '').split(/[,，]/).map((value) => value.trim()).filter(Boolean);
}

function updateProject(id, patch) {
  const registry = loadRegistryFile();
  const entry = findRegistryProject(registry, id);
  if (!entry) return { ok: false, error: `项目「${id}」不存在` };
  const next = projectFields(resolveProject(entry));
  let projectPath = entry.path;
  if (Object.prototype.hasOwnProperty.call(patch, 'path')) {
    const target = validateProjectDirectory(patch.path);
    if (!target.ok) return target;
    if (isPathBound(registry, target.path, entry)) return { ok: false, error: '该项目目录已接入' };
    const ownershipError = validateProjectConfigOwnership(target.path, next.id);
    if (ownershipError) return { ok: false, error: ownershipError };
    projectPath = target.path;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'name')) next.name = String(patch.name || '').trim();
  if (Object.prototype.hasOwnProperty.call(patch, 'description')) next.description = String(patch.description || '').trim();
  if (Object.prototype.hasOwnProperty.call(patch, 'keywords')) next.keywords = normalizeKeywords(patch.keywords);
  if (Object.prototype.hasOwnProperty.call(patch, 'frequent')) next.frequent = !!patch.frequent;
  if (Object.prototype.hasOwnProperty.call(patch, 'platform')) {
    const platform = String(patch.platform || '').trim();
    if (platform) next.platform = platform;
    else delete next.platform;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'runAccess')) {
    const type = String(patch.runAccess || '').trim();
    if (type) next.runAccess = { type };
    else delete next.runAccess;
  }
  try {
    writeProjectConfig(projectPath, next);
  } catch (error) {
    return { ok: false, error: `写入 ${configPath(projectPath)} 失败：${error.message}` };
  }
  for (const field of PROJECT_FIELDS) {
    if (field !== 'id') delete entry[field];
  }
  entry.id = next.id || id;
  entry.path = projectPath;
  if (Object.prototype.hasOwnProperty.call(patch, 'backupPath')) {
    const backupPath = String(patch.backupPath || '').trim();
    registry.backupWorkspaces = registry.backupWorkspaces || {};
    if (backupPath) registry.backupWorkspaces[id] = backupPath;
    else delete registry.backupWorkspaces[id];
  }
  saveRegistry(registry);
  return { ok: true, ...listProjects() };
}

function addProject(project) {
  const id = String((project && project.id) || '').trim();
  if (!id) return { ok: false, error: 'id 不能为空' };
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return { ok: false, error: 'id 只能含字母/数字/下划线/连字符' };
  const target = validateProjectDirectory(project && project.path);
  if (!target.ok) return target;
  const dir = target.path;
  const registry = loadRegistryFile();
  registry.projects = registry.projects || [];
  const resolvedProjects = registry.projects.map(resolveProject);
  if (resolvedProjects.some((item) => item.id === id)) return { ok: false, error: `id「${id}」已存在` };
  if (isPathBound(registry, dir)) return { ok: false, error: '该项目目录已接入' };
  const ownershipError = validateProjectConfigOwnership(dir, id);
  if (ownershipError) return { ok: false, error: ownershipError };
  const config = {
    id,
    description: String(project.description || '').trim(),
    keywords: normalizeKeywords(project.keywords),
    capabilities: ['code', 'query'],
    frequent: false,
  };
  const name = String(project.name || '').trim();
  if (name) config.name = name;
  const runAccess = String(project.runAccess || '').trim();
  if (runAccess) config.runAccess = { type: runAccess };
  const platform = String(project.platform || '').trim();
  if (platform) config.platform = platform;
  try {
    writeProjectConfig(dir, config);
  } catch (error) {
    return { ok: false, error: `写入 ${configPath(dir)} 失败：${error.message}` };
  }
  registry.projects.push({ id, path: dir });
  saveRegistry(registry);
  return { ok: true, ...listProjects() };
}

function deleteProject(id) {
  const registry = loadRegistryFile();
  const entry = findRegistryProject(registry, id);
  if (!entry) return { ok: false, error: `项目「${id}」不存在` };
  registry.projects = (registry.projects || []).filter((project) => project !== entry);
  if (registry.backupWorkspaces) delete registry.backupWorkspaces[id];
  registry.removedProjectIds = Array.from(new Set([...(registry.removedProjectIds || []), entry.id || id]));
  saveRegistry(registry);
  return { ok: true, ...listProjects() };
}

module.exports = { addProject, deleteProject, listProjects, loadRegistryFile, loadResolvedRegistry, registryPath, updateProject };
