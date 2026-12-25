'use strict';

const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const gitInfo = require('../lib/git-info');
const workspaceFiles = require('../lib/workspace-files');
const { createTerminalManager } = require('./terminal-manager');
const VSCODE_OPENER_ID = 'vscode';

function childDirectories(parent, matcher) {
  if (!parent) return [];
  try {
    return fs.readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && matcher.test(entry.name))
      .map((entry) => path.join(parent, entry.name));
  } catch (_) {
    return [];
  }
}

function windowsIdeaCommands() {
  if (process.platform !== 'win32') return [];
  const commands = [];
  const installRoots = [
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'JetBrains'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'),
  ];
  for (const root of installRoots) {
    for (const directory of childDirectories(root, /^IntelliJ IDEA/i)) {
      commands.push(path.join(directory, 'bin', 'idea64.exe'));
    }
  }
  const toolboxRoot = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'JetBrains', 'Toolbox', 'apps');
  for (const product of ['IDEA-U', 'IDEA-C']) {
    for (const channel of childDirectories(path.join(toolboxRoot || '', product), /^ch-/i)) {
      for (const version of childDirectories(channel, /.+/)) commands.push(path.join(version, 'bin', 'idea64.exe'));
    }
  }
  commands.push('idea64.exe', 'idea.cmd', 'idea');
  return commands;
}

const WORKSPACE_OPENERS = Object.freeze([
  {
    id: 'folder',
    label: process.platform === 'darwin' ? 'Finder' : '文件夹',
    actionLabel: process.platform === 'darwin' ? '在 Finder 中打开' : '打开所在文件夹',
    system: true,
  },
  {
    id: VSCODE_OPENER_ID,
    label: 'VSCode',
    appName: 'Visual Studio Code',
    command: 'code',
    windowsCommands: [
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe'),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft VS Code', 'Code.exe'),
      process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft VS Code', 'Code.exe'),
      'code',
    ],
  },
  {
    id: 'cursor',
    label: 'Cursor',
    actionLabel: '用Cursor打开',
    appName: 'Cursor',
    command: 'cursor',
    windowsCommands: [
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'cursor', 'Cursor.exe'),
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Cursor', 'Cursor.exe'),
      'cursor',
    ],
  },
  {
    id: 'idea',
    label: 'IDEA',
    actionLabel: '用IDEA打开',
    appNames: ['IntelliJ IDEA', 'IntelliJ IDEA CE'],
    windowsCommands: windowsIdeaCommands(),
  },
  {
    id: 'wechat-devtools',
    label: '微信开发者工具',
    actionLabel: '用微信开发者工具打开',
    appNames: ['wechatwebdevtools', '微信开发者工具'],
    windowsCommands: [
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, '微信开发者工具', '微信开发者工具.exe'),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Tencent', '微信开发者工具', '微信开发者工具.exe'),
      process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Tencent', '微信web开发者工具', '微信开发者工具.exe'),
    ],
  },
  {
    id: 'android-studio',
    label: 'Android Studio',
    actionLabel: '用Android Studio打开',
    appName: 'Android Studio',
    command: 'studio',
    windowsCommands: [
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Android', 'Android Studio', 'bin', 'studio64.exe'),
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Android Studio', 'bin', 'studio64.exe'),
      'studio64.exe',
      'studio',
    ],
  },
  {
    id: 'xcode',
    label: 'Xcode',
    actionLabel: '用Xcode打开',
    appName: 'Xcode',
  },
  {
    id: 'joycode',
    label: 'JoyCode',
    actionLabel: '用JoyCode打开',
    appName: 'JoyCode',
    command: 'joycode',
    windowsCommands: [
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'JoyCode', 'JoyCode.exe'),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'JoyCode', 'JoyCode.exe'),
      'joycode',
    ],
  },
  {
    id: 'sourcetree',
    label: 'SourceTree',
    appName: 'Sourcetree',
    windowsCommands: [
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'SourceTree', 'SourceTree.exe'),
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Atlassian', 'SourceTree', 'SourceTree.exe'),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Atlassian', 'SourceTree', 'SourceTree.exe'),
    ],
  },
  {
    id: 'terminal',
    label: process.platform === 'win32' ? 'PowerShell' : '终端',
    actionLabel: process.platform === 'win32' ? '用PowerShell打开' : undefined,
    appName: 'Terminal',
    windowsCommands: [
      process.env.SystemRoot && path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      'powershell.exe',
    ],
    windowsArgs: () => ['-NoExit'],
  },
  { id: 'iterm2', label: 'iTerm2', appName: 'iTerm' },
]);

function execFileOk(command, args) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 8000, env: process.env }, (error) => resolve(!error));
  });
}

function spawnDetached(command, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, detached: true, stdio: 'ignore', env: process.env, windowsHide: false });
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });
}

async function resolveWorkspaceOpener(opener) {
  if (opener.system) return { opener, command: null };
  if (process.platform === 'darwin') {
    for (const appName of opener.appNames || [opener.appName]) {
      if (appName && await execFileOk('/usr/bin/open', ['-Ra', appName])) return { opener, command: '/usr/bin/open', appName };
    }
    if (opener.command && await execFileOk(opener.command, ['--version'])) return { opener, command: opener.command };
    return null;
  }
  const commands = process.platform === 'win32' ? opener.windowsCommands : [opener.command];
  for (const command of commands || []) {
    if (!command) continue;
    if (path.isAbsolute(command)) {
      try {
        fs.accessSync(command, fs.constants.F_OK);
        return { opener, command };
      } catch (_) {}
    } else if (await execFileOk(command, ['--version'])) {
      return { opener, command };
    }
  }
  return null;
}

async function workspaceOpeners() {
  const resolved = await Promise.all(WORKSPACE_OPENERS.map(resolveWorkspaceOpener));
  return resolved.filter(Boolean).map(({ opener }) => ({
    id: opener.id,
    label: opener.label,
    actionLabel: opener.actionLabel,
    available: true,
  }));
}

function vscodeOpenCommand(resolved, target, platform = process.platform) {
  if (platform === 'darwin' && resolved.appName) {
    return { command: '/usr/bin/open', args: ['-n', '-a', resolved.appName, '--args', '--new-window', target] };
  }
  return { command: resolved.command, args: ['--new-window', target] };
}

function registerWorkspaceIpc({ ipcMain, shell, resolveConvWorkdir, resolveConvRepositories, resolveProjectWorkdir, generateCommitMessage, getScheduler }) {
  const terminalManager = createTerminalManager();
  const mutations = new Set();
  const editors = new Map();
  ipcMain.on('workspace:editorOpen', ({ sender }, id, open) => {
    if (!editors.has(sender)) {
      editors.set(sender, new Set());
      sender.once('destroyed', () => editors.delete(sender));
    }
    if (open) editors.get(sender).add(id);
    else editors.get(sender).delete(id);
  });

  async function mutateWorkspace(id, action) {
    const workspace = resolveConvWorkdir(id);
    if (!workspace.requirementId) return action(workspace.cwd);
    const operation = { id };
    mutations.add(operation);
    let lease;
    try {
      lease = await getScheduler().acquire(
        { path: workspace.cwd, requirement: { id: workspace.requirementId } },
        { exactDir: workspace.cwd, exclusive: true },
      );
      const current = resolveConvWorkdir(id);
      if (current.cwd !== workspace.cwd || current.requirementId !== workspace.requirementId) throw new Error('需求工作目录已变化');
      return await action(current.cwd);
    } finally {
      lease?.release();
      mutations.delete(operation);
    }
  }

  function repositoryWorkdir(id, repositoryCwd) {
    const { cwd } = resolveConvWorkdir(id);
    if (!repositoryCwd) return cwd;
    const repository = typeof resolveConvRepositories === 'function' ? resolveConvRepositories(id).find((item) => item.cwd === repositoryCwd) : null;
    if (!repository) throw new Error('仓库不属于当前需求');
    return repository.cwd;
  }

  function resolveProjectRepositories(projectIdOrIds, workspaceMode) {
    const projectIds = [...new Set((Array.isArray(projectIdOrIds) ? projectIdOrIds : [projectIdOrIds])
      .map((projectId) => String(projectId || '').trim())
      .filter(Boolean))];
    const repositories = [];
    const seenCwds = new Set();
    for (const projectId of projectIds) {
      const resolved = resolveProjectWorkdir(projectId, workspaceMode);
      const cwdKey = path.resolve(resolved.cwd);
      if (seenCwds.has(cwdKey)) continue;
      seenCwds.add(cwdKey);
      repositories.push(resolved);
    }
    return repositories;
  }

  async function openWorkspaceAt(cwd, openerId, newWindow = false) {
    if (!cwd) return { ok: false, error: '无工作目录' };
    const opener = WORKSPACE_OPENERS.find((item) => item.id === openerId);
    if (!opener) return { ok: false, error: '不支持的打开方式' };
    const resolved = await resolveWorkspaceOpener(opener);
    if (!resolved) return { ok: false, error: `未检测到${opener.label}` };
    let ok;
    if (newWindow && openerId === VSCODE_OPENER_ID) {
      const launch = vscodeOpenCommand(resolved, cwd);
      const directory = fs.statSync(cwd).isDirectory() ? cwd : path.dirname(cwd);
      ok = launch.command === '/usr/bin/open'
        ? await execFileOk(launch.command, launch.args)
        : await spawnDetached(launch.command, launch.args, directory);
    } else if (opener.system) {
      ok = !(await shell.openPath(cwd));
    } else if (process.platform === 'darwin') {
      ok = await execFileOk('/usr/bin/open', ['-a', resolved.appName || opener.appName, cwd]);
    } else {
      const args = process.platform === 'win32' && opener.windowsArgs ? opener.windowsArgs(cwd) : [cwd];
      ok = await spawnDetached(resolved.command, args, cwd);
    }
    return ok ? { ok: true, opener: opener.id } : { ok: false, error: `无法用${opener.label}打开` };
  }

  async function openWorkspace(id, openerId) {
    const { cwd, requirementId } = resolveConvWorkdir(id);
    return openWorkspaceAt(cwd, openerId, !!requirementId);
  }

  async function openProjectWorkspace(projectId, workspaceMode, openerId) {
    const { cwd } = resolveProjectWorkdir(projectId, workspaceMode);
    return openWorkspaceAt(cwd, openerId);
  }

  ipcMain.handle('workspace:info', async (event, id) => {
    try {
      const { cwd, label, projectId, requirementId } = resolveConvWorkdir(id);
      const repositories = typeof resolveConvRepositories === 'function' ? resolveConvRepositories(id) : [];
      const [info, repositoryInfo] = await Promise.all([
        gitInfo.gitInfo(cwd),
        Promise.all(repositories.map(async (repository) => ({ ...repository, ...await gitInfo.gitInfo(repository.cwd) }))),
      ]);
      const workspaceLabel = !requirementId && repositories.length > 1
        ? repositories.map((repository) => repository.name).join('、')
        : label;
      return { cwd, label: workspaceLabel, projectId, requirementId, repositories: repositoryInfo, ...info };
    } catch (error) {
      return { cwd: '', label: '', projectId: null, isRepo: false, branch: '', branches: [], files: [], stagedFiles: [], unstagedFiles: [], ahead: 0, behind: 0, error: error.message };
    }
  });
  ipcMain.handle('workspace:projectInfo', async (event, projectIdOrIds, workspaceMode) => {
    try {
      const resolvedProjects = resolveProjectRepositories(projectIdOrIds, workspaceMode);
      if (!resolvedProjects.length) throw new Error('请至少选择一个项目');
      const repositories = await Promise.all(resolvedProjects.map(async (resolved) => ({
        projectId: resolved.projectId,
        cwd: resolved.cwd,
        name: resolved.label,
        ...await gitInfo.gitInfo(resolved.cwd),
      })));
      return {
        ...resolvedProjects[0],
        ...repositories[0],
        ...(repositories.length > 1 ? {
          label: resolvedProjects.map((project) => project.label).join('、'),
          repositories,
        } : {}),
      };
    } catch (error) {
      return { cwd: '', label: '', projectId: null, isRepo: false, branch: '', branches: [], files: [], stagedFiles: [], unstagedFiles: [], ahead: 0, behind: 0, error: error.message };
    }
  });
  ipcMain.handle('workspace:switchBranch', async (event, id, branch) => {
    const { cwd, requirementId } = resolveConvWorkdir(id);
    if (requirementId) return { ok: false, error: '需求分支请在「设置 → 需求」中对该仓库点「切换分支」，或手动切换后确认「绑定当前分支」' };
    return gitInfo.switchBranch(cwd, branch);
  });
  ipcMain.handle('workspace:projectSwitchBranch', async (event, projectId, workspaceMode, branch) => {
    const { cwd } = resolveProjectWorkdir(projectId, workspaceMode);
    return gitInfo.switchBranch(cwd, branch);
  });
  ipcMain.handle('workspace:gitAction', async (event, id, action, options, repositoryCwd) => {
    const cwd = repositoryWorkdir(id, repositoryCwd);
    return mutateWorkspace(id, () => gitInfo.gitAction(cwd, action, options));
  });
  ipcMain.handle('workspace:projectGitAction', async (event, projectId, workspaceMode, action, options) => {
    const { cwd } = resolveProjectWorkdir(projectId, workspaceMode);
    return gitInfo.gitAction(cwd, action, options);
  });
  ipcMain.handle('workspace:gitStage', async (event, id, action, file, oldPath, repositoryCwd) => {
    const cwd = repositoryWorkdir(id, repositoryCwd);
    return mutateWorkspace(id, () => gitInfo.gitStage(cwd, action, file, oldPath));
  });
  ipcMain.handle('workspace:gitHistory', async (event, id, limit, repositoryCwd) => {
    const cwd = repositoryWorkdir(id, repositoryCwd);
    return gitInfo.gitHistory(cwd, limit);
  });
  ipcMain.handle('workspace:fileDiff', async (event, id, file, oldPath, repositoryCwd) => {
    try {
      let { cwd } = resolveConvWorkdir(id);
      if (repositoryCwd) {
        const repositories = typeof resolveConvRepositories === 'function' ? resolveConvRepositories(id) : [];
        const repository = repositories.find((item) => item.cwd === repositoryCwd);
        if (!repository) throw new Error('仓库不属于当前需求');
        cwd = repository.cwd;
      }
      return await gitInfo.gitFileDiff(cwd, file, oldPath);
    } catch (error) {
      return `(读取 diff 失败: ${error.message})`;
    }
  });
  ipcMain.handle('workspace:projectFileDiff', async (event, projectId, workspaceMode, file, oldPath) => {
    try {
      const { cwd } = resolveProjectWorkdir(projectId, workspaceMode);
      return await gitInfo.gitFileDiff(cwd, file, oldPath);
    } catch (error) {
      return `(读取 diff 失败: ${error.message})`;
    }
  });
  ipcMain.handle('workspace:fileContents', async (event, id, file, oldPath, repositoryCwd) => {
    try {
      const cwd = repositoryWorkdir(id, repositoryCwd);
      return await gitInfo.gitFileContents(cwd, file, oldPath);
    } catch (error) {
      return { ok: false, error: `读取文件对比失败：${error.message}` };
    }
  });
  ipcMain.handle('workspace:generateCommitMessage', async (event, id, repositoryCwd) => {
    if (typeof generateCommitMessage !== 'function') return { ok: false, error: '提交信息生成能力不可用' };
    try {
      const cwd = repositoryWorkdir(id, repositoryCwd);
      return await generateCommitMessage(id, cwd);
    } catch (error) {
      return { ok: false, error: error.message || '生成提交信息失败' };
    }
  });
  ipcMain.handle('workspace:listDirectory', (event, id, relativePath) => {
    const { cwd } = resolveConvWorkdir(id);
    return workspaceFiles.listDirectory(cwd, relativePath);
  });
  ipcMain.handle('workspace:searchFiles', (event, id, query) => {
    const { cwd } = resolveConvWorkdir(id);
    return workspaceFiles.searchFiles(cwd, query);
  });
  ipcMain.handle('workspace:searchText', (event, id, query) => {
    const { cwd } = resolveConvWorkdir(id);
    return workspaceFiles.searchText(cwd, query);
  });
  ipcMain.handle('workspace:readFile', (event, id, relativePath) => {
    const { cwd } = resolveConvWorkdir(id);
    return workspaceFiles.readFile(cwd, relativePath);
  });
  ipcMain.handle('workspace:writeFile', (event, id, relativePath, content) => {
    return mutateWorkspace(id, (cwd) => workspaceFiles.writeFile(cwd, relativePath, content));
  });
  ipcMain.handle('workspace:revealEntry', async (event, id, relativePath) => {
    try {
      const { cwd } = resolveConvWorkdir(id);
      const target = workspaceFiles.entryTarget(cwd, relativePath);
      if (!target.ok) return target;
      if (target.isDirectory) {
        const failed = await shell.openPath(target.absolutePath);
        return failed ? { ok: false, error: failed } : { ok: true };
      }
      shell.showItemInFolder(target.absolutePath);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message || '无法在文件管理器中打开' };
    }
  });
  ipcMain.handle('workspace:renameEntry', (event, id, relativePath, nextName) => {
    return mutateWorkspace(id, (cwd) => workspaceFiles.renameEntry(cwd, relativePath, nextName));
  });
  ipcMain.handle('workspace:deleteEntry', async (event, id, relativePath) => {
    try {
      return await mutateWorkspace(id, async (cwd) => {
        const target = workspaceFiles.entryTarget(cwd, relativePath);
        if (!target.ok) return target;
        if (target.isRoot) return { ok: false, error: '不能删除工作区根目录' };
        await shell.trashItem(target.absolutePath);
        return { ok: true, path: target.relativePath };
      });
    } catch (error) {
      return { ok: false, error: error.message || '删除失败' };
    }
  });
  ipcMain.handle('workspace:openers', () => workspaceOpeners());
  ipcMain.handle('workspace:open', (event, id, openerId = 'vscode') => openWorkspace(id, openerId));
  ipcMain.handle('workspace:projectOpen', (event, projectId, workspaceMode, openerId = 'vscode') => openProjectWorkspace(projectId, workspaceMode, openerId));
  ipcMain.handle('workspace:openVscode', (event, id) => openWorkspace(id, 'vscode'));
  ipcMain.handle('workspace:terminal:start', (event, id, dimensions, terminalId) => {
    try {
      const { cwd } = resolveConvWorkdir(id);
      return terminalManager.start(event.sender, id, cwd, dimensions, terminalId);
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle('workspace:terminal:write', (event, id, data) => terminalManager.write(event.sender, id, data));
  ipcMain.handle('workspace:terminal:resize', (event, id, cols, rows) => terminalManager.resize(event.sender, id, cols, rows));
  ipcMain.handle('workspace:terminal:interrupt', (event, id) => terminalManager.interrupt(event.sender, id));
  ipcMain.handle('workspace:terminal:stop', (event, id) => terminalManager.stop(event.sender, id));
  ipcMain.handle('workspace:terminal:detach', (event, id) => terminalManager.detach(event.sender, id));
  ipcMain.handle('workspace:terminal:list', (event) => terminalManager.list(event.sender));

  return {
    openVscode: (target) => openWorkspaceAt(target, VSCODE_OPENER_ID, true),
    inUse: (ids) => [...mutations].some((operation) => ids.has(operation.id)) || terminalManager.inUse(ids) || [...editors.values()].some((open) => [...ids].some((id) => open.has(id))),
    stopTerminal: (sender, id) => terminalManager.stopConversation(sender, id),
    destroy: () => terminalManager.destroy(),
  };
}

module.exports = { WORKSPACE_OPENERS, registerWorkspaceIpc, vscodeOpenCommand };
