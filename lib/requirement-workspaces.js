'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { promisify } = require('util');
const execFile = promisify(require('child_process').execFile);
const { SETUP_STAGE, SETUP_STATUS, setupWorktree } = require('./worktree-setup');
const { isShadowBranch, realBranch, shadowBranch } = require('./shadow-branch');

const TYPE = Object.freeze({ FEATURE: 'feature', FIX: 'fix' });
const BASE = 'origin/master';
const BRANCH_MODE = Object.freeze({ NEW: 'new', EXISTING: 'existing' });

async function git(cwd, ...args) {
  const result = await execFile('git', args, { cwd, timeout: 120000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  return result.stdout.trimEnd();
}

function isGitRepository(directory) {
  try { const info = fs.statSync(path.join(directory, '.git')); return info.isDirectory() || info.isFile(); }
  catch (_) { return false; }
}

function safeDirectoryName(value, fallback = '未命名需求') {
  return String(value || fallback).trim().replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-').replace(/[. ]+$/g, '') || fallback;
}

function listRepositories(project) {
  if (project?.relatedProjects?.length) {
    const multiple = project.relatedProjects.length > 1;
    return project.relatedProjects.flatMap((item) => {
      const projectName = safeDirectoryName(item.name || path.basename(item.path), item.id);
      const repositories = listRepositories(item);
      const singleRepository = repositories.length === 1;
      return repositories.map((repository) => ({
        ...repository,
        name: multiple ? (singleRepository ? projectName : `${projectName}-${repository.name}`) : repository.name,
        relativePath: multiple ? (singleRepository || repository.relativePath === '.' ? projectName : `${projectName}/${repository.relativePath}`) : repository.relativePath,
      }));
    });
  }
  const requested = String(project?.path || '').trim();
  if (!requested) throw new Error('项目目录不能为空');
  let root;
  try { root = fs.realpathSync(requested); }
  catch (_) { throw new Error(`项目目录不存在：${requested}`); }
  let info;
  try { info = fs.statSync(root); }
  catch (error) { throw new Error(`无法读取项目目录：${root}（${error.message}）`); }
  if (!info.isDirectory()) throw new Error(`项目目录不是文件夹：${root}`);
  if (isGitRepository(root)) return [{ name: path.basename(root), relativePath: '.', path: root, projectId: project.id, projectName: project.name }];
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); }
  catch (error) { throw new Error(`无法读取项目目录：${root}（${error.message}）`); }
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => ({ name: entry.name, relativePath: entry.name, path: path.join(root, entry.name), projectId: project.id, projectName: project.name }))
    .filter((item) => isGitRepository(item.path))
    .map((item) => ({ ...item, path: fs.realpathSync(item.path) }))
    .sort((left, right) => left.relativePath.localeCompare(right.relativePath, 'zh-CN'));
}

function workspacesOf(record) {
  if (record?.workspaces?.length) return record.workspaces;
  if (record?.cwd && record?.branch) return [record];
  return [];
}

// 需求根目录是产品创建的容器，仓库工作树之外的目录不属于任何 Git 仓库：
// 归档、释放和删除时连同根目录一起删除（含工具留下的 .joycode 等内容）；根目录本身是 Git 仓库时不动并返回保留的目录。
function clearWorkspaceRoot(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return '';
  if (isGitRepository(cwd)) return cwd;
  fs.rmSync(cwd, { recursive: true, force: true });
  return '';
}

function normalizeRecord(record) {
  const workspaces = workspacesOf(record).map((item) => ({
    name: item.name || path.basename(item.repoPath || item.cwd),
    projectId: item.projectId || record.projectId,
    projectName: item.projectName,
    repoPath: item.repoPath,
    cwd: item.cwd,
    branch: item.branch,
    repository: item.repository,
    baseCommit: item.baseCommit,
    detachedCommit: item.detachedCommit,
    branchMode: item.branchMode,
    setupComplete: item.setupComplete === true || item.setupComplete == null && record.ready === true,
    setupError: item.setupError,
  }));
  const { repoPath, branch, repository, baseCommit, detachedCommit, branchMode, ...rest } = record;
  const normalized = { ...rest, projectIds: [...new Set([record.projectId, ...(record.projectIds || [])].filter(Boolean))], workspaces };
  if (workspaces.length === 1) {
    const [item] = workspaces;
    Object.assign(normalized, { repoPath: item.repoPath, branch: item.branch, repository: item.repository,
      baseCommit: item.baseCommit, detachedCommit: item.detachedCommit, branchMode: item.branchMode });
  }
  return normalized;
}

function requirementWorktreePath(managed, record, records) {
  const name = safeDirectoryName(record.title);
  const reserved = new Set(records.filter((item) => item.id !== record.id && item.cwd).map((item) => path.resolve(item.cwd)));
  let cwd = path.join(managed, name);
  let suffix = 2;
  while (reserved.has(path.resolve(cwd)) || fs.existsSync(cwd)) {
    cwd = path.join(managed, `${name}-${suffix}`);
    suffix += 1;
  }
  return cwd;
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

function checkedOutBranch(item) {
  return realBranch(workspaceHead(item, item.cwd)?.match(/^ref: refs\/heads\/(.+)$/)?.[1] || null) || null;
}

// 工作树检出影子分支；存量需求仍检出真实分支，两者都算合法。
function expectedHeads(item) {
  return [`ref: refs/heads/${item.branch}`, `ref: refs/heads/${shadowBranch(item.branch)}`];
}

async function hasRef(cwd, ref) {
  try { await git(cwd, 'rev-parse', '--verify', ref); return true; } catch (_) { return false; }
}

function remoteBranchName(ref) {
  return String(ref || '').split('/').slice(1).join('/');
}

function verifyWorkspace(record, cwd) {
  if (!record || record.archived || !record.ready) throw new Error('需求已归档或尚未开始开发');
  const entries = workspacesOf(record);
  if (!entries.length || !record.cwd) throw new Error(`需求「${record.title}」尚未绑定开发仓库`);
  let actualRoot;
  let expectedRoot;
  try { actualRoot = fs.realpathSync(cwd); expectedRoot = fs.realpathSync(record.cwd); } catch (_) {}
  if (actualRoot && expectedRoot && actualRoot === expectedRoot && entries.every((item) => expectedHeads(item).includes(workspaceHead(item, item.cwd)))) return record;
  const invalid = entries.find((item) => !expectedHeads(item).includes(workspaceHead(item, item.cwd)));
  const detail = invalid ? `${invalid.cwd}（${invalid.branch}）` : `${record.cwd}（需求根目录）`;
  const actualBranch = invalid && checkedOutBranch(invalid);
  if (actualBranch) throw new Error(`需求「${record.title}」的目录或分支已变化：${invalid.cwd} 当前为 ${actualBranch}，绑定为 ${invalid.branch}。如为主动切换，请在需求管理中对该仓库点「切换分支」或确认「绑定当前分支」；临时切换请切回原分支。`);
  throw new Error(`需求「${record.title}」的目录或分支已变化，请检查 ${detail}；不会改用其他目录`);
}

function createRequirementStore(root, options = {}) {
  const file = path.join(root, 'requirements.json');
  const busy = new Set();
  const starting = new Map();
  const backgroundSetup = new Map();
  const runSetupInBackground = options.backgroundSetup === true;
  const initializeWorktree = options.setupWorktree || setupWorktree;
  const setupKey = (id, repoPath) => `${id}\u0000${repoPath}`;
  function setupInProgress(record) {
    return workspacesOf(record).some((item) => backgroundSetup.has(setupKey(record.id, item.repoPath)));
  }
  function updateWorkspace(id, repoPath, patch) {
    const record = read().find((item) => item.id === id);
    if (!record) return null;
    return save({ ...record, workspaces: workspacesOf(record).map((item) => item.repoPath === repoPath ? { ...item, ...patch } : item) });
  }
  function read() {
    try {
      const records = JSON.parse(fs.readFileSync(file, 'utf8'));
      return records.map(normalizeRecord);
    } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  function save(record) {
    const normalized = normalizeRecord(record);
    const records = read().filter((item) => item.id !== normalized.id);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify([...records, normalized], null, 2));
    fs.renameSync(`${file}.tmp`, file);
    return normalized;
  }
  function get(projectId, id) {
    const record = read().find((item) => item.projectId === projectId && item.id === id);
    if (!record) throw new Error('项目下找不到该需求');
    return record;
  }
  function create(projectId, title, type = TYPE.FEATURE, projectIds) {
    const name = String(title || '').trim();
    if (!name || name.length > 120 || !Object.values(TYPE).includes(type)) throw new Error('请输入有效的需求名称和类型');
    return save({ id: randomUUID(), projectId, projectIds, title: name, type, ready: false, archived: false, workspaces: [] });
  }
  function upsertFromBoard(projectId, boardTask, title, projectIds) {
    if (!boardTask?.key || !boardTask.requirementName) throw new Error('看板需求信息无效');
    const requestedTitle = title == null ? '' : String(title).trim();
    if (title != null && (!requestedTitle || requestedTitle.length > 120)) throw new Error('请输入有效的需求名称');
    const existing = read().find((item) => item.projectId === projectId && item.boardTask?.key === boardTask.key);
    const name = requestedTitle || existing?.title || boardTask.requirementName.trim();
    if (existing) {
      const current = projectIds ? updateProjects(existing.projectId, existing.id, projectIds) : existing;
      return save({ ...current, title: name, archived: false, boardTask });
    }
    return save({ id: randomUUID(), projectId, projectIds, title: name.slice(0, 120), type: TYPE.FEATURE,
      ready: false, archived: false, workspaces: [], boardTask });
  }
  function updateProjects(projectId, id, projectIds) {
    const record = get(projectId, id);
    const nextIds = [...new Set([projectId, ...(projectIds || [])].filter(Boolean))];
    const removed = new Set((record.projectIds || [record.projectId]).filter((item) => !nextIds.includes(item)));
    if (workspacesOf(record).some((item) => removed.has(item.projectId || record.projectId))) throw new Error('请先移除已取消关联项目下的开发仓库');
    return save({ ...record, projectIds: nextIds });
  }
  function start(project, id, branchName, mode = BRANCH_MODE.NEW, repoPath, setupOptions = {}) {
    const record = get(project.id, id);
    if (starting.has(record.id)) return starting.get(record.id);
    const operation = prepare(project, id, branchName, mode, repoPath, setupOptions).finally(() => starting.delete(record.id));
    starting.set(record.id, operation);
    return operation;
  }
  function resolveWorkspaces(project, requested, record, branchName, mode) {
    const available = listRepositories(project);
    if (!available.length) throw new Error(`项目目录不是 Git 仓库，也未在子目录找到 Git 仓库：${project.path}`);
    const existing = workspacesOf(record);
    let selections;
    if (requested != null) selections = Array.isArray(requested) ? requested : [requested];
    else if (existing.length) selections = [];
    else if (available.length === 1) selections = [available[0].path];
    else throw new Error(`该项目目录包含多个 Git 仓库，请选择目标仓库：${available.map((item) => item.relativePath).join('、')}`);
    if (!selections.length && !existing.length) throw new Error('请至少选择一个目标仓库');
    const find = (value) => {
      if (!value) return null;
      let target;
      try { target = fs.realpathSync(value); } catch (_) { return null; }
      return available.find((item) => item.path === target) || null;
    };
    const selected = new Map();
    for (const entry of existing) {
      const repository = find(entry.repoPath) || (!entry.repoPath && available.length === 1 ? available[0] : null);
      if (!repository) throw new Error(`需求原仓库不在当前项目中：${entry.repoPath || entry.cwd}`);
      const locked = record.ready || !!entry.baseCommit;
      selected.set(repository.path, { ...entry, ...repository, repoPath: repository.path,
        branch: locked ? entry.branch : branchName || entry.branch,
        branchMode: locked ? entry.branchMode || mode : mode || entry.branchMode });
    }
    for (const selection of selections) {
      const config = typeof selection === 'string' ? { repoPath: selection } : selection;
      const repository = find(config?.repoPath);
      if (!repository) throw new Error(`所选仓库不属于该项目：${config?.repoPath || ''}`);
      const previous = selected.get(repository.path);
      const locked = !!previous && (record.ready || !!previous.baseCommit);
      const branch = String(locked ? previous?.branch : config.branch || branchName || previous?.branch || '').trim();
      const branchMode = locked ? previous?.branchMode || config.mode || mode : config.mode || mode || previous?.branchMode;
      selected.set(repository.path, { ...previous, ...repository, repoPath: repository.path, branch, branchMode });
    }
    return [...selected.values()];
  }
  async function prepare(project, id, branchName, mode, repoPath, setupOptions) {
    const current = get(project.id, id);
    if (current.archived) throw new Error('请先恢复已归档的需求');
    if (current.ready && repoPath == null) return verifyWorkspace(current, current.cwd);
    const selected = await Promise.all(resolveWorkspaces(project, repoPath, current, branchName, mode).map(async (item) => ({
      ...item,
      repository: fs.realpathSync(await git(item.repoPath, 'rev-parse', '--path-format=absolute', '--git-common-dir')),
    })));
    if (selected.some((item) => busy.has(item.repository))) throw new Error('所选仓库正在准备工作区，请稍后重试');
    selected.forEach((item) => busy.add(item.repository));
    try {
      const record = get(project.id, id);
      if (record.archived) throw new Error('请先恢复已归档的需求');
      const configuredRoot = String(typeof options.worktreeRoot === 'function' ? options.worktreeRoot() : options.worktreeRoot || '').trim();
      const managed = configuredRoot ? path.resolve(configuredRoot) : path.join(root, 'worktrees');
      fs.mkdirSync(managed, { recursive: true });
      const cwd = record.cwd || requirementWorktreePath(fs.realpathSync(managed), record, read());
      const previous = workspacesOf(record);
      if (fs.existsSync(cwd) && !previous.length) throw new Error(`需求目录已存在，未改动：${cwd}`);
      let working = { ...record, cwd, ready: false, workspaces: selected.map((item) => ({
        ...item,
        cwd: item.cwd || path.join(cwd, item.name),
      })) };
      for (const [repositoryIndex, item] of working.workspaces.entries()) {
        const report = (progress) => setupOptions.onProgress?.({
          ...progress,
          progress: Math.round((repositoryIndex + progress.progress / 100) / working.workspaces.length * 100),
          requirementId: id,
          repositoryCwd: item.cwd,
          repositoryName: item.name,
        });
        async function completeSetup(currentItem) {
          if (currentItem.setupComplete) {
            report({ stage: SETUP_STAGE.COMPLETE, status: SETUP_STATUS.SUCCESS, progress: 100, message: `${currentItem.name} 初始化已完成` });
            return;
          }
          if (!runSetupInBackground) {
            await initializeWorktree(currentItem.cwd, { ...setupOptions, onProgress: report });
            const completed = { ...currentItem, setupComplete: true, setupError: undefined };
            working = save({ ...working, workspaces: working.workspaces.map((target) => target.repoPath === currentItem.repoPath ? completed : target) });
            return;
          }
          const key = setupKey(id, currentItem.repoPath);
          if (backgroundSetup.has(key)) {
            report({ stage: SETUP_STAGE.INSTALL, status: SETUP_STATUS.RUNNING, progress: 0, message: `${currentItem.name} 正在后台安装依赖` });
            return;
          }
          backgroundSetup.set(key, (async () => {
            try {
              await initializeWorktree(currentItem.cwd, { ...setupOptions, onProgress: report });
              updateWorkspace(id, currentItem.repoPath, { setupComplete: true, setupError: undefined });
            } catch (error) {
              report({ stage: SETUP_STAGE.COMPLETE, status: SETUP_STATUS.ERROR, progress: 100,
                message: `${currentItem.name} 依赖安装失败，不影响开发`, detail: error.message });
              updateWorkspace(id, currentItem.repoPath, { setupComplete: true, setupError: error.message });
            } finally { backgroundSetup.delete(key); }
          })());
        }
        report({ stage: SETUP_STAGE.CREATE, status: SETUP_STATUS.RUNNING, progress: 0, message: `创建 ${item.name} worktree` });
        const branch = String(item.branch || '').trim();
        if (!Object.values(BRANCH_MODE).includes(item.branchMode) || !branch || branch.startsWith('-') || (await git(item.repoPath, 'check-ref-format', '--branch', branch)) !== branch) throw new Error(`仓库 ${item.name} 的分支名无效`);
        let existing = item.branchMode === BRANCH_MODE.EXISTING;
        if (!existing && !branch.startsWith(`${record.type}/`)) throw new Error(`新分支名须以 ${record.type}/ 开头`);
        if (read().some((other) => other.id !== id && workspacesOf(other).some((target) => target.repository === item.repository && target.branch === branch))) throw new Error(`仓库 ${item.name} 的分支已绑定其他需求`);
        const repoRoot = fs.realpathSync(await git(item.repoPath, 'rev-parse', '--show-toplevel'));
        if (!path.relative(repoRoot, item.cwd).startsWith(`..${path.sep}`) && !path.isAbsolute(path.relative(repoRoot, item.cwd))) throw new Error('需求目录不能位于项目源码目录内');
        const present = fs.existsSync(item.cwd);
        if (present && !item.baseCommit) throw new Error(`需求目录已存在，未改动：${item.cwd}`);
        const head = present ? workspaceHead(item, item.cwd) : null;
        const shadow = shadowBranch(branch);
        const upstream = () => git(item.cwd, 'for-each-ref', '--format=%(upstream)', `refs/heads/${shadow}`);
        async function verifyNoUpstream() {
          if (await upstream()) await git(item.cwd, 'branch', '--unset-upstream');
          if (await upstream()) throw new Error('未能解除新分支的远端跟踪');
        }
        if ([`ref: refs/heads/${branch}`, `ref: refs/heads/${shadow}`].includes(head)) {
          if (!existing) await verifyNoUpstream();
          await completeSetup(item);
          continue;
        }
        if (present && (existing || head !== (item.detachedCommit || item.baseCommit)
          || await git(item.cwd, 'status', '--porcelain', '--untracked-files=all', '--ignored'))) {
          throw new Error(`需求目录未能安全恢复，已保留：${item.cwd}`);
        }
        let baseCommit;
        const localBranch = await hasRef(item.repoPath, `refs/heads/${branch}`);
        const localShadow = await hasRef(item.repoPath, `refs/heads/${shadow}`);
        if (!existing && (localBranch || localShadow)) {
          if (item.baseCommit) existing = true;
          else throw new Error(`仓库 ${item.name} 的本地分支已存在，请选择使用已有分支`);
        }
        // 真实分支不存在（新建后还没推送过）时沿用影子分支
        if (existing) baseCommit = await git(item.repoPath, 'rev-parse', '--verify', `refs/heads/${localBranch ? branch : shadow}^{commit}`);
        else {
          await git(item.repoPath, 'fetch', 'origin', '--prune', '--force');
          baseCommit = await git(item.repoPath, 'rev-parse', '--verify', `${BASE}^{commit}`);
        }
        const pending = { ...item, branch, branchMode: existing ? BRANCH_MODE.EXISTING : item.branchMode,
          baseCommit: item.baseCommit || baseCommit, detachedCommit: present ? head : baseCommit };
        working = save({ ...working, workspaces: working.workspaces.map((target) => target.repoPath === item.repoPath ? pending : target) });
        if (!previous.some((entry) => entry.cwd === cwd)) fs.mkdirSync(cwd, { recursive: true });
        await git(item.repoPath, 'worktree', 'prune', '--expire', 'now');
        if (existing) {
          if (!localShadow) {
            await git(item.repoPath, 'branch', '--no-track', shadow, branch);
            if (await hasRef(item.repoPath, `refs/remotes/origin/${branch}`)) await git(item.repoPath, 'branch', `--set-upstream-to=origin/${branch}`, shadow);
          }
          await git(item.repoPath, 'worktree', 'add', item.cwd, shadow);
        }
        else {
          if (!present) await git(item.repoPath, 'worktree', 'add', '--detach', item.cwd, baseCommit);
          await git(item.cwd, 'checkout', '--no-track', '-b', shadow, BASE);
          await verifyNoUpstream();
        }
        await completeSetup(pending);
      }
      const latest = get(project.id, id);
      return save(verifyWorkspace({ ...latest, cwd, ready: true,
        workspaces: workspacesOf(latest).map((item) => ({ ...item, cwd: item.cwd || path.join(cwd, item.name) })) }, cwd));
    } finally { selected.forEach((item) => busy.delete(item.repository)); }
  }
  function archive(projectId, id, archived, isInUse) {
    const record = get(projectId, id);
    if (starting.has(id) || setupInProgress(record) || workspacesOf(record).some((item) => busy.has(item.repository)) || isInUse?.(record)) throw new Error('需求工作区正在使用，请先结束任务或等待后台依赖安装完成');
    if (!archived) return save({ ...record, archived: false });
    const entries = workspacesOf(record);
    if (!entries.length) return save({ ...record, archived: true, ready: false });
    entries.forEach((item) => busy.add(item.repository));
    return (async () => {
      try {
        for (const item of entries) {
          if (!fs.existsSync(item.cwd)) continue;
          const head = workspaceHead(item, item.cwd);
          const expected = [...expectedHeads(item), item.detachedCommit, item.baseCommit].filter(Boolean);
          if (!expected.includes(head)) throw new Error(`仓库 ${item.name} 的目录或分支已变化，已保留：${item.cwd}`);
          const changes = await git(item.cwd, 'status', '--porcelain', '--untracked-files=all');
          if (changes) throw new Error(`仓库 ${item.name} 含有未提交或未跟踪文件，已保留：\n${changes.slice(0, 320)}`);
        }
        for (const item of entries) {
          if (fs.existsSync(item.cwd)) await git(item.repoPath, 'worktree', 'remove', '--force', item.cwd);
          else await git(item.repoPath, 'worktree', 'prune', '--expire', 'now');
        }
        const keptWorkspaceDir = clearWorkspaceRoot(record.cwd);
        const saved = save({ ...record, archived: true, ready: false,
          workspaces: entries.map((item) => ({ ...item, branchMode: BRANCH_MODE.EXISTING, setupComplete: false })) });
        return keptWorkspaceDir ? { ...saved, keptWorkspaceDir } : saved;
      } finally { entries.forEach((item) => busy.delete(item.repository)); }
    })();
  }
  async function release(projectId, id, isInUse) {
    const record = get(projectId, id);
    if (!record.archived) throw new Error('只能释放已归档的需求工作区');
    const entries = workspacesOf(record);
    if (!record.ready) return record;
    if (starting.has(id) || entries.some((item) => busy.has(item.repository)) || isInUse?.(record)) throw new Error('工作区仍在使用');
    entries.forEach((item) => busy.add(item.repository));
    try {
      verifyWorkspace({ ...record, archived: false }, record.cwd);
      for (const item of entries) {
        const changes = await git(item.cwd, 'status', '--porcelain', '--untracked-files=all');
        if (changes) throw new Error(`仓库 ${item.name} 含有未提交或未跟踪文件，已保留：\n${changes.slice(0, 320)}`);
      }
      for (const item of entries) await git(item.repoPath, 'worktree', 'remove', '--force', item.cwd);
      const keptWorkspaceDir = clearWorkspaceRoot(record.cwd);
      const saved = save({ ...record, ready: false, workspaces: entries.map((item) => ({ ...item, branchMode: BRANCH_MODE.EXISTING, setupComplete: false })) });
      return keptWorkspaceDir ? { ...saved, keptWorkspaceDir } : saved;
    } finally { entries.forEach((item) => busy.delete(item.repository)); }
  }
  async function deleteRecord(projectId, id, isInUse) {
    const record = get(projectId, id);
    const entries = workspacesOf(record);
    if (starting.has(id) || setupInProgress(record) || entries.some((item) => busy.has(item.repository)) || isInUse?.(record)) throw new Error('需求仍在使用，请先结束任务或等待后台依赖安装完成');
    entries.forEach((item) => busy.add(item.repository));
    try {
      for (const item of entries) {
        if (!fs.existsSync(item.cwd)) continue;
        const head = workspaceHead(item, item.cwd);
        const expected = [...expectedHeads(item), item.detachedCommit, item.baseCommit].filter(Boolean);
        if (!expected.includes(head)) throw new Error(`仓库 ${item.name} 的目录或分支已变化，已保留：${item.cwd}`);
        const changes = await git(item.cwd, 'status', '--porcelain', '--untracked-files=all');
        if (changes) throw new Error(`仓库 ${item.name} 含有未提交或未跟踪文件，已保留：\n${changes.slice(0, 320)}`);
      }
      for (const item of entries) {
        if (fs.existsSync(item.cwd)) await git(item.repoPath, 'worktree', 'remove', '--force', item.cwd);
        else await git(item.repoPath, 'worktree', 'prune', '--expire', 'now');
      }
      clearWorkspaceRoot(record.cwd);
      const records = read().filter((item) => item.id !== record.id);
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(records, null, 2));
      fs.renameSync(`${file}.tmp`, file);
      fs.rmSync(path.join(root, 'vscode', `requirement-${encodeURIComponent(id)}.code-workspace`), { force: true });
      return record;
    } finally { entries.forEach((item) => busy.delete(item.repository)); }
  }
  async function removeRepository(projectId, id, repoPath, isInUse) {
    const record = get(projectId, id);
    if (!record.ready || record.archived) throw new Error('只能移除进行中需求的仓库');
    const entries = workspacesOf(record);
    if (entries.length < 2) throw new Error('需求至少保留一个仓库；如需全部释放，请先归档');
    let actual;
    try { actual = fs.realpathSync(repoPath); } catch (_) { throw new Error('目标仓库不存在'); }
    const target = entries.find((item) => item.repoPath === actual);
    if (!target) throw new Error('需求未绑定该仓库');
    if (starting.has(id) || backgroundSetup.has(setupKey(id, target.repoPath)) || busy.has(target.repository) || isInUse?.(record)) throw new Error('工作区仍在使用或正在后台安装依赖');
    busy.add(target.repository);
    try {
      if (fs.existsSync(target.cwd)) {
        verifyWorkspace(record, record.cwd);
        const changes = await git(target.cwd, 'status', '--porcelain', '--untracked-files=all');
        if (changes) throw new Error(`仓库 ${target.name} 含有未提交或未跟踪文件，已保留：\n${changes.slice(0, 320)}`);
        await git(target.cwd, 'worktree', 'remove', '--force', target.cwd);
      } else {
        await git(target.repoPath, 'worktree', 'prune', '--expire', 'now');
      }
      return save({ ...record, workspaces: entries.filter((item) => item.repoPath !== actual) });
    } finally { busy.delete(target.repository); }
  }
  async function bindCurrentBranch(projectId, id, cwd, branch, isInUse) {
    const record = get(projectId, id);
    if (!record.ready || record.archived) throw new Error('只能为进行中的开发需求更换绑定分支');
    const entries = workspacesOf(record);
    const target = entries.find(item => item.cwd === cwd);
    if (!target) throw new Error('该工作目录不属于此需求');
    if (starting.has(id) || setupInProgress(record) || entries.some(item => busy.has(item.repository)) || isInUse?.(record)) throw new Error('工作区仍在使用或正在后台安装依赖，请稍后再试');
    const checkBranch = () => {
      if (!branch || checkedOutBranch(target) !== branch) throw new Error('工作目录或当前分支已变化，请刷新；只能绑定该需求工作区实际检出的本地分支');
    };
    checkBranch();
    busy.add(target.repository);
    try {
      if (read().some(other => other.id !== id && workspacesOf(other).some(item => item.repository === target.repository && item.branch === branch))) throw new Error('该分支已绑定其他需求');
      const baseCommit = await git(target.cwd, 'rev-parse', '--verify', 'HEAD^{commit}');
      checkBranch();
      if (isInUse?.(record)) throw new Error('工作区仍在使用');
      const current = get(projectId, id);
      return save({ ...current, workspaces: workspacesOf(current).map(item => item.cwd === cwd
        ? { ...item, branch, branchMode: BRANCH_MODE.EXISTING, baseCommit, detachedCommit: undefined } : item) });
    } finally { busy.delete(target.repository); }
  }
  async function branchSnapshot(target) {
    const [localResult, remoteResult, changes] = await Promise.all([
      git(target.cwd, 'for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads'),
      git(target.cwd, 'for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/remotes'),
      git(target.cwd, 'status', '--porcelain', '--untracked-files=all'),
    ]);
    return {
      current: checkedOutBranch(target),
      boundBranch: target.branch,
      branches: localResult.split('\n').map((name) => name.trim()).filter((name) => name && !isShadowBranch(name)),
      remoteBranches: remoteResult.split('\n').map((name) => name.trim()).filter((name) => name && !name.endsWith('/HEAD') && !isShadowBranch(remoteBranchName(name))),
      clean: !changes,
      changes: changes.slice(0, 320),
    };
  }
  async function listBranches(projectId, id, cwd) {
    const record = get(projectId, id);
    if (!record.ready || record.archived) throw new Error('只能为进行中的开发需求切换分支');
    const target = workspacesOf(record).find((item) => item.cwd === cwd);
    if (!target) throw new Error('该工作目录不属于此需求');
    return branchSnapshot(target);
  }
  async function switchWorkspace(target, requested, id) {
    const changes = await git(target.cwd, 'status', '--porcelain', '--untracked-files=all');
    if (changes) throw new Error(`仓库 ${target.name} 含有未提交或未跟踪文件，请先提交或暂存后再切换分支：\n${changes.slice(0, 320)}`);
    await git(target.repoPath, 'worktree', 'prune', '--expire', 'now');
    const [localResult, remoteResult] = await Promise.all([
      git(target.cwd, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'),
      git(target.cwd, 'for-each-ref', '--format=%(refname:short)', 'refs/remotes'),
    ]);
    const locals = localResult.split('\n').map((name) => name.trim()).filter(Boolean);
    const remotes = remoteResult.split('\n').map((name) => name.trim()).filter((name) => name && !name.endsWith('/HEAD'));
    const expectedBranch = remotes.includes(requested) ? remoteBranchName(requested) : requested;
    const remoteTarget = remotes.includes(requested) ? requested : remotes.find((ref) => remoteBranchName(ref) === expectedBranch) || null;
    const shadow = shadowBranch(expectedBranch);
    if (!locals.includes(expectedBranch) && !remoteTarget && !locals.includes(shadow)) throw new Error('分支不存在，请刷新后重试');
    if (read().some((other) => other.id !== id && workspacesOf(other).some((item) => item.repository === target.repository && item.branch === expectedBranch))) throw new Error('该分支已绑定其他需求');
    // 工作树始终检出影子分支：已有影子分支直接切换，否则基于真实分支（本地或远端）创建
    if (locals.includes(shadow)) await git(target.cwd, 'switch', shadow);
    else if (remoteTarget) await git(target.cwd, 'switch', '-c', shadow, '--track', remoteTarget);
    else await git(target.cwd, 'switch', '-c', shadow, '--no-track', expectedBranch);
    const actual = checkedOutBranch(target);
    if (actual !== expectedBranch) throw new Error('切换后未检出目标分支，请刷新后重试');
    if (read().some((other) => other.id !== id && workspacesOf(other).some((item) => item.repository === target.repository && item.branch === actual))) throw new Error('该分支已绑定其他需求');
    const baseCommit = await git(target.cwd, 'rev-parse', '--verify', `refs/heads/${shadow}^{commit}`);
    return { branch: expectedBranch, branchMode: BRANCH_MODE.EXISTING, baseCommit, detachedCommit: undefined };
  }
  async function switchBranch(projectId, id, cwd, branch, isInUse) {
    const record = get(projectId, id);
    if (!record.ready || record.archived) throw new Error('只能为进行中的开发需求切换分支');
    const entries = workspacesOf(record);
    const target = entries.find((item) => item.cwd === cwd);
    if (!target) throw new Error('该工作目录不属于此需求');
    if (starting.has(id) || setupInProgress(record) || entries.some((item) => busy.has(item.repository)) || isInUse?.(record)) throw new Error('工作区仍在使用或正在后台安装依赖，请稍后再试');
    const requested = String(branch || '').trim();
    if (!requested) throw new Error('请选择目标分支');
    busy.add(target.repository);
    try {
      const binding = await switchWorkspace(target, requested, id);
      const current = get(projectId, id);
      return save({ ...current, workspaces: workspacesOf(current).map((item) => item.cwd === cwd ? { ...item, ...binding } : item) });
    } finally { busy.delete(target.repository); }
  }
  async function createIterationBranch(projectId, id, branch, isInUse) {
    const record = get(projectId, id);
    if (!record.ready || record.archived) throw new Error('只能为进行中的开发需求创建迭代分支');
    const entries = workspacesOf(record);
    if (!entries.length) throw new Error('需求尚未绑定开发仓库');
    if (starting.has(id) || setupInProgress(record) || entries.some((item) => busy.has(item.repository)) || isInUse?.(record)) throw new Error('工作区仍在使用或正在后台安装依赖，请稍后再试');
    const requested = String(branch || '').trim();
    if (!requested || requested.startsWith('-')) throw new Error('请输入有效的分支名');
    let validName = '';
    try { validName = await git(entries[0].repoPath, 'check-ref-format', '--branch', requested); } catch (_) { validName = ''; }
    if (validName !== requested) throw new Error('分支名格式无效，请检查是否包含空格或 .. 等字符');
    const findBranch = async (target) => {
      const [localResult, remoteResult] = await Promise.all([
        git(target.repoPath, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'),
        git(target.repoPath, 'for-each-ref', '--format=%(refname:short)', 'refs/remotes'),
      ]);
      const locals = localResult.split('\n').map((name) => name.trim()).filter(Boolean);
      const local = locals.includes(requested) || locals.includes(shadowBranch(requested));
      const remote = remoteResult.split('\n').map((name) => name.trim()).filter((name) => name && !name.endsWith('/HEAD'))
        .some((ref) => ref.split('/').slice(1).join('/') === requested);
      return { local, remote };
    };
    entries.forEach((item) => busy.add(item.repository));
    try {
      const switched = [];
      const skipped = [];
      const failed = [];
      const updates = new Map();
      for (const target of entries) {
        try {
          const changes = await git(target.cwd, 'status', '--porcelain', '--untracked-files=all');
          if (changes) { skipped.push({ name: target.name, cwd: target.cwd, reason: '有未提交或未跟踪文件' }); continue; }
          let found = await findBranch(target);
          if (!found.local && !found.remote) {
            await git(target.repoPath, 'fetch', 'origin', '--prune', '--force');
            found = await findBranch(target);
          }
          let binding;
          let created = false;
          if (found.local || found.remote) {
            binding = await switchWorkspace(target, requested, id);
          } else {
            await git(target.repoPath, 'rev-parse', '--verify', `${BASE}^{commit}`);
            const shadow = shadowBranch(requested);
            await git(target.cwd, 'checkout', '--no-track', '-b', shadow, BASE);
            const actual = checkedOutBranch(target);
            if (actual !== requested) throw new Error('创建后未检出目标分支');
            const baseCommit = await git(target.cwd, 'rev-parse', '--verify', `refs/heads/${shadow}^{commit}`);
            binding = { branch: requested, branchMode: BRANCH_MODE.NEW, baseCommit, detachedCommit: undefined };
            created = true;
          }
          updates.set(target.cwd, binding);
          switched.push({ name: target.name, cwd: target.cwd, branch: binding.branch, created });
        } catch (error) {
          const name = target.name || target.repoPath;
          if (/未提交|未跟踪/.test(error.message)) skipped.push({ name, cwd: target.cwd, reason: '有未提交或未跟踪文件' });
          else if (/分支不存在/.test(error.message)) skipped.push({ name, cwd: target.cwd, reason: '分支不存在' });
          else if (/已绑定其他需求/.test(error.message)) skipped.push({ name, cwd: target.cwd, reason: '该分支已绑定其他需求' });
          else failed.push({ name, cwd: target.cwd, reason: error.message });
        }
      }
      const current = get(projectId, id);
      const record = updates.size ? save({ ...current, workspaces: workspacesOf(current).map((item) => updates.has(item.cwd) ? { ...item, ...updates.get(item.cwd) } : item) }) : current;
      return { record, switched, skipped, failed };
    } finally { entries.forEach((item) => busy.delete(item.repository)); }
  }
  function reserves(cwd) {
    if (!cwd) return false;
    let actualPath;
    try { actualPath = fs.realpathSync(cwd); } catch (_) { actualPath = path.resolve(cwd); }
    return read().some((record) => record.cwd === actualPath || workspacesOf(record).some((item) => item.cwd === actualPath));
  }
  function workspaceFolders(record) {
    const entries = workspacesOf(record);
    return entries.map((item) => ({ name: `${record.title}${entries.length > 1 ? ` · ${item.name}` : ''} · ${item.branch}`, path: item.cwd }));
  }
  function writeWorkspace(target, records) {
    const folders = [];
    const unavailable = [];
    for (const record of records) {
      try {
        verifyWorkspace(record, record.cwd);
        folders.push(...workspaceFolders(record));
      } catch (error) { unavailable.push({ id: record.id, title: record.title, error: error.message }); }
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
      } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
    }
    return { path: target, folders, unavailable };
  }
  function overview(projectId, create = false) {
    const target = path.join(root, 'vscode', `project-${encodeURIComponent(projectId)}.code-workspace`);
    if (!create && !fs.existsSync(target)) return null;
    return writeWorkspace(target, read().filter((item) => (item.projectIds || [item.projectId]).includes(projectId) && item.ready && !item.archived));
  }
  function vscode(projectId, id) {
    const record = get(projectId, id);
    verifyWorkspace(record, record.cwd);
    const entries = workspacesOf(record);
    if (entries.length === 1) return entries[0].cwd;
    const target = path.join(root, 'vscode', `requirement-${encodeURIComponent(id)}.code-workspace`);
    return writeWorkspace(target, [record]).path;
  }
  return { list: (projectId) => read().filter((item) => !projectId || (item.projectIds || [item.projectId]).includes(projectId)), get, create, upsertFromBoard, updateProjects, start, archive, release, deleteRecord,
    removeRepository, bindCurrentBranch, listBranches, switchBranch, createIterationBranch, reserves, overview, vscode, repositories: listRepositories };
}

module.exports = { BASE, BRANCH_MODE, TYPE, checkedOutBranch, clearWorkspaceRoot, createRequirementStore, listRepositories, verifyWorkspace, workspacesOf };
