'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { registerWorkspaceIpc } = require('../app/workspace-ipc');

test('新任务选择项目后显示项目级工作区面板', () => {
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const panel = fs.readFileSync('app/renderer/src/components/WorkspacePanel.jsx', 'utf8');

  assert.match(chat, /selectedProjectIds\.length[\s\S]*?<WorkspacePanel[\s\S]*?projectId=\{selectedProjectId\}[\s\S]*?projectIds=\{selectedProjectIds\}[\s\S]*?workspaceMode=\{selectedWorkspace\}/);
  assert.match(panel, /WorkspacePanel\(\{ convId, projectId, projectIds, workspaceMode \}\)/);
  assert.match(panel, /projectWorkspaceInfo\(targetProjectIds\.length > 1 \? targetProjectIds : primaryProjectId, workspaceMode\)/);
  assert.match(panel, /openProjectWorkspace\(primaryProjectId, workspaceMode, openerId\)/);
  assert.match(panel, /switchProjectWorkspaceBranch\(primaryProjectId, workspaceMode, branch\)/);
  assert.match(panel, /projectWorkspaceGitAction\(actionProjectId, workspaceMode, action\)/);
});

test('项目级工作区接口复用项目目录解析且不提前创建会话', () => {
  const workspaceIpc = fs.readFileSync('app/workspace-ipc.js', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');

  assert.match(workspaceIpc, /workspace:projectOpen/);
  assert.match(workspaceIpc, /workspace:projectSwitchBranch/);
  assert.match(workspaceIpc, /workspace:projectGitAction/);
  assert.match(workspaceIpc, /workspace:projectFileDiff/);
  assert.match(workspaceIpc, /resolveProjectWorkdir\(projectId, workspaceMode\)/);
  assert.match(preload, /openProjectWorkspace/);
  assert.match(preload, /switchProjectWorkspaceBranch/);
  assert.match(preload, /projectWorkspaceGitAction/);
  assert.match(preload, /projectWorkspaceFileDiff/);
});

test('预会话项目面板不提供依赖会话的内置编辑器', () => {
  const panel = fs.readFileSync('app/renderer/src/components/WorkspacePanel.jsx', 'utf8');

  assert.match(panel, /const projectMode = !convId && targetProjectIds\.length > 0/);
  assert.match(panel, /const openerItems = projectMode[\s\S]*?\? openers\.map/);
  assert.match(panel, /infoState\.key === targetKey/);
  assert.match(panel, /refreshTargetKey === targetKeyRef\.current/);
  assert.match(panel, /key=\{`\$\{targetKey\}:\$\{f\.path\}`\}/);
  assert.match(panel, /disabled=\{loading \|\| !repoReady\}/);
});

test('旧目标操作完成后不会作废新目标的刷新请求', () => {
  const panel = fs.readFileSync('app/renderer/src/components/WorkspacePanel.jsx', 'utf8');

  assert.match(panel, /const refresh = useCallback\(async \(\) => \{\s*if \(targetKey !== targetKeyRef\.current\) return;\s*const refreshSeq = \+\+refreshSeqRef\.current;/);
});

test('项目预会话在同项目后台任务运行时仍允许 Git 操作', () => {
  const panel = fs.readFileSync('app/renderer/src/components/WorkspacePanel.jsx', 'utf8');

  assert.match(panel, /const runningTaskIds = new Set\(Object\.values\(s\.runningByConv\)\.filter\(Boolean\)\)/);
  assert.match(panel, /const selectedProjectIds = new Set\(targetProjectIds\)/);
  assert.match(panel, /runningTaskIds\.has\(taskId\)[\s\S]*?selectedProjectIds\.has\(task\.orchestration\?\.projectId\)/);
  assert.match(panel, /event\.stage === 'routed'[\s\S]*?selectedProjectIds\.has\(event\.detail\?\.projectId\)/);
  assert.match(panel, /event\.stage === 'worker'[\s\S]*?event\.detail\?\.inner\?\.stage === 'routed'[\s\S]*?selectedProjectIds\.has\(event\.detail\.inner\.detail\?\.projectId\)/);
  assert.doesNotMatch(panel, /disabled=\{[^}]*running[^}]*\}/);
});

test('多仓库需求按仓库展示分支和改动，不再展示根目录非 Git 状态', () => {
  const panel = fs.readFileSync('app/renderer/src/components/WorkspacePanel.jsx', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  assert.match(panel, /function RepositorySection/);
  assert.match(panel, /repositories\.length\} 个仓库/);
  assert.match(panel, /repository\.name/);
  assert.match(panel, /repository\.branch \|\| '\(游离\)'/);
  assert.match(panel, /repositoryChangeCount \? `\$\{repositoryChangeCount\} 个改动`/);
  assert.match(panel, /workspaceFileDiff\(convId, file, oldPath, repositoryCwd\)/);
  assert.match(panel, /function RepositoryGitActions/);
  assert.match(panel, /workspaceGitAction\(convId, action, undefined, repositoryCwd\)/);
  assert.match(panel, /aria-label=\{`抓取\$\{repository\.name\}远端仓库`\}/);
  assert.match(panel, /aria-label=\{`拉取\$\{repository\.name\}仓库`\}/);
  assert.match(panel, /aria-label=\{`推送\$\{repository\.name\}仓库`\}/);
  assert.match(panel, /title=\{`丢弃 \$\{repository\.name\} 当前所有改动？`\}/);
  assert.match(panel, /disabled=\{loading \|\| !!gitActionBusy\}/);
  assert.match(panel, /\{repositories\.length <= 1 \? <>[\s\S]*?aria-label="抓取远端仓库"/);
  assert.match(panel, /runGitAction\(GIT_ACTION\.FETCH, '抓取完成', actionRepository\)/);
  assert.match(panel, /repositories\.length > 1 \? <>[\s\S]*? : \(singleRepository \|\| isRepo\) \?/);
  assert.match(panel, /const singleRepository = repositories\.length === 1 \? repositories\[0\] : null/);
  assert.match(panel, /singleRepository\.files \|\| \[\] : files/);
  assert.match(main, /function resolveConvRepositories[\s\S]*?workspacesOf\(record\)\.map/);
  assert.match(main, /function resolveConvRepositories[\s\S]*?initialProjectIds[\s\S]*?resolveProjectWorkdir\(projectId, workspaceMode\)/);
  assert.match(main, /resolveConvRepositories,/);
});

test('项目级工作区按多选项目返回多个 Git 仓库', async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-project-workspace-'));
  const projectDirectories = {
    'project-a': path.join(directory, 'repo-a'),
    'project-b': path.join(directory, 'repo-b'),
  };
  const projectLabels = {
    'project-a': '项目甲',
    'project-b': '项目乙',
  };
  for (const [projectId, cwd] of Object.entries(projectDirectories)) {
    fs.mkdirSync(cwd);
    execFileSync('git', ['init', '--quiet'], { cwd });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd });
    execFileSync('git', ['checkout', '--quiet', '-b', projectId === 'project-a' ? 'feature/a' : 'feature/b'], { cwd });
    fs.writeFileSync(path.join(cwd, 'index.txt'), `${projectId}\n`);
    execFileSync('git', ['add', 'index.txt'], { cwd });
    execFileSync('git', ['commit', '--quiet', '-m', 'initial'], { cwd });
  }
  fs.writeFileSync(path.join(projectDirectories['project-b'], 'index.txt'), 'changed\n');

  const handlers = new Map();
  const ipcMain = new EventEmitter();
  ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
  const conversationRepositories = [];
  const workspace = registerWorkspaceIpc({
    ipcMain,
    shell: {},
    resolveConvWorkdir: () => ({ cwd: projectDirectories['project-a'], projectId: 'project-a' }),
    resolveConvRepositories: () => conversationRepositories,
    resolveProjectWorkdir: (projectId, workspaceMode) => ({
      cwd: projectDirectories[projectId],
      projectId,
      label: projectLabels[projectId],
      workspaceMode,
    }),
    getScheduler: () => ({ acquire: async () => ({ release() {} }) }),
  });
  context.after(() => {
    workspace.destroy();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const info = await handlers.get('workspace:projectInfo')({}, ['project-a', 'project-b'], 'auto');
  assert.equal(info.cwd, projectDirectories['project-a']);
  assert.equal(info.label, '项目甲、项目乙');
  assert.equal(info.repositories.length, 2);
  assert.deepEqual(info.repositories.map((repository) => repository.projectId), ['project-a', 'project-b']);
  assert.deepEqual(info.repositories.map((repository) => repository.name), ['项目甲', '项目乙']);
  assert.deepEqual(info.repositories.map((repository) => repository.branch), ['feature/a', 'feature/b']);
  assert.deepEqual(info.repositories.map((repository) => repository.files.length), [0, 1]);

  const diff = await handlers.get('workspace:projectFileDiff')({}, 'project-b', 'auto', 'index.txt');
  assert.match(diff, /-project-b/);
  assert.match(diff, /\+changed/);

  const single = await handlers.get('workspace:projectInfo')({}, 'project-a', 'auto');
  assert.equal(single.label, '项目甲');
  assert.equal(single.repositories, undefined);

  conversationRepositories.push(
    { projectId: 'project-a', cwd: projectDirectories['project-a'], name: '项目甲' },
    { projectId: 'project-b', cwd: projectDirectories['project-b'], name: '项目乙' },
  );
  const conversationInfo = await handlers.get('workspace:info')({}, 'conv-a');
  assert.equal(conversationInfo.label, '项目甲、项目乙');
  assert.equal(conversationInfo.repositories.length, 2);
});
