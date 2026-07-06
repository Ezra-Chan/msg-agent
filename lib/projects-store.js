'use strict';
// 项目注册表读写：供设置面板展示/编辑项目信息。
// 写回 projects.json(dataPath 优先,与 router 的 REGISTRY_PATH 解析一致)。
// router.loadRegistry() 每次读盘无缓存,故写回后路由端下次自动读到新值。

const fs = require('fs');
const { dataPath, codePath } = require('./paths');

// 与 lib/router.js 一致：优先可写的 dataPath 副本,回落代码库原件
function registryPath() {
  return fs.existsSync(dataPath('projects.json')) ? dataPath('projects.json') : codePath('projects.json');
}

function loadRegistry() {
  return JSON.parse(fs.readFileSync(registryPath(), 'utf8'));
}

function saveRegistry(reg) {
  fs.writeFileSync(registryPath(), JSON.stringify(reg, null, 2) + '\n');
}

// 从 description 开头的【xxx】提取中文名,无则用 id
function chineseName(project) {
  const m = String(project.description || '').match(/^【([^】]+)】/);
  return (m && m[1]) || project.id;
}

// 列出全部项目(附中文名) + 运行方式说明,供前端展示
// selfDev 项目(msg-agent 自身)不参与展示——它靠顶部「开发 msg-agent」按钮进入，不混在业务项目列表里
function listProjects() {
  const reg = loadRegistry();
  const projects = (reg.projects || []).filter((p) => !p.selfDev).map((p) => ({
    id: p.id,
    name: chineseName(p),
    path: p.path,
    description: p.description || '',
    keywords: p.keywords || [],
    capabilities: p.capabilities || [],
    frequent: !!p.frequent,
    runAccess: (p.runAccess && p.runAccess.type) || '',
    platform: p.platform || '',
    dev: p.dev || null,
  }));
  return { projects, runAccessTypes: reg.runAccessTypes || {} };
}

// 更新某项目的可编辑字段并写回。patch: { frequent?, description?, keywords?, runAccess? }
// keywords 支持传数组或逗号分隔字符串；runAccess 传 type 字符串(''表示清除)
function updateProject(id, patch) {
  const reg = loadRegistry();
  const p = (reg.projects || []).find((x) => x.id === id);
  if (!p) return null;

  if (typeof patch.frequent === 'boolean') p.frequent = patch.frequent;
  if (typeof patch.description === 'string') p.description = patch.description;
  if (patch.keywords !== undefined) {
    p.keywords = Array.isArray(patch.keywords)
      ? patch.keywords
      : String(patch.keywords).split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  }
  if (patch.runAccess !== undefined) {
    const t = String(patch.runAccess || '').trim();
    if (t) p.runAccess = { type: t };
    else delete p.runAccess;
  }
  if (patch.dev !== undefined) {
    const d = patch.dev || {};
    const merged = {
      featureBranch: (d.featureBranch || '').trim(),
      preBranch: (d.preBranch || '').trim(),
      requirement: (d.requirement || '').trim(),
    };
    if (merged.featureBranch || merged.preBranch || merged.requirement) p.dev = merged;
    else delete p.dev;
  }

  saveRegistry(reg);
  return listProjects();
}

module.exports = { listProjects, updateProject, registryPath };
