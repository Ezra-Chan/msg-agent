'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { checkedOutBranch, clearWorkspaceRoot, createRequirementStore, verifyWorkspace, TYPE, BRANCH_MODE } = require('../lib/requirement-workspaces');
const { createScheduler } = require('../lib/scheduler');
const { WORKSPACE_MODE } = require('../lib/conversation-project-binding');
const { SETUP_STAGE, SETUP_STATUS } = require('../lib/worktree-setup');
const { shadowBranch } = require('../lib/shadow-branch');

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
}

function repositoryCwd(record) {
  return record.workspaces?.[0]?.cwd || record.cwd;
}

// 后台 git 工具（如 git-ai）可能在清理时仍向 .git 写入：重试后仍失败就放弃，避免清理动作让用例误报
function removeTree(directory) {
  try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  catch (error) { if (error.code !== 'ENOTEMPTY' && error.code !== 'EBUSY') throw error; }
}

function setup(context, storeOptions = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-requirements-')));
  context.after(() => removeTree(root));
  const seed = path.join(root, 'seed');
  const origin = path.join(root, 'origin.git');
  const main = path.join(root, 'main');
  fs.mkdirSync(seed);
  git(seed, 'init', '--initial-branch=master');
  git(seed, 'config', 'user.name', 'Workspace Test');
  git(seed, 'config', 'user.email', 'workspace@example.com');
  fs.writeFileSync(path.join(seed, 'sample.txt'), 'initial\n');
  fs.writeFileSync(path.join(seed, '.gitignore'), '.env\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'initial');
  git(root, 'clone', '--bare', seed, origin);
  git(root, 'clone', origin, main);
  git(main, 'config', 'branch.autoSetupMerge', 'always');
  const storage = path.join(root, 'state');
  const requirements = createRequirementStore(storage, storeOptions);
  const project = { id: 'project-a', path: main };
  const create = (name, type) => requirements.create(project.id, name, type);
  const start = (record, branch = `${record.type}/${record.title}`, mode) => requirements.start(project, record.id, branch, mode);
  return { root, seed, origin, main, storage, requirements, project, create, start };
}

function requirementHandlers(requirements, project, opened = [], conversations = []) {
  const handlers = new Map();
  const source = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8');
  const start = source.indexOf('async function syncRequirementOverview(');
  const end = source.indexOf('// ---- 会话 CRUD', start);
  const activateConversations = source.match(/function activateRequirementConversations[\s\S]*?\n\}/)[0];
  vm.runInNewContext(`${activateConversations}\n${source.slice(start, end)}`, {
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    requirements, verifyWorkspace,
    requirementProject: (id) => { assert.equal(id, project.id); return project; },
    requirementProjectContext: () => ({ ...project, relatedProjects: [project] }),
    requirementUsage: () => ({ inUse: false, conversations }),
    store: {
      listConversations: () => conversations,
      getConversation: (id) => conversations.find(item => item.id === id),
      saveConversation: () => {},
      deleteConversations: (ids) => {
        for (const id of ids) {
          const index = conversations.findIndex((item) => item.id === id);
          if (index >= 0) conversations.splice(index, 1);
        }
      },
    },
    WORKSPACE_MODE,
    getJoyAnywhereBridge: () => ({ endConversation: async () => {} }),
    workspaceIpc: { openVscode: (target) => { opened.push(target); return { ok: true }; }, stopTerminal: () => {} },
  });
  return handlers;
}

test('项目总览使用稳定路径和需求名，仅包含本项目有效的开发目录', async (context) => {
  const { project, requirements, create, start, main } = setup(context);
  assert.equal(requirements.overview(project.id), null);
  const empty = requirements.overview(project.id, true);
  assert.deepEqual(empty.folders, []);
  const first = await start(create('退款导出'));
  const second = await start(create('地址校验', TYPE.FIX));
  create('讨论中');
  const other = requirements.create('project-b', '其他项目');
  await requirements.start({ ...project, id: other.projectId }, other.id, 'feature/other');
  const overview = requirements.overview(project.id, true);
  assert.equal(overview.path, empty.path);
  assert.equal(overview.folders.length, 2);
  assert.deepEqual(new Set(overview.folders.map((folder) => folder.path)), new Set([repositoryCwd(first), repositoryCwd(second)]));
  assert.ok(overview.folders.every((folder) => folder.path !== main && !folder.name.includes(first.id)));
  assert.ok(overview.folders.some((folder) => folder.name === '退款导出 · feature/退款导出'));
  assert.equal(path.relative(main, overview.path).startsWith('..'), true);
  const document = JSON.parse(fs.readFileSync(overview.path, 'utf8'));
  assert.deepEqual(document.folders, overview.folders);
  assert.equal(createRequirementStore(path.dirname(path.dirname(overview.path))).overview(project.id).path, overview.path);
});

test('总览维护保留额外设置且内容不变时不重写，无效文件不会被覆盖', async (context) => {
  const { project, requirements, create, start } = setup(context);
  const first = await start(create('settings'));
  const overview = requirements.overview(project.id, true);
  const settings = { 'editor.fontSize': 16 };
  const tasks = { version: '2.0.0', tasks: [] };
  fs.writeFileSync(overview.path, JSON.stringify({ folders: overview.folders, settings, tasks }));
  fs.utimesSync(overview.path, new Date(1000), new Date(1000));
  requirements.overview(project.id);
  assert.equal(fs.statSync(overview.path).mtimeMs, 1000);
  await requirements.archive(project.id, first.id, true);
  requirements.overview(project.id);
  assert.deepEqual(JSON.parse(fs.readFileSync(overview.path, 'utf8')), { folders: [], settings, tasks });
  const invalid = '{"folders":[], "settings":';
  fs.writeFileSync(overview.path, invalid);
  assert.throws(() => requirements.overview(project.id), /已保留原文件/);
  assert.equal(fs.readFileSync(overview.path, 'utf8'), invalid);
});

test('产品开工、归档、恢复、释放时自动同步总览，不启动外部编辑器', async (context) => {
  const { project, requirements, create } = setup(context);
  const opened = [];
  const conversations = [];
  const handlers = requirementHandlers(requirements, project, opened, conversations);
  const record = create('lifecycle');
  conversations.push({ id: 'conv-lifecycle', requirementId: record.id, discussionOnly: true, initialWorkdir: project.path, projectSessions: { [project.id]: { sessionId: 'old' } } });
  const overview = requirements.overview(project.id, true);
  const folders = () => JSON.parse(fs.readFileSync(overview.path, 'utf8')).folders;
  const started = await handlers.get('requirements:start')(null, project.id, record.id, 'feature/lifecycle');
  assert.deepEqual(Array.from(started.activatedConversationIds), ['conv-lifecycle']);
  assert.equal(conversations[0].discussionOnly, false);
  assert.equal(conversations[0].initialWorkdir, started.cwd);
  assert.equal(conversations[0].projectSessions[project.id], undefined);
  assert.equal(folders().length, 1);
  await handlers.get('requirements:archive')(null, project.id, record.id, true);
  assert.equal(folders().length, 0);
  assert.equal(fs.existsSync(started.cwd), false);
  await handlers.get('requirements:archive')(null, project.id, record.id, false);
  assert.equal(folders().length, 0);
  await handlers.get('requirements:start')(null, project.id, record.id, 'feature/lifecycle');
  assert.equal(folders().length, 1);
  await handlers.get('requirements:archive')(null, project.id, record.id, true);
  assert.equal(folders().length, 0);
  await handlers.get('requirements:release')(null, project.id, record.id);
  await handlers.get('requirements:archive')(null, project.id, record.id, false);
  assert.equal(folders().length, 0);
  await handlers.get('requirements:start')(null, project.id, record.id, 'feature/lifecycle');
  assert.equal(folders().length, 1);
  assert.equal(opened.length, 0);
});

test('worktree 初始化失败保留现场，重试成功后不重复执行，释放重建会重新初始化', async (context) => {
  let attempts = 0;
  const events = [];
  const fixture = setup(context, { setupWorktree: async (cwd, { onProgress }) => {
    attempts += 1;
    onProgress({ stage: SETUP_STAGE.INSTALL, status: SETUP_STATUS.RUNNING, progress: 15, message: '安装依赖（npm）', detail: 'npm ci' });
    if (attempts === 1) throw new Error('npm ci 执行失败：依赖下载失败');
    onProgress({ stage: SETUP_STAGE.COMPLETE, status: SETUP_STATUS.SUCCESS, progress: 100, message: '工作区初始化完成' });
  } });
  const record = fixture.create('setup-retry');
  const start = () => fixture.requirements.start(fixture.project, record.id, 'feature/setup-retry', undefined, undefined, {
    onProgress: (event) => events.push(event),
  });
  await assert.rejects(start(), /npm ci 执行失败：依赖下载失败/);
  const failed = fixture.requirements.get(fixture.project.id, record.id);
  assert.equal(failed.ready, false);
  assert.equal(failed.workspaces[0].setupComplete, false);
  assert.equal(fs.existsSync(failed.workspaces[0].cwd), true);
  const started = await start();
  assert.equal(started.ready, true);
  assert.equal(started.workspaces[0].setupComplete, true);
  assert.equal(attempts, 2);
  assert.equal(events.at(-1).progress, 100);
  assert.equal(events.at(-1).requirementId, record.id);
  await fixture.requirements.start(fixture.project, record.id, 'feature/setup-retry');
  assert.equal(attempts, 2);
  await fixture.requirements.archive(fixture.project.id, record.id, true);
  await fixture.requirements.release(fixture.project.id, record.id);
  await fixture.requirements.archive(fixture.project.id, record.id, false);
  await start();
  assert.equal(attempts, 3);
});

test('多仓库初始化聚合并发进度，已完成仓库也会上报完成状态', async (context) => {
  const events = [];
  const fixture = setup(context, { setupWorktree: async (cwd, { onProgress }) => {
    onProgress({ stage: SETUP_STAGE.COMPLETE, status: SETUP_STATUS.SUCCESS, progress: 100, message: '工作区初始化完成' });
  } });
  const second = path.join(fixture.root, 'second');
  git(fixture.root, 'clone', fixture.origin, second);
  const project = { ...fixture.project, relatedProjects: [fixture.project, { id: 'project-b', path: second }] };
  const record = fixture.create('setup-progress');
  const options = { onProgress: (event) => events.push(event) };
  const started = await fixture.requirements.start(project, record.id, '', BRANCH_MODE.NEW, [
    { repoPath: fixture.main, branch: 'feature/setup-web', mode: BRANCH_MODE.NEW },
    { repoPath: second, branch: 'feature/setup-service', mode: BRANCH_MODE.NEW },
  ], options);
  assert.ok(started.workspaces.every((item) => item.setupComplete));
  assert.deepEqual(events.filter((event) => event.stage === SETUP_STAGE.COMPLETE).map((event) => event.progress), [50, 100]);
  await fixture.requirements.start(project, record.id, '', BRANCH_MODE.NEW, [
    { repoPath: second, branch: 'feature/setup-service-2', mode: BRANCH_MODE.NEW },
  ], options);
  const completed = events.filter((event) => event.stage === SETUP_STAGE.COMPLETE);
  assert.equal(completed.at(-2).progress, 50);
  assert.equal(completed.at(-1).progress, 100);
});

test('中断后只保留部分仓库时，再次开工可补齐其余关联仓库', async (context) => {
  const fixture = setup(context, { setupWorktree: async (cwd, { onProgress }) => {
    onProgress({ stage: SETUP_STAGE.COMPLETE, status: SETUP_STATUS.SUCCESS, progress: 100, message: '工作区初始化完成' });
  } });
  const second = path.join(fixture.root, 'second');
  git(fixture.root, 'clone', fixture.origin, second);
  const project = { ...fixture.project, relatedProjects: [fixture.project, { id: 'project-b', path: second }] };
  const record = fixture.create('partial');
  const first = await fixture.requirements.start(project, record.id, '', BRANCH_MODE.NEW, [
    { repoPath: fixture.main, branch: 'feature/partial', mode: BRANCH_MODE.NEW },
  ]);
  const file = path.join(fixture.storage, 'requirements.json');
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  stored[0].ready = false;
  stored[0].workspaces[0].setupComplete = false;
  fs.writeFileSync(file, JSON.stringify(stored, null, 2));
  const completed = await fixture.requirements.start(project, record.id, '', BRANCH_MODE.NEW, [
    { repoPath: fixture.main, branch: 'feature/partial', mode: BRANCH_MODE.NEW },
    { repoPath: second, branch: 'feature/partial-service', mode: BRANCH_MODE.NEW },
  ]);
  assert.equal(completed.ready, true);
  assert.equal(completed.workspaces.length, 2);
  assert.equal(completed.workspaces[0].branch, first.workspaces[0].branch);
  assert.equal(completed.workspaces[1].branch, 'feature/partial-service');
  assert.ok(completed.workspaces.every((item) => fs.existsSync(item.cwd)));
});

test('后台安装依赖不阻塞开工，即使安装失败也能继续开发', async (context) => {
  let finishInstall;
  const events = [];
  const fixture = setup(context, {
    backgroundSetup: true,
    setupWorktree: async (cwd, { onProgress }) => {
      onProgress({ stage: SETUP_STAGE.INSTALL, status: SETUP_STATUS.RUNNING, progress: 15, message: '安装依赖' });
      await new Promise((resolve) => { finishInstall = resolve; });
      throw new Error('模拟安装失败');
    },
  });
  const record = fixture.create('background');
  const started = await fixture.requirements.start(fixture.project, record.id, 'feature/background', undefined, undefined, {
    onProgress: (event) => events.push(event),
  });
  assert.equal(started.ready, true);
  assert.equal(started.workspaces[0].setupComplete, false);
  assert.equal(fs.existsSync(started.workspaces[0].cwd), true);
  finishInstall();
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (fixture.requirements.get(fixture.project.id, record.id).workspaces[0].setupError) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const updated = fixture.requirements.get(fixture.project.id, record.id);
  assert.equal(updated.ready, true);
  assert.equal(updated.workspaces[0].setupComplete, true);
  assert.match(updated.workspaces[0].setupError, /模拟安装失败/);
  assert.ok(events.some((event) => /不影响开发/.test(event.message)));
  assert.equal((await fixture.requirements.start(fixture.project, record.id)).ready, true);
});

test('无会话也可打开指定需求，总览排除异常目录且空总览不打开主目录', async (context) => {
  const { project, requirements, create, start } = setup(context);
  const opened = [];
  const handlers = requirementHandlers(requirements, project, opened);
  assert.equal((await handlers.get('requirements:openOverview')(null, project.id)).ok, false);
  assert.equal(opened.length, 0);
  const first = await start(create('open'));
  const second = await start(create('invalid'));
  await handlers.get('requirements:open')(null, project.id, first.id);
  assert.equal(opened[0], repositoryCwd(first));
  git(repositoryCwd(second), 'checkout', '--detach');
  assert.throws(() => handlers.get('requirements:open')(null, project.id, second.id), /目录或分支已变化/);
  const result = await handlers.get('requirements:openOverview')(null, project.id);
  assert.equal(result.ok, true);
  assert.equal(result.unavailable[0].id, second.id);
  const document = JSON.parse(fs.readFileSync(opened[1], 'utf8'));
  assert.deepEqual(document.folders.map((folder) => folder.path), [repositoryCwd(first)]);
  await requirements.archive(project.id, first.id, true);
  assert.throws(() => handlers.get('requirements:open')(null, project.id, first.id), /已归档/);
  assert.equal((await handlers.get('requirements:openOverview')(null, project.id)).ok, false);
  assert.equal(opened.length, 2);
});

test('总览写入异常不误报需求开工失败，保留文件并返回同步提示', async (context) => {
  const { project, requirements, create } = setup(context);
  const overview = requirements.overview(project.id, true);
  fs.writeFileSync(overview.path, 'broken');
  const handlers = requirementHandlers(requirements, project);
  const record = create('warning');
  const result = await handlers.get('requirements:start')(null, project.id, record.id, 'feature/warning');
  assert.equal(result.ready, true);
  assert.match(result.overviewWarning, /需求状态已保存.*项目总览未同步/);
  assert.equal(requirements.get(project.id, record.id).ready, true);
  assert.equal(fs.readFileSync(overview.path, 'utf8'), 'broken');
});

test('两个需求使用最新远端基线、独立分支和暂存区，主目录改动不受影响', async (context) => {
  const { seed, origin, main, requirements, project, create, start } = setup(context);
  fs.writeFileSync(path.join(seed, 'latest.txt'), 'remote update\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'latest');
  git(seed, 'push', origin, 'master');
  fs.writeFileSync(path.join(main, 'sample.txt'), 'main staged\n');
  git(main, 'add', 'sample.txt');
  fs.appendFileSync(path.join(main, 'sample.txt'), 'main unstaged\n');
  const before = git(main, 'diff', 'HEAD');
  const first = await start(create('export'));
  const second = await start(create('validation', TYPE.FIX));
  assert.notEqual(first.cwd, second.cwd);
  assert.equal(first.baseCommit, git(seed, 'rev-parse', 'HEAD'));
  assert.equal(git(repositoryCwd(first), 'for-each-ref', '--format=%(upstream)', `refs/heads/${first.branch}`), '');
  assert.equal(git(repositoryCwd(second), 'for-each-ref', '--format=%(upstream)', `refs/heads/${second.branch}`), '');
  fs.writeFileSync(path.join(repositoryCwd(first), 'sample.txt'), 'export\n');
  git(repositoryCwd(first), 'add', 'sample.txt');
  fs.writeFileSync(path.join(repositoryCwd(second), 'sample.txt'), 'validation\n');
  assert.match(git(repositoryCwd(first), 'diff', '--cached'), /export/);
  assert.equal(git(repositoryCwd(second), 'diff', '--cached'), '');
  assert.match(git(repositoryCwd(second), 'diff'), /validation/);
  assert.equal(git(main, 'diff', 'HEAD'), before);
  assert.equal(git(main, 'branch', '--show-current'), 'master');
  const restored = createRequirementStore(path.dirname(path.dirname(first.cwd)));
  assert.equal(verifyWorkspace(restored.get(project.id, first.id), first.cwd).id, first.id);
  assert.equal(requirements.list(project.id).length, 2);
});

test('重复开工幂等，同一仓库的需求不能重复占用分支', async (context) => {
  const { create, start } = setup(context);
  const record = create('idempotent');
  const [first, repeated] = await Promise.all([start(record), start(record)]);
  assert.equal(first.cwd, repeated.cwd);
  assert.equal((await start(record)).cwd, first.cwd);
  await assert.rejects(start(create('duplicate'), first.branch), /已绑定其他需求/);
});

test('旧版单仓库需求无需重建即可继续、归档和释放', async (context) => {
  const { storage, requirements, project, create, start } = setup(context);
  const started = await start(create('legacy'));
  const file = path.join(storage, 'requirements.json');
  const legacy = { ...started, cwd: repositoryCwd(started) };
  delete legacy.workspaces;
  fs.writeFileSync(file, JSON.stringify([legacy]));
  const restored = createRequirementStore(storage);
  const migrated = restored.get(project.id, started.id);
  assert.equal(migrated.workspaces.length, 1);
  assert.equal(verifyWorkspace(migrated, migrated.cwd).id, started.id);
  assert.equal((await restored.start(project, started.id)).cwd, migrated.cwd);
  await restored.archive(project.id, started.id, true);
  await restored.release(project.id, started.id);
  assert.equal(fs.existsSync(migrated.cwd), false);
});

test('需求会话创建入口使用需求名称作为默认别名', () => {
  const source = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8');
  const handler = source.match(/ipcMain\.handle\('conv:create'[\s\S]*?\n\}\);/)?.[0] || '';
  assert.match(handler, /if \(requirementId\)[\s\S]*?alias: record\.title/);
});

test('看板需求按来源复用记录并更新资料，创建会话时恢复归档需求', async (context) => {
  const { requirements, project } = setup(context);
  const boardTask = { key: 'platform:requirement-1', requirementName: '看板需求', context: '【个人任务看板需求资料】\n需求名称：看板需求' };
  const created = requirements.upsertFromBoard(project.id, boardTask, '编辑后的需求名称');
  assert.equal(created.title, '编辑后的需求名称');
  await requirements.archive(project.id, created.id, true);
  const updated = requirements.upsertFromBoard(project.id, { ...boardTask, remark: '补充备注' });
  assert.equal(updated.id, created.id);
  assert.equal(updated.title, '编辑后的需求名称');
  assert.equal(updated.archived, false);
  assert.equal(updated.boardTask.remark, '补充备注');
  assert.deepEqual(requirements.list(project.id).map((item) => item.id), [created.id]);
});

test('需求列表支持跨项目统一查询，同时保留按关联项目查询', (context) => {
  const { requirements, project } = setup(context);
  const first = requirements.create(project.id, '第一个需求');
  const second = requirements.create('project-b', '第二个需求');
  assert.deepEqual(requirements.list().map((item) => item.id), [first.id, second.id]);
  assert.deepEqual(requirements.list(project.id).map((item) => item.id), [first.id]);
});

test('需求在会话侧栏独立入口管理，会话内不重复展示项目需求', () => {
  const settings = fs.readFileSync(path.join(__dirname, '../app/renderer/src/components/Settings.jsx'), 'utf8');
  const projects = fs.readFileSync(path.join(__dirname, '../app/renderer/src/components/ProjectSettings.jsx'), 'utf8');
  const detail = fs.readFileSync(path.join(__dirname, '../app/renderer/src/components/RequirementDetail.jsx'), 'utf8');
  const create = fs.readFileSync(path.join(__dirname, '../app/renderer/src/components/RequirementCreateModal.jsx'), 'utf8');
  const sidebar = fs.readFileSync(path.join(__dirname, '../app/renderer/src/components/Sidebar.jsx'), 'utf8');
  const listState = fs.readFileSync(path.join(__dirname, '../app/renderer/src/utils/conversationListState.mjs'), 'utf8');
  const chat = fs.readFileSync(path.join(__dirname, '../app/renderer/src/components/Chat.jsx'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '../app/preload.js'), 'utf8');
  const styles = fs.readFileSync(path.join(__dirname, '../app/renderer/src/styles.css'), 'utf8');
  assert.doesNotMatch(settings, /key: 'requirements'|RequirementSettings/);
  assert.match(styles, /\.settings-primary-nav \{[\s\S]*?grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
  assert.doesNotMatch(projects, /onManageRequirements/);
  assert.match(create, /window\.agent\.listProjects\(\)/);
  assert.doesNotMatch(create, /需求所属项目|所属项目/);
  assert.match(sidebar, /<RequirementTree \/>[\s\S]*?<RequirementCreateModal/);
  assert.match(listState, /export function isInboxConversation\(conversation\) \{[\s\S]*?return isListedConversation\(conversation\);/);
  assert.doesNotMatch(listState, /!conversation\.requirementId/);
  assert.match(detail, /window\.agent\.deleteRequirement\(record\.projectId, record\.id\)/);
  assert.match(detail, /会话 <Typography\.Text type="secondary">\{conversations\.length\}[\s\S]*?newDevConversation[\s\S]*?新建开发会话/);
  assert.match(detail, /if \(ready\) return run\(newConversation\)[\s\S]*?startConfiguring\(\)[\s\S]*?run\(start\)/);
  assert.match(detail, /个关联仓库未加入/);
  assert.match(detail, /补全仓库/);
  assert.match(detail, /关联会话将一并删除；干净的工作目录会释放，本地分支和提交保留/);
  assert.match(detail, /result\.deletedConversationIds\?\.includes[\s\S]*?backToInbox\(\)[\s\S]*?refreshConvs\(\)/);
  assert.match(detail, /onDeleted\?\.\(\)/);
  assert.doesNotMatch(chat, /RequirementManager|requirementsProjectId|>项目需求/);
  assert.match(preload, /deleteRequirement: \(\.\.\.args\) => ipcRenderer\.invoke\('requirements:delete', \.\.\.args\)/);
});

test('删除需求阻止使用中和脏目录，干净删除保留本地分支与提交', async (context) => {
  const { main, requirements, project, create, start } = setup(context);
  const record = await start(create('delete-safe'));
  const cwd = repositoryCwd(record);
  await assert.rejects(requirements.deleteRecord(project.id, record.id, () => true), /仍在使用/);
  fs.writeFileSync(path.join(cwd, 'untracked.txt'), 'keep\n');
  await assert.rejects(requirements.deleteRecord(project.id, record.id), /未提交或未跟踪/);
  assert.equal(requirements.get(project.id, record.id).id, record.id);
  assert.equal(fs.existsSync(cwd), true);
  fs.unlinkSync(path.join(cwd, 'untracked.txt'));
  fs.writeFileSync(path.join(cwd, 'sample.txt'), 'committed\n');
  git(cwd, 'add', 'sample.txt');
  git(cwd, 'commit', '-m', 'requirement work');
  const commit = git(cwd, 'rev-parse', 'HEAD');
  await requirements.deleteRecord(project.id, record.id);
  assert.equal(fs.existsSync(record.cwd), false);
  assert.equal(git(main, 'rev-parse', `refs/heads/${shadowBranch(record.branch)}`), commit);
  assert.throws(() => requirements.get(project.id, record.id), /找不到该需求/);
});

test('删除需求允许目录已手动移除并清理失效 worktree 元数据', async (context) => {
  const { main, requirements, project, create, start } = setup(context);
  const record = await start(create('delete-missing'));
  const cwd = repositoryCwd(record);
  fs.rmSync(cwd, { recursive: true, force: true });
  await requirements.deleteRecord(project.id, record.id);
  assert.doesNotMatch(git(main, 'worktree', 'list', '--porcelain'), new RegExp(cwd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.deepEqual(requirements.list(project.id), []);
});

test('删除需求不会因 node_modules 等忽略目录阻塞', async (context) => {
  const { main, requirements, project, create, start } = setup(context);
  fs.appendFileSync(path.join(main, '.gitignore'), 'node_modules\n');
  git(main, 'add', '.gitignore');
  git(main, 'commit', '-m', 'ignore node_modules');
  git(main, 'push', 'origin', 'master');
  const record = await start(create('delete-ignored'));
  const cwd = repositoryCwd(record);
  fs.mkdirSync(path.join(cwd, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
  await requirements.deleteRecord(project.id, record.id);
  assert.equal(fs.existsSync(cwd), false);
  assert.doesNotMatch(git(main, 'worktree', 'list', '--porcelain'), new RegExp(cwd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.deepEqual(requirements.list(project.id), []);
});

test('远端分支重命名造成远程跟踪引用冲突时，开工拉取会先清理', async (context) => {
  const { seed, origin, main, requirements, project, create, start } = setup(context);
  git(seed, 'push', origin, 'master:release');
  git(main, 'fetch', 'origin');
  assert.equal(git(main, 'rev-parse', '--verify', 'refs/remotes/origin/release'), git(seed, 'rev-parse', 'HEAD'));
  git(seed, 'push', origin, ':release');
  git(seed, 'push', origin, 'master:release/261208/main');
  assert.throws(() => git(main, 'fetch', 'origin'));
  const record = await start(create('fetch-conflict'));
  assert.equal(record.ready, true);
  assert.equal(git(main, 'rev-parse', '--verify', 'refs/remotes/origin/release/261208/main'), git(seed, 'rev-parse', 'HEAD'));
  assert.throws(() => git(main, 'rev-parse', '--verify', 'refs/remotes/origin/release'));
});

test('删除需求 IPC 同步关联会话和项目总览', async (context) => {
  const { requirements, project, create } = setup(context);
  const handlers = requirementHandlers(requirements, project);
  const record = await handlers.get('requirements:start')(null, project.id, create('delete-ipc').id, 'feature/delete-ipc');
  const overview = requirements.overview(project.id, true);
  assert.equal(JSON.parse(fs.readFileSync(overview.path, 'utf8')).folders.length, 1);
  const conversations = [{ id: 'conv-delete', requirementId: record.id }];
  const deleteHandlers = requirementHandlers(requirements, project, [], conversations);
  const result = await deleteHandlers.get('requirements:delete')({ sender: {} }, project.id, record.id);
  assert.deepEqual(result.deletedConversationIds, ['conv-delete']);
  assert.deepEqual(conversations, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(overview.path, 'utf8')).folders, []);
  assert.deepEqual(requirements.list(project.id), []);
});

test('讨论需求不创建分支，错误类型、分支名和缺失基线不会回退主目录', async (context) => {
  const { main, origin, requirements, project, create, start } = setup(context);
  const record = create('draft');
  assert.equal(record.ready, false);
  assert.equal(record.cwd, undefined);
  assert.throws(() => requirements.create(project.id, ' ', TYPE.FEATURE), /有效/);
  await assert.rejects(start(record, 'fix/wrong-type'), /feature\//);
  await assert.rejects(start(record, '--bad'), /分支名无效/);
  git(main, 'remote', 'set-url', 'origin', `${origin}-missing`);
  await assert.rejects(start(record));
  assert.equal(requirements.get(project.id, record.id).cwd, undefined);
  assert.equal(git(main, 'branch', '--show-current'), 'master');
});

test('已有分支即使被主仓库检出也能开工，真实分支不被工作树占用', async (context) => {
  const { main, create, start } = setup(context);
  const occupied = await start(create('occupied'), 'master', BRANCH_MODE.EXISTING);
  assert.equal(git(main, 'branch', '--show-current'), 'master');
  assert.equal(git(repositoryCwd(occupied), 'rev-parse', '--abbrev-ref', 'HEAD'), 'msg-agent/master');
  git(main, 'fetch', 'origin');
  git(main, 'checkout', '--no-track', '-b', 'feature/existing', 'origin/master');
  git(main, 'branch', '--set-upstream-to=origin/master');
  git(main, 'checkout', 'master');
  const record = await start(create('existing'), 'feature/existing', BRANCH_MODE.EXISTING);
  assert.equal(git(repositoryCwd(record), 'rev-parse', '--abbrev-ref', 'HEAD'), 'msg-agent/feature/existing');
  assert.equal(git(main, 'rev-parse', '--abbrev-ref', 'feature/existing@{upstream}'), 'origin/master');
});

test('新建需求工作树检出影子分支，真实分支可同时被主仓库检出，恢复后保持不变', async (context) => {
  const { main, project, requirements, create, start } = setup(context);
  const record = await start(create('影子分支'));
  const [item] = record.workspaces;
  const shadow = shadowBranch(record.branch);
  assert.equal(git(item.cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), shadow);
  assert.equal(checkedOutBranch(item), record.branch);
  const branches = await requirements.listBranches(project.id, record.id, item.cwd);
  assert.equal(branches.current, record.branch);
  assert.equal(branches.branches.includes(shadow), false);
  assert.equal(branches.remoteBranches.some((name) => name.endsWith(`/${shadow}`)), false);

  git(main, 'branch', record.branch, item.baseCommit);
  git(main, 'switch', record.branch);
  assert.equal(git(main, 'branch', '--show-current'), record.branch);
  git(main, 'switch', 'master');

  await requirements.archive(project.id, record.id, true);
  await requirements.archive(project.id, record.id, false);
  const restored = await start(record);
  assert.equal(git(repositoryCwd(restored), 'rev-parse', '--abbrev-ref', 'HEAD'), shadow);
  assert.equal(checkedOutBranch(restored.workspaces[0]), record.branch);
});

test('切换到已有分支后工作树检出影子分支，主仓库可同时检出真实分支', async (context) => {
  const { main, project, requirements, create, start } = setup(context);
  const record = await start(create('切换影子'));
  const [item] = record.workspaces;
  git(main, 'checkout', '--no-track', '-b', 'feature/target', 'origin/master');
  git(main, 'checkout', 'master');
  const switched = await requirements.switchBranch(project.id, record.id, item.cwd, 'feature/target');
  assert.equal(switched.branch, 'feature/target');
  assert.equal(git(item.cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), shadowBranch('feature/target'));
  assert.equal(checkedOutBranch(switched.workspaces[0]), 'feature/target');
  git(main, 'switch', 'feature/target');
  assert.equal(git(main, 'branch', '--show-current'), 'feature/target');
  assert.equal(git(main, 'rev-parse', 'HEAD'), git(item.cwd, 'rev-parse', 'HEAD'));
});

test('目录异常或外部切换 HEAD 后校验拒绝继续，不占用主目录', async (context) => {
  const { main, create, start } = setup(context);
  const record = await start(create('verify'));
  assert.throws(() => verifyWorkspace(record, main), /目录或分支已变化/);
  git(repositoryCwd(record), 'checkout', '--detach');
  assert.throws(() => verifyWorkspace(record, record.cwd), /目录或分支已变化/);
  await assert.rejects(start(record), /目录或分支已变化/);
  assert.equal(git(main, 'branch', '--show-current'), 'master');
});

test('主动确认外部切换的本地分支后原需求与会话可继续，暂存与未跟踪文件保持不变', async (context) => {
  const { project, requirements, create, start, main } = setup(context);
  const record = await start(create('绑定'));
  const [item] = record.workspaces;
  const branch = 'feature/revised';
  git(item.cwd, 'switch', '-c', branch);
  fs.writeFileSync(path.join(item.cwd, 'sample.txt'), 'keep staged');
  git(item.cwd, 'add', 'sample.txt');
  fs.writeFileSync(path.join(item.cwd, 'draft.txt'), 'keep untracked');
  const status = git(item.cwd, 'status', '--porcelain');
  assert.throws(() => verifyWorkspace(record, record.cwd), /绑定当前分支/);
  assert.equal(checkedOutBranch(item), branch);
  const conversations = [record.id, 'other'].map(id => ({ id, requirementId: id, messages: ['原消息'], projectSessions: { [project.id]: { sessionId: 'old' } } }));
  const handlers = requirementHandlers(requirements, project, [], conversations);
  const adopt = (cwd, confirmed) => handlers.get('requirements:bindCurrentBranch')(null, project.id, record.id, cwd, confirmed);
  await assert.rejects(adopt(main, branch), /不属于此需求/);
  await assert.rejects(adopt(item.cwd, record.branch), /当前分支已变化/);
  await assert.rejects(requirements.bindCurrentBranch(project.id, record.id, item.cwd, branch, () => true), /工作区仍在使用/);
  assert.equal(requirements.get(project.id, record.id).branch, record.branch);
  const updated = await adopt(item.cwd, branch);
  assert.equal(verifyWorkspace(requirements.get(project.id, record.id), record.cwd).branch, branch);
  assert.equal(updated.branchMode, BRANCH_MODE.EXISTING);
  assert.equal(git(item.cwd, 'status', '--porcelain'), status);
  assert.deepEqual(conversations[0].messages, ['原消息']);
  assert.deepEqual(conversations[0].projectSessions, {});
  assert.equal(conversations[1].projectSessions[project.id].sessionId, 'old');
  assert.equal(git(main, 'branch', '--show-current'), 'master');
});

test('拒绝绑定其他需求保留的分支、游离 HEAD 或身份不匹配的工作目录', async (context) => {
  const { project, requirements, create, start } = setup(context);
  const reserved = await start(create('预留'));
  await requirements.archive(project.id, reserved.id, true);
  await requirements.release(project.id, reserved.id);
  const record = await start(create('进行中'));
  const [item] = record.workspaces;
  const adopt = branch => requirements.bindCurrentBranch(project.id, record.id, item.cwd, branch);
  git(item.cwd, 'switch', shadowBranch(reserved.branch));
  await assert.rejects(adopt(reserved.branch), /已绑定其他需求/);
  git(item.cwd, 'checkout', '--detach');
  assert.equal(checkedOutBranch(item), null);
  await assert.rejects(adopt(record.branch), /实际检出的本地分支/);
  git(item.cwd, 'switch', shadowBranch(record.branch));
  const pointer = path.join(item.cwd, '.git');
  fs.renameSync(pointer, `${pointer}.bak`);
  assert.equal(checkedOutBranch(item), null);
  await assert.rejects(adopt(record.branch), /工作目录或当前分支已变化/);
  assert.equal(requirements.get(project.id, record.id).branch, record.branch);
});

test('需求迭代可直接切换并绑定分支，脏工作区或他需求分支拒绝', async (context) => {
  const { main, requirements, project, create, start } = setup(context);
  const record = await start(create('迭代'));
  const [item] = record.workspaces;
  git(main, 'checkout', '--no-track', '-b', 'feature/iteration', 'origin/master');
  git(main, 'push', 'origin', 'feature/iteration');
  git(main, 'checkout', 'master');
  git(main, 'branch', '-D', 'feature/iteration');

  const branches = await requirements.listBranches(project.id, record.id, item.cwd);
  assert.equal(branches.current, record.branch);
  assert.equal(branches.clean, true);
  assert.ok(branches.remoteBranches.includes('origin/feature/iteration'));

  const switched = await requirements.switchBranch(project.id, record.id, item.cwd, 'origin/feature/iteration');
  assert.equal(switched.branch, 'feature/iteration');
  assert.equal(switched.branchMode, BRANCH_MODE.EXISTING);
  assert.equal(checkedOutBranch(switched.workspaces[0]), 'feature/iteration');
  assert.equal(verifyWorkspace(switched, switched.cwd).branch, 'feature/iteration');

  git(main, 'checkout', '--no-track', '-b', 'feature/local-iteration', 'origin/master');
  git(main, 'checkout', 'master');
  const local = await requirements.switchBranch(project.id, record.id, item.cwd, 'feature/local-iteration');
  assert.equal(local.branch, 'feature/local-iteration');

  fs.writeFileSync(path.join(item.cwd, 'dirty.txt'), 'dirty');
  assert.equal((await requirements.listBranches(project.id, record.id, item.cwd)).clean, false);
  await assert.rejects(requirements.switchBranch(project.id, record.id, item.cwd, 'master'), /未提交/);
  assert.equal(requirements.get(project.id, record.id).branch, 'feature/local-iteration');
  fs.unlinkSync(path.join(item.cwd, 'dirty.txt'));

  const other = await start(create('其他'));
  await assert.rejects(requirements.switchBranch(project.id, record.id, item.cwd, other.branch), /已绑定其他需求/);
  assert.equal(requirements.get(project.id, record.id).branch, 'feature/local-iteration');
});

test('手动删除 worktree 目录后，切换分支前会清理失效元数据', async (context) => {
  const { root, main, requirements, project, create, start } = setup(context);
  const record = await start(create('stale-prune'));
  const stale = path.join(root, 'stale-worktree');
  git(main, 'branch', 'feature/stale');
  git(main, 'worktree', 'add', stale, 'feature/stale');
  fs.rmSync(stale, { recursive: true, force: true });
  assert.throws(() => git(main, 'switch', 'feature/stale'), /already (checked out|used by worktree)/);
  const switched = await requirements.switchBranch(project.id, record.id, record.workspaces[0].cwd, 'feature/stale');
  assert.equal(switched.branch, 'feature/stale');
  assert.equal(checkedOutBranch(switched.workspaces[0]), 'feature/stale');
});

test('归档自动释放干净工作区并保留分支，脏目录拒绝归档', async (context) => {
  const { project, requirements, create, start } = setup(context);
  const record = await start(create('archive'));
  assert.throws(() => requirements.archive(project.id, record.id, true, () => true), /正在使用/);
  fs.writeFileSync(path.join(repositoryCwd(record), '.env'), 'local settings');
  fs.writeFileSync(path.join(repositoryCwd(record), 'dirty.txt'), 'dirty');
  await assert.rejects(requirements.archive(project.id, record.id, true), /未提交或未跟踪/);
  assert.equal(requirements.get(project.id, record.id).archived, false);
  fs.unlinkSync(path.join(repositoryCwd(record), 'dirty.txt'));
  const archived = await requirements.archive(project.id, record.id, true);
  assert.equal(archived.archived, true);
  assert.equal(archived.ready, false);
  assert.equal(fs.existsSync(record.cwd), false);
  assert.throws(() => verifyWorkspace(requirements.get(project.id, record.id), record.cwd), /已归档/);
  await requirements.release(project.id, record.id);
  await requirements.archive(project.id, record.id, false);
  const restored = await start(record);
  assert.equal(restored.cwd, record.cwd);
  assert.equal(restored.branch, record.branch);
});

test('归档连同需求根目录一起删除，根目录是 Git 仓库时保留', async (context) => {
  const { project, requirements, create, start } = setup(context);
  const cleaned = await start(create('residue-clean'));
  const document = path.join(cleaned.cwd, '.joycode', 'requirements');
  fs.mkdirSync(document, { recursive: true });
  fs.writeFileSync(path.join(document, 'note.md'), 'drop me');
  fs.writeFileSync(path.join(cleaned.cwd, '.DS_Store'), 'finder');
  const archived = await requirements.archive(project.id, cleaned.id, true);
  assert.equal(archived.archived, true);
  assert.equal(archived.keptWorkspaceDir, undefined);
  assert.equal(fs.existsSync(cleaned.cwd), false);

  const repository = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-root-')));
  context.after(() => removeTree(repository));
  fs.mkdirSync(path.join(repository, '.git'));
  fs.writeFileSync(path.join(repository, 'note.md'), 'keep me');
  assert.equal(clearWorkspaceRoot(repository), repository);
  assert.equal(fs.readFileSync(path.join(repository, 'note.md'), 'utf8'), 'keep me');
});

test('中断的 detached 工作区只在干净且身份匹配时恢复', async (context) => {
  const { storage, main, requirements, project, create, start } = setup(context);
  const record = create('interrupted');
  const cwd = path.join(storage, 'worktrees', record.id);
  fs.mkdirSync(path.dirname(cwd), { recursive: true });
  git(main, 'fetch', 'origin');
  const baseCommit = git(main, 'rev-parse', 'origin/master');
  git(main, 'worktree', 'add', '--detach', cwd, 'origin/master');
  const pending = { ...record, cwd, branch: 'feature/interrupted', baseCommit, repository: fs.realpathSync(path.join(main, '.git')) };
  fs.writeFileSync(path.join(storage, 'requirements.json'), JSON.stringify([pending]));
  fs.writeFileSync(path.join(cwd, 'local.txt'), 'keep me');
  await assert.rejects(start(record), /未能安全恢复/);
  assert.equal(fs.readFileSync(path.join(cwd, 'local.txt'), 'utf8'), 'keep me');
  fs.unlinkSync(path.join(cwd, 'local.txt'));
  assert.equal((await start(record)).ready, true);
  assert.equal(requirements.get(project.id, record.id).branch, pending.branch);
});

test('手动删除旧 worktree 后重新使用其分支会先清理失效元数据', async (context) => {
  const { root, main, create, start } = setup(context);
  const stale = path.join(root, 'manually-deleted-worktree');
  git(main, 'checkout', '--no-track', '-b', 'feature/recreated', 'origin/master');
  git(main, 'checkout', 'master');
  git(main, 'worktree', 'add', stale, 'feature/recreated');
  fs.rmSync(stale, { recursive: true, force: true });
  const record = await start(create('recreated'), 'feature/recreated', BRANCH_MODE.EXISTING);
  assert.equal(git(record.workspaces[0].cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'msg-agent/feature/recreated');
  assert.doesNotMatch(git(main, 'worktree', 'list', '--porcelain'), /manually-deleted-worktree/);
});

test('中断恢复自动复用上次已创建的分支，首次开工仍拒绝同名分支', async (context) => {
  const { storage, main, requirements, project, create, start } = setup(context);
  git(main, 'fetch', 'origin');
  const baseCommit = git(main, 'rev-parse', 'origin/master');
  const branch = 'feature/resume-created-branch';
  git(main, 'checkout', '--no-track', '-b', branch, 'origin/master');
  git(main, 'checkout', 'master');
  await assert.rejects(start(create('first-attempt'), branch), /本地分支已存在/);

  const record = create('resume-created-branch');
  const cwd = path.join(storage, 'worktrees', record.id);
  const repository = fs.realpathSync(path.join(main, '.git'));
  const workspace = { name: 'main', repoPath: fs.realpathSync(main), cwd: path.join(cwd, 'main'), branch,
    repository, baseCommit, detachedCommit: baseCommit, branchMode: BRANCH_MODE.NEW };
  fs.writeFileSync(path.join(storage, 'requirements.json'), JSON.stringify([
    { ...record, cwd, workspaces: [workspace], branch, repository, baseCommit, branchMode: BRANCH_MODE.NEW },
  ]));
  const restored = createRequirementStore(storage);
  const resumed = await restored.start(project, record.id, branch);
  assert.equal(resumed.ready, true);
  assert.equal(resumed.workspaces[0].branchMode, BRANCH_MODE.EXISTING);
  assert.equal(git(resumed.workspaces[0].cwd, 'rev-parse', 'HEAD'), baseCommit);
});

test('同需求串行、不同需求并行，符号链接不能绕过目录锁', { timeout: 10000 }, async (context) => {
  const { root, requirements, project, create, start } = setup(context);
  const first = await start(create('first'));
  const second = await start(create('second'));
  const scheduler = createScheduler({ maxConcurrent: 2, isReservedDir: requirements.reserves });
  const firstProject = { ...project, path: first.cwd, requirement: first };
  const lease = await scheduler.acquire(firstProject);
  context.after(lease.release);
  const alias = path.join(root, 'alias');
  fs.symlinkSync(first.cwd, alias, 'dir');
  const waiting = scheduler.acquire({ ...firstProject, path: alias });
  const parallel = await scheduler.acquire({ ...project, path: second.cwd, requirement: second });
  context.after(parallel.release);
  assert.equal(scheduler.status().running, 2);
  assert.equal(scheduler.status().waiting, 1);
  lease.release();
  const next = await waiting;
  next.release();
  parallel.release();
  await assert.rejects(scheduler.acquire(project, { exactDir: first.cwd }), /已绑定需求/);
  await assert.rejects(scheduler.acquire(firstProject, { exactDir: second.cwd }), /不能切换工作目录/);
  const survivor = await scheduler.acquire(firstProject);
  survivor.release();
  assert.equal(scheduler.status().running, 0);
  assert.equal(scheduler.status().waiting, 0);
});

test('一个需求可选择多个仓库、分别设置分支并添加或移除仓库', async (context) => {
  const { root, origin, requirements } = setup(context);
  const umbrella = path.join(root, 'umbrella');
  const alpha = path.join(umbrella, 'alpha');
  const beta = path.join(umbrella, 'beta');
  fs.mkdirSync(umbrella);
  git(root, 'clone', origin, alpha);
  git(root, 'clone', origin, beta);
  const project = { id: 'multi-repo', path: umbrella };
  assert.deepEqual(requirements.repositories(project).map((item) => item.relativePath), ['alpha', 'beta']);

  const record = requirements.create(project.id, '作战地图');
  await assert.rejects(requirements.start(project, record.id, 'feature/warmap'), /包含多个 Git 仓库，请选择目标仓库/);
  const started = await requirements.start(project, record.id, '', BRANCH_MODE.NEW, [
    { repoPath: alpha, branch: 'feature/warmap-web', mode: BRANCH_MODE.NEW },
    { repoPath: beta, branch: 'feature/warmap-service', mode: BRANCH_MODE.NEW },
  ]);
  assert.equal(started.ready, true);
  assert.equal(started.workspaces.length, 2);
  assert.equal(started.cwd, path.join(requirements.overview(project.id, true).path, '..', '..', 'worktrees', record.title));
  assert.equal(git(started.workspaces[0].cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'msg-agent/feature/warmap-web');
  assert.equal(git(started.workspaces[1].cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'msg-agent/feature/warmap-service');
  assert.equal(requirements.overview(project.id, true).folders.length, 2);
  assert.match(requirements.vscode(project.id, record.id), /\.code-workspace$/);
  assert.match(git(alpha, 'worktree', 'list', '--porcelain'), new RegExp(started.workspaces[0].cwd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal((await requirements.start(project, record.id, 'feature/warmap')).cwd, started.cwd);
  git(started.workspaces[0].cwd, 'switch', '-c', 'feature/web-v2');
  const rebound = await requirements.bindCurrentBranch(project.id, record.id, started.workspaces[0].cwd, 'feature/web-v2');
  assert.deepEqual(verifyWorkspace(rebound, started.cwd).workspaces.map(item => item.branch), ['feature/web-v2', 'feature/warmap-service']);
  const dirty = path.join(started.workspaces[1].cwd, 'dirty.txt');
  fs.writeFileSync(dirty, 'keep');
  await assert.rejects(requirements.removeRepository(project.id, record.id, beta), /未提交/);
  fs.unlinkSync(dirty);
  const removed = await requirements.removeRepository(project.id, record.id, beta);
  assert.equal(removed.workspaces.length, 1);
  assert.equal(fs.existsSync(started.workspaces[1].cwd), false);
  const added = await requirements.start(project, record.id, '', BRANCH_MODE.NEW, [{ repoPath: beta, branch: 'feature/warmap-service', mode: BRANCH_MODE.EXISTING }]);
  assert.equal(added.workspaces.length, 2);
  assert.equal(git(added.workspaces[1].cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'msg-agent/feature/warmap-service');
});

test('仓库工作目录被外部删除后仍可移除并重新添加', async (context) => {
  const { root, origin, requirements } = setup(context);
  const umbrella = path.join(root, 'umbrella');
  const alpha = path.join(umbrella, 'alpha');
  const beta = path.join(umbrella, 'beta');
  fs.mkdirSync(umbrella);
  git(root, 'clone', origin, alpha);
  git(root, 'clone', origin, beta);
  const project = { id: 'multi-repo-missing', path: umbrella };
  const record = requirements.create(project.id, '目录丢失');
  const started = await requirements.start(project, record.id, '', BRANCH_MODE.NEW, [
    { repoPath: alpha, branch: 'feature/missing-web', mode: BRANCH_MODE.NEW },
    { repoPath: beta, branch: 'feature/missing-service', mode: BRANCH_MODE.NEW },
  ]);
  fs.rmSync(started.workspaces[1].cwd, { recursive: true, force: true });
  assert.throws(() => verifyWorkspace(requirements.get(project.id, record.id), started.cwd));

  const removed = await requirements.removeRepository(project.id, record.id, beta);
  assert.deepEqual(removed.workspaces.map((item) => item.repoPath), [fs.realpathSync(alpha)]);
  assert.equal(verifyWorkspace(removed, started.cwd).workspaces.length, 1);
  const added = await requirements.start(project, record.id, '', BRANCH_MODE.NEW, [{ repoPath: beta, branch: 'feature/missing-service', mode: BRANCH_MODE.EXISTING }]);
  assert.equal(added.workspaces.length, 2);
  assert.equal(git(added.workspaces[1].cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'msg-agent/feature/missing-service');
});

test('需求可填写新分支名，一键在所有仓库创建迭代分支并汇总跳过的仓库', async (context) => {
  const { root, origin, requirements } = setup(context);
  const umbrella = path.join(root, 'umbrella-all');
  const alpha = path.join(umbrella, 'alpha');
  const beta = path.join(umbrella, 'beta');
  fs.mkdirSync(umbrella);
  git(root, 'clone', origin, alpha);
  git(root, 'clone', origin, beta);
  const project = { id: 'multi-repo-all', path: umbrella };
  const record = requirements.create(project.id, '一键迭代');
  const started = await requirements.start(project, record.id, '', BRANCH_MODE.NEW, [
    { repoPath: alpha, branch: 'feature/iteration-web', mode: BRANCH_MODE.NEW },
    { repoPath: beta, branch: 'feature/iteration-service', mode: BRANCH_MODE.NEW },
  ]);

  await assert.rejects(requirements.createIterationBranch(project.id, record.id, 'feature/bad..name'), /分支名格式无效/);

  git(alpha, 'checkout', '--no-track', '-b', 'fix/逆向分析数据问题', 'origin/master');
  git(alpha, 'push', 'origin', 'fix/逆向分析数据问题');
  git(alpha, 'checkout', 'master');
  const existing = await requirements.createIterationBranch(project.id, record.id, 'fix/逆向分析数据问题');
  assert.equal(existing.switched.length, 2);
  assert.ok(existing.switched.every((item) => item.created === false));
  assert.ok(existing.record.workspaces.every((item) => item.branch === 'fix/逆向分析数据问题'));

  const dirty = path.join(started.workspaces[1].cwd, 'dirty.txt');
  fs.writeFileSync(dirty, 'keep');
  const partial = await requirements.createIterationBranch(project.id, record.id, 'feature/iteration-all');
  assert.deepEqual(partial.switched.map((item) => item.name), ['alpha']);
  assert.deepEqual(partial.skipped.map((item) => item.name), ['beta']);
  assert.deepEqual(partial.failed, []);
  assert.equal(partial.switched[0].created, true);
  assert.equal(checkedOutBranch(partial.record.workspaces[0]), 'feature/iteration-all');
  assert.equal(checkedOutBranch(partial.record.workspaces[1]), 'fix/逆向分析数据问题');
  fs.unlinkSync(dirty);

  const all = await requirements.createIterationBranch(project.id, record.id, 'feature/iteration-all');
  assert.equal(all.switched.length, 2);
  assert.deepEqual(all.switched.map((item) => [item.name, item.created]), [['alpha', false], ['beta', true]]);
  assert.deepEqual(all.skipped, []);
  assert.deepEqual(all.failed, []);
  assert.ok(all.record.workspaces.every((item) => item.branch === 'feature/iteration-all'));
  assert.ok(verifyWorkspace(all.record, all.record.cwd).workspaces.every((item) => item.branch === 'feature/iteration-all'));
});

test('新 worktree 使用需求名，重名追加序号并清理路径分隔符', async (context) => {
  const { project, requirements, create, start } = setup(context);
  const first = await start(create('退款导出'));
  const second = await start(create('退款导出'), 'feature/refund-export-2');
  const safe = await start(create('订单/导出'));
  assert.equal(path.basename(first.cwd), '退款导出');
  assert.equal(path.basename(second.cwd), '退款导出-2');
  assert.equal(path.basename(safe.cwd), '订单-导出');
  assert.equal(path.basename(first.workspaces[0].cwd), 'main');
});

test('需求可关联多个项目并跨项目创建、编辑开发仓库', async (context) => {
  const { root, origin, main, project, requirements } = setup(context);
  const second = path.join(root, 'second');
  git(root, 'clone', origin, second);
  const primary = { ...project, name: '门户' };
  const other = { id: 'project-b', name: '服务/后端', path: second };
  const related = { ...primary, relatedProjects: [primary, other] };
  assert.deepEqual(requirements.repositories(related).map((item) => item.relativePath).sort(), ['服务-后端', '门户'].sort());
  const record = requirements.create(project.id, '跨项目需求', TYPE.FEATURE, [project.id, other.id]);
  const started = await requirements.start(related, record.id, '', BRANCH_MODE.NEW, [
    { repoPath: main, branch: 'feature/cross-project', mode: BRANCH_MODE.NEW },
    { repoPath: second, branch: 'feature/cross-project', mode: BRANCH_MODE.NEW },
  ]);
  assert.deepEqual(started.projectIds, [project.id, other.id]);
  assert.deepEqual(new Set(started.workspaces.map((item) => item.projectId)), new Set([project.id, other.id]));
  assert.equal(started.workspaces.length, 2);
  assert.notEqual(started.workspaces[0].name, started.workspaces[1].name);
  assert.ok(started.workspaces.every((item) => path.dirname(item.cwd) === started.cwd));
  assert.equal(requirements.list(other.id)[0].id, record.id);
  assert.equal(requirements.overview(other.id, true).folders.length, 2);
  assert.throws(() => requirements.updateProjects(project.id, record.id, [project.id]), /请先移除已取消关联项目下的开发仓库/);
  await requirements.removeRepository(project.id, record.id, second);
  assert.deepEqual(requirements.updateProjects(project.id, record.id, [project.id]).projectIds, [project.id]);
});

test('多项目下每个项目只有一个仓库时只展示项目名', async (context) => {
  const { root, origin, main, project, requirements } = setup(context);
  const second = path.join(root, 'second');
  git(root, 'clone', origin, second);
  const primary = { ...project, name: '星乐保' };
  const other = { id: 'project-b', name: '爱导购顾客服务', path: second };
  const related = { ...primary, relatedProjects: [primary, other] };
  const repositories = requirements.repositories(related);
  assert.deepEqual(repositories.map((item) => item.name).sort(), ['星乐保', '爱导购顾客服务'].sort());
  assert.deepEqual(repositories.map((item) => item.relativePath).sort(), ['星乐保', '爱导购顾客服务'].sort());
  assert.equal(repositories.find((item) => item.path === main).name, '星乐保');
  assert.equal(repositories.find((item) => item.path === second).name, '爱导购顾客服务');
});

test('新需求使用配置的工作区父目录，已有需求不随配置迁移', async (context) => {
  const { root, project, requirements, create, start, storage } = setup(context);
  const existing = await start(create('existing-path'));
  const configured = path.join(root, 'custom-workspaces');
  const configurable = createRequirementStore(storage, { worktreeRoot: () => configured });
  const created = configurable.create(project.id, 'configured-path');
  const started = await configurable.start(project, created.id, 'feature/configured-path');
  assert.equal(started.cwd, path.join(configured, created.title));
  assert.equal(fs.realpathSync(started.workspaces[0].cwd), fs.realpathSync(path.join(configured, created.title, 'main')));
  assert.equal(configurable.get(project.id, existing.id).cwd, existing.cwd);
  assert.equal((await configurable.start(project, existing.id)).cwd, existing.cwd);
});

test('项目目录没有 Git 仓库时给出可操作的错误', async (context) => {
  const { root, requirements } = setup(context);
  const plain = path.join(root, 'plain');
  fs.mkdirSync(plain);
  const project = { id: 'plain-project', path: plain };
  assert.deepEqual(requirements.repositories(project), []);
  const record = requirements.create(project.id, '无仓库');
  await assert.rejects(requirements.start(project, record.id, 'feature/none'), /不是 Git 仓库，也未在子目录找到 Git 仓库/);
  assert.equal(requirements.get(project.id, record.id).ready, false);
});

test('排队期间目录消失会拒绝该任务，并继续调度其他目录', { timeout: 10000 }, async (context) => {
  const { root, project } = setup(context);
  const scheduler = createScheduler({ maxConcurrent: 1 });
  const lease = await scheduler.acquire(project, { exactDir: project.path });
  context.after(lease.release);
  const missing = path.join(root, 'vanishing');
  fs.mkdirSync(missing);
  const waiting = scheduler.acquire(project, { exactDir: missing });
  const rejected = assert.rejects(waiting, /工作目录不存在/);
  const survivor = scheduler.acquire(project, { exactDir: project.path });
  fs.rmdirSync(missing);
  lease.release();
  await rejected;
  (await survivor).release();
  assert.equal(scheduler.status().waiting, 0);
});
