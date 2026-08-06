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

// 项目显示名：优先独立 name 字段，回落 description 开头的【xxx】，再回落 id
function chineseName(project) {
  const name = String(project.name || '').trim();
  if (name) return name;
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
    backupPath: (reg.backupWorkspaces && reg.backupWorkspaces[p.id]) || '',
    description: p.description || '',
    keywords: p.keywords || [],
    capabilities: p.capabilities || [],
    frequent: !!p.frequent,
    runAccess: (p.runAccess && p.runAccess.type) || '',
    platform: p.platform || '',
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
  if (patch.name !== undefined) {
    const nm = String(patch.name || '').trim();
    if (nm) p.name = nm; else delete p.name;   // 清空则回落到【】/id
  }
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

  saveRegistry(reg);
  return listProjects();
}

// 新建项目并写回。project: { id, path, description?, keywords?, runAccess? }
// 校验:id/path 必填,id 唯一。返回 { ok, error?, projects? }
function addProject(project) {
  const id = String((project && project.id) || '').trim();
  const dir = String((project && project.path) || '').trim();
  if (!id) return { ok: false, error: 'id 不能为空' };
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return { ok: false, error: 'id 只能含字母/数字/下划线/连字符' };
  if (!dir) return { ok: false, error: '项目目录不能为空' };
  if (!fs.existsSync(dir)) return { ok: false, error: '项目目录不存在' };

  const reg = loadRegistry();
  reg.projects = reg.projects || [];
  if (reg.projects.some((p) => p.id === id)) return { ok: false, error: `id「${id}」已存在` };

  const keywords = Array.isArray(project.keywords)
    ? project.keywords
    : String(project.keywords || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  const entry = {
    id,
    path: dir,
    description: String(project.description || '').trim(),
    keywords,
    capabilities: ['code', 'query'],
    frequent: false,
  };
  const nm = String(project.name || '').trim();
  if (nm) entry.name = nm;
  const run = String((project.runAccess) || '').trim();
  if (run) entry.runAccess = { type: run };

  reg.projects.push(entry);
  saveRegistry(reg);
  return { ok: true, ...listProjects() };
}

module.exports = { listProjects, updateProject, addProject, registryPath };
