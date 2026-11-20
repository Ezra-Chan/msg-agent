'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { promisify } = require('util');
const execFile = promisify(require('child_process').execFile);

const TYPE = Object.freeze({ FEATURE: 'feature', FIX: 'fix' });
const BASE = 'origin/master';
const BRANCH_MODE = Object.freeze({ NEW: 'new', EXISTING: 'existing' });

async function git(cwd, ...args) {
  const result = await execFile('git', args, { cwd, timeout: 120000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  return result.stdout.trimEnd();
}

function isGitRepository(directory) {
  try { const info = fs.statSync(path.join(directory, '.git')); return info.isDirectory() || info.isFile(); }
  catch (_) { return false; }
}

function listRepositories(project) {
  const requested = String(project?.path || '').trim();
  if (!requested) throw new Error('项目目录不能为空');
  let root;
  try { root = fs.realpathSync(requested); }
  catch (_) { throw new Error(`项目目录不存在：${requested}`); }
  let info;
  try { info = fs.statSync(root); }
  catch (error) { throw new Error(`无法读取项目目录：${root}（${error.message}）`); }
  if (!info.isDirectory()) throw new Error(`项目目录不是文件夹：${root}`);
  if (isGitRepository(root)) return [{ name: path.basename(root), relativePath: '.', path: root }];
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); }
  catch (error) { throw new Error(`无法读取项目目录：${root}（${error.message}）`); }
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => ({ name: entry.name, relativePath: entry.name, path: path.join(root, entry.name) }))
    .filter((item) => isGitRepository(item.path))
    .map((item) => ({ ...item, path: fs.realpathSync(item.path) }))
    .sort((left, right) => left.relativePath.localeCompare(right.relativePath, 'zh-CN'));
}

function resolveRepositoryPath(project, requested, record) {
  const repositories = listRepositories(project);
  const find = (value) => {
    if (!value) return null;
    let target;
    try { target = fs.realpathSync(value); } catch (_) { return null; }
    return repositories.find((item) => item.path === target) || null;
  };
  const selectedRequested = find(requested);
  if (requested && !selectedRequested) throw new Error(`所选仓库不属于该项目：${requested}`);
  if (selectedRequested) return selectedRequested.path;
  const selectedRecord = find(record?.repoPath);
  if (selectedRecord) return selectedRecord.path;
  if (record?.repoPath) throw new Error(`需求原仓库不在当前项目中：${record.repoPath}`);
  if (!repositories.length) throw new Error(`项目目录不是 Git 仓库，也未在子目录找到 Git 仓库：${project.path}`);
  if (repositories.length === 1) return repositories[0].path;
  throw new Error(`该项目目录包含多个 Git 仓库，请选择目标仓库：${repositories.map((item) => item.relativePath).join('、')}`);
}

function workspaceHead(record, cwd) {
  try {
    const root = fs.realpathSync(cwd);
    const pointer = fs.readFileSync(path.join(root, '.git'), 'utf8').trim();
    if (!pointer.startsWith('gitdir: ')) return null;
    const admin = fs.realpathSync(path.resolve(root, pointer.slice('gitdir: '.length)));
    const common = fs.realpathSync(path.resolve(admin, fs.readFileSync(path.join(admin, 'commondir'), 'utf8').trim()));
    const backlink = fs.realpathSync(fs.readFileSync(path.join(admin, 'gitdir'), 'utf8').trim());
    if (root === record.cwd && common === record.repository && backlink === path.join(root, '.git')) {
      return fs.readFileSync(path.join(admin, 'HEAD'), 'utf8').trim();
    }
  } catch (_) {}
  return null;
}

function verifyWorkspace(record, cwd) {
  if (!record || record.archived || !record.ready) throw new Error('需求已归档或尚未开始开发');
  if (workspaceHead(record, cwd) === `ref: refs/heads/${record.branch}`) return record;
  throw new Error(`需求「${record.title}」的目录或分支已变化，请检查 ${record.cwd}（${record.branch}）；不会改用其他目录`);
}

function createRequirementStore(root) {
  const file = path.join(root, 'requirements.json');
  const busy = new Set();
  const starting = new Map();
  function read() {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  function save(record) {
    const records = read().filter((item) => item.id !== record.id);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify([...records, record], null, 2));
    fs.renameSync(`${file}.tmp`, file);
    return record;
  }
  function get(projectId, id) {
    const record = read().find((item) => item.projectId === projectId && item.id === id);
    if (!record) throw new Error('项目下找不到该需求');
    return record;
  }
  function create(projectId, title, type = TYPE.FEATURE) {
    const name = String(title || '').trim();
    if (!name || name.length > 120 || !Object.values(TYPE).includes(type)) throw new Error('请输入有效的需求名称和类型');
    return save({ id: randomUUID(), projectId, title: name, type, ready: false, archived: false });
  }
  function start(project, id, branchName, mode = BRANCH_MODE.NEW, repoPath) {
    const record = get(project.id, id);
    if (starting.has(record.id)) return starting.get(record.id);
    const operation = prepare(project, id, branchName, mode, repoPath).finally(() => starting.delete(record.id));
    starting.set(record.id, operation);
    return operation;
  }

  async function prepare(project, id, branchName, mode, repoPath) {
    const current = get(project.id, id);
    if (current.archived) throw new Error('请先恢复已归档的需求');
    if (current.ready) return verifyWorkspace(current, current.cwd);
    const projectRepository = resolveRepositoryPath(project, repoPath, current);
    const repository = fs.realpathSync(await git(projectRepository, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
    if (busy.has(repository)) throw new Error('该仓库正在准备工作区，请稍后重试');
    busy.add(repository);
    try {
      const record = get(project.id, id);
      if (record.archived) throw new Error('请先恢复已归档的需求');
      if (record.ready) return verifyWorkspace(record, record.cwd);
      const branch = String(record.branch || branchName || '').trim();
      if (record.repository && record.repository !== repository) throw new Error('项目仓库已更换');
      if (!Object.values(BRANCH_MODE).includes(mode) || !branch || branch.startsWith('-') || (await git(projectRepository, 'check-ref-format', '--branch', branch)) !== branch) throw new Error('分支名无效');
      const existing = (record.branchMode || mode) === BRANCH_MODE.EXISTING;
      if (!existing && !branch.startsWith(`${record.type}/`)) throw new Error(`新分支名须以 ${record.type}/ 开头`);
      if (read().some((other) => other.id !== id && other.repository === repository && other.branch === branch)) throw new Error('该分支已绑定其他需求');
      const managed = path.join(root, 'worktrees');
      fs.mkdirSync(managed, { recursive: true });
      const cwd = path.join(fs.realpathSync(managed), id);
      const repoRoot = fs.realpathSync(await git(projectRepository, 'rev-parse', '--show-toplevel'));
      if (!path.relative(repoRoot, cwd).startsWith(`..${path.sep}`) && !path.isAbsolute(path.relative(repoRoot, cwd))) throw new Error('需求目录不能位于项目源码目录内');
      const present = fs.existsSync(cwd);
      if (present && !record.baseCommit) throw new Error(`需求目录已存在，未改动：${cwd}`);
      const head = present ? workspaceHead(record, cwd) : null;
      const upstream = () => git(cwd, 'for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`);
      async function verifyNoUpstream() {
        if (await upstream()) await git(cwd, 'branch', '--unset-upstream');
        if (await upstream()) throw new Error('未能解除新分支的远端跟踪');
      }
      if (head === `ref: refs/heads/${branch}`) {
        if (!existing) await verifyNoUpstream();
        return save(verifyWorkspace({ ...record, ready: true }, cwd));
      }
      if (present && (existing || head !== (record.detachedCommit || record.baseCommit)
        || await git(cwd, 'status', '--porcelain', '--untracked-files=all', '--ignored'))) {
        throw new Error(`需求目录未能安全恢复，已保留：${cwd}`);
      }
      let baseCommit;
      if (existing) {
        baseCommit = await git(projectRepository, 'rev-parse', '--verify', `refs/heads/${branch}^{commit}`);
      } else {
        await git(projectRepository, 'fetch', 'origin');
        baseCommit = await git(projectRepository, 'rev-parse', '--verify', `${BASE}^{commit}`);
        if (await git(projectRepository, 'branch', '--list', branch)) throw new Error('本地分支已存在，请选择使用已有分支');
      }
      const pending = save({ ...record, cwd, repoPath: projectRepository, branch, repository, baseCommit: existing ? record.baseCommit || baseCommit : baseCommit, detachedCommit: present ? head : baseCommit, branchMode: existing ? BRANCH_MODE.EXISTING : BRANCH_MODE.NEW });
      try {
        if (existing) await git(projectRepository, 'worktree', 'add', cwd, branch);
        else {
          if (!present) await git(projectRepository, 'worktree', 'add', '--detach', cwd, baseCommit);
          await git(cwd, 'checkout', '--no-track', '-b', branch, BASE);
          await verifyNoUpstream();
        }
        return save(verifyWorkspace({ ...pending, ready: true }, cwd));
      } catch (error) {
        if (!fs.existsSync(cwd)) save(record);
        throw error;
      }
    } finally { busy.delete(repository); }
  }
  function archive(projectId, id, archived, isInUse) {
    const record = get(projectId, id);
    if (starting.has(id) || busy.has(record.repository) || isInUse?.(record)) throw new Error('需求工作区正在使用，请先结束任务并关闭终端和编辑器');
    return save({ ...record, archived: !!archived });
  }
  async function release(projectId, id, isInUse) {
    const record = get(projectId, id);
    if (!record.archived || !record.ready) throw new Error('只能释放已归档的需求工作区');
    if (busy.has(record.repository) || isInUse?.(record)) throw new Error('工作区仍在使用');
    busy.add(record.repository);
    try {
      verifyWorkspace({ ...record, archived: false }, record.cwd);
      const changes = await git(record.cwd, 'status', '--porcelain', '--untracked-files=all', '--ignored');
      if (changes) throw new Error(`目录含有未提交、未跟踪或被忽略的文件，已保留：\n${changes.slice(0, 320)}`);
      await git(record.cwd, 'worktree', 'remove', record.cwd);
      return save({ ...record, ready: false, branchMode: BRANCH_MODE.EXISTING });
    } finally { busy.delete(record.repository); }
  }
  function reserves(cwd) {
    if (!cwd) return false;
    let actualPath;
    try { actualPath = fs.realpathSync(cwd); } catch (_) { actualPath = path.resolve(cwd); }
    return read().some((record) => record.cwd === actualPath);
  }

  function overview(projectId, create = false) {
    const target = path.join(root, 'vscode', `project-${encodeURIComponent(projectId)}.code-workspace`);
    if (!create && !fs.existsSync(target)) return null;
    const folders = [];
    const unavailable = [];
    for (const record of read().filter((item) => item.projectId === projectId && item.ready && !item.archived)) {
      try {
        verifyWorkspace(record, record.cwd);
        folders.push({ name: `${record.title} · ${record.branch}`, path: record.cwd });
      } catch (error) {
        unavailable.push({ id: record.id, title: record.title, error: error.message });
      }
    }
    folders.sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
    let previous = {};
    if (fs.existsSync(target)) {
      const content = fs.readFileSync(target, 'utf8');
      try { previous = JSON.parse(content); } catch (_) { throw new Error(`项目总览文件不是有效的 JSON，已保留原文件，请修正后重试：${target}`); }
      if (!previous || typeof previous !== 'object' || Array.isArray(previous)) throw new Error(`项目总览文件格式无效，已保留原文件：${target}`);
    }
    if (JSON.stringify(previous.folders) !== JSON.stringify(folders)) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const temporary = `${target}.tmp`;
      try {
        fs.writeFileSync(temporary, `${JSON.stringify({ ...previous, folders }, null, 2)}\n`, { mode: 0o600 });
        fs.renameSync(temporary, target);
      } finally {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
      }
    }
    return { path: target, folders, unavailable };
  }

  return { list: (projectId) => read().filter((item) => item.projectId === projectId), get, create, start, archive, release, reserves, overview, repositories: listRepositories };
}

module.exports = { BASE, BRANCH_MODE, TYPE, createRequirementStore, listRepositories, verifyWorkspace };
