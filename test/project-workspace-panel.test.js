'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('新任务选择项目后显示项目级工作区面板', () => {
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const panel = fs.readFileSync('app/renderer/src/components/WorkspacePanel.jsx', 'utf8');

  assert.match(chat, /selectedProjectId[\s\S]*?<WorkspacePanel[\s\S]*?projectId=\{selectedProjectId\}[\s\S]*?workspaceMode=\{selectedWorkspace\}/);
  assert.match(panel, /projectId[\s\S]*?workspaceMode/);
  assert.match(panel, /projectWorkspaceInfo\(projectId, workspaceMode\)/);
  assert.match(panel, /openProjectWorkspace\(projectId, workspaceMode, openerId\)/);
  assert.match(panel, /switchProjectWorkspaceBranch\(projectId, workspaceMode, branch\)/);
  assert.match(panel, /projectWorkspaceGitAction\(projectId, workspaceMode, action\)/);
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

  assert.match(panel, /const projectMode = !convId && !!projectId/);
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
  assert.match(panel, /runningTaskIds\.has\(taskId\)[\s\S]*?task\.orchestration\?\.projectId === projectId/);
  assert.match(panel, /event\.stage === 'routed'[\s\S]*?event\.detail\?\.projectId === projectId/);
  assert.match(panel, /event\.stage === 'worker'[\s\S]*?event\.detail\?\.inner\?\.stage === 'routed'[\s\S]*?event\.detail\.inner\.detail\?\.projectId === projectId/);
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
  assert.match(main, /resolveConvRepositories,/);
});
