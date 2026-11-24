'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-memory-requirement-'));
process.env.MSG_AGENT_DATA = dataDir;
process.env.MSG_AGENT_PROJECTS_FILE = path.join(dataDir, 'projects.json');
const memory = require('../lib/memory');

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const project = {
  id: 'project-a',
  requirement: {
    id: 'requirement-a',
    workspaces: [
      { name: 'web', projectId: 'project-a', repoPath: '/repos/web' },
      { name: 'service', projectId: 'project-a', repoPath: '/repos/service' },
    ],
  },
};

test('同项目的多个仓库使用独立记忆键并保留仓库标签', () => {
  const scopes = memory.repositoryMemoryScopes(project);
  assert.deepEqual(scopes.map((item) => item.name), ['web', 'service']);
  assert.notEqual(scopes[0].id, scopes[1].id);
  memory.appendMemory(scopes[0].id, '前端使用 pnpm', null, '约定');
  memory.appendMemory(scopes[1].id, '后端使用 Gradle', null, '约定');
  memory.appendMemory(project.id, '父目录记忆不应注入', null, '约定');
  memory.appendMemory(project.requirement.id, '需求记忆不应注入', null, '约定');

  const context = memory.readMemoryContext(null, 'pnpm Gradle', scopes);
  assert.match(context.project, /【仓库：web】[\s\S]*pnpm/);
  assert.match(context.project, /【仓库：service】[\s\S]*Gradle/);
  assert.doesNotMatch(context.project, /父目录记忆|需求记忆/);
});

test('多仓库记忆按显式仓库名保存且无法判断时不写入', () => {
  assert.equal(memory.saveRepositoryMark(project, '仓库:web| 提交前运行前端测试'), true);
  assert.equal(memory.saveRepositoryMark(project, '仓库:unknown| 错误归属'), false);
  assert.equal(memory.saveRepositoryMark(project, '没有仓库归属的通用记录'), false);
  const scopes = memory.repositoryMemoryScopes(project);
  const webMemory = memory.readMemory(scopes[0].id, '提交前运行前端测试');
  assert.match(webMemory, /提交前运行前端测试/);
  assert.doesNotMatch(webMemory, /仓库:web/);
  assert.doesNotMatch(memory.readMemory(scopes[1].id, '提交前运行前端测试'), /提交前运行前端测试/);
});

test('单仓库需求无需显式标记也直接归属该仓库', async () => {
  const singleRepositoryProject = {
    id: 'project-b',
    requirement: { id: 'requirement-b', workspaces: [{ name: 'admin', repoPath: '/repos/admin' }] },
  };
  assert.equal(memory.saveRepositoryMark(singleRepositoryProject, '坑| 构建前先生成类型'), true);
  const [scope] = memory.repositoryMemoryScopes(singleRepositoryProject);
  assert.match(memory.readMemory(scope.id, '构建前先生成类型'), /构建前先生成类型/);
  const context = memory.readMemoryContext(null, '构建前先生成类型', [scope]);
  assert.match(context.project, /构建前先生成类型/);
  assert.doesNotMatch(context.project, /【仓库：/);
  const hybridContext = await memory.readMemoryContextHybrid(null, '构建前先生成类型', [scope]);
  assert.doesNotMatch(hybridContext.project, /【仓库：/);
  const hybridText = await memory.readMemoryHybrid(null, '构建前先生成类型', [scope]);
  assert.doesNotMatch(hybridText, /【仓库：/);
});

test('普通项目仍沿用原项目记忆且异步读取保留仓库标签', async () => {
  const ordinaryProject = { id: 'project-c', name: '普通项目', path: path.join(dataDir, 'ordinary') };
  fs.mkdirSync(path.join(ordinaryProject.path, '.git'), { recursive: true });
  assert.deepEqual(memory.repositoryMemoryScopes(ordinaryProject), [{ id: 'project-c', name: '普通项目' }]);
  assert.equal(memory.saveRepositoryMark(ordinaryProject, '沿用项目记忆'), true);
  assert.match(memory.readMemory('project-c', '沿用项目记忆'), /沿用项目记忆/);
  const scopes = memory.repositoryMemoryScopes(project);
  const text = await memory.readMemoryHybrid(null, 'pnpm Gradle', scopes);
  assert.match(text, /【仓库：web】/);
  assert.match(text, /【仓库：service】/);
});

test('中文、特殊字符及同名不同路径的仓库键互不冲突', () => {
  const localizedProject = {
    id: '项目/一',
    requirement: {
      id: 'requirement-localized',
      workspaces: [
        { name: '前端', repoPath: '/repos/前端' },
        { name: '后端', repoPath: '/repos/后端' },
        { name: '仓库/A', repoPath: '/repos/special-a' },
        { name: '仓库_A', repoPath: '/repos/special-b' },
        { name: '前端', repoPath: '/repos/另一个前端' },
      ],
    },
  };
  const scopes = memory.repositoryMemoryScopes(localizedProject);
  assert.equal(new Set(scopes.map((item) => item.id)).size, scopes.length);
  memory.appendMemory(scopes[0].id, '前端独立记忆');
  assert.equal(memory.saveRepositoryMark(localizedProject, '仓库:后端| 后端独立记忆'), true);
  assert.match(memory.readMemory(scopes[1].id, '后端独立记忆'), /后端独立记忆/);
  assert.doesNotMatch(memory.readMemory(scopes[0].id, '后端独立记忆'), /后端独立记忆/);
  const context = memory.readMemoryContext(null, '前端独立 后端独立', scopes);
  assert.match(context.project, /【仓库：前端】[\s\S]*前端独立记忆/);
  assert.match(context.project, /【仓库：后端】[\s\S]*后端独立记忆/);
  const group = memory.listAll().find((item) => item.name === scopes[1].id);
  assert.equal(group.title, '后端 仓库记忆');
});

function createRepositories() {
  const container = { id: 'container', path: fs.mkdtempSync(path.join(dataDir, 'container-')) };
  const repos = ['web', 'web-api'].map((name) => ({ name, repoPath: path.join(container.path, name), cwd: path.join(dataDir, '需求目录', name) }));
  for (const item of repos) fs.mkdirSync(path.join(item.repoPath, '.git'), { recursive: true });
  const registered = { id: 'registered-frontend', path: repos[0].repoPath };
  fs.writeFileSync(process.env.MSG_AGENT_PROJECTS_FILE, JSON.stringify({ projects: [container, registered] }));
  const requirement = { id: 'legacy-requirement', title: '多端开发', projectId: container.id, cwd: path.dirname(repos[0].cwd), workspaces: repos };
  return { container, registered, requirement, repos };
}

test('父目录、需求 worktree、独立项目共用仓库记忆；编排和执行均只召回目标仓库', async () => {
  const { container, registered, requirement, repos } = createRepositories();
  const bound = { ...container, path: requirement.cwd, requirement };
  const scopes = memory.repositoryMemoryScopes(bound);
  assert.deepEqual(scopes, memory.repositoryMemoryScopes(container));
  assert.equal(scopes[0].id, memory.repositoryMemoryScopes(registered)[0].id);
  assert.equal(memory.saveRepositoryMark(registered, '构建步骤 npm ci'), true);
  assert.equal(memory.saveRepositoryMark(container, '仓库:web-api| 构建步骤 mvn'), true);
  assert.equal(memory.saveRepositoryMark(container, '不能归属的构建步骤'), false);
  const [api] = memory.repositoryMemoryScopes(bound, path.join(repos[1].cwd, 'src'));
  assert.deepEqual(memory.repositoryMemoryScopes(bound, requirement.cwd, ['web-api/src/build.js']), [api]);
  assert.deepEqual(memory.repositoryMemoryScopes(bound, requirement.cwd, ['README.md']), []);
  assert.deepEqual(memory.relevantRepositoryScopes(scopes, '修改web-api/src/index'), [api]);
  assert.deepEqual(memory.relevantRepositoryScopes(scopes, '修改 web 和 web-api'), scopes);
  const selected = memory.relevantRepositoryScopes(scopes, '修改 web 构建步骤');
  assert.equal(selected.length, 1);
  assert.equal(selected[0].id, registered.id);
  const context = await memory.readMemoryContextHybrid(null, '构建步骤', selected);
  const plan = await memory.readMemoryHybrid(null, '构建步骤', selected);
  for (const text of [context.project, plan]) {
    assert.match(text, /npm ci/);
    assert.doesNotMatch(text, /mvn/);
  }
  assert.ok(!fs.existsSync(memory.memFile(container.id)));
  assert.ok(!fs.existsSync(memory.memFile(requirement.id)));

  const alias = { ...repos[1], name: '另一项目-后端', projectId: 'another-project', cwd: path.join(dataDir, '另一个需求', '后端') };
  assert.equal(memory.repositoryMemoryScopes({ ...bound, requirement: { workspaces: [alias] } })[0].id, api.id);
  assert.deepEqual(memory.repositoryMemoryScopes({ ...bound, requirement: { cwd: requirement.cwd, workspaces: [] } }), []);
});

test('旧仓库键可验证才合并，保留有效性和命中次数；旧需求与目录的混合内容不猜归属', () => {
  const { container, registered, requirement, repos } = createRepositories();
  const encode = (value) => Buffer.from(value).toString('base64url');
  const oldHash = createHash('sha256').update(`${container.id}\0${repos[0].repoPath}`).digest('hex').slice(0, 16);
  const oldId = `repo--${encode(container.id)}--${encode(repos[0].name)}--${oldHash}`;
  memory.appendMemory(oldId, '历史仓库约定');
  memory.appendMemory(registered.id, '历史仓库约定');
  memory.readMemory(oldId, '历史仓库约定');
  memory.appendMemory(oldId, '失效约定');
  const old = memory.listAll().find((item) => item.name === oldId);
  memory.invalidateLine(oldId, old.lines.find((line) => line.includes('失效约定')));
  for (const id of [container.id, requirement.id]) memory.appendMemory(id, '无法确定归属的历史记录');
  memory.migrateRepositoryMemories([requirement]);
  memory.migrateRepositoryMemories([requirement]);
  const groups = memory.listAll([requirement]);
  assert.ok(!groups.some((item) => item.name === oldId));
  const target = groups.find((item) => item.name === registered.id);
  assert.equal(target.details.filter((detail) => detail.line.includes('历史仓库约定')).length, 1);
  assert.equal(target.details.find((detail) => detail.line.includes('历史仓库约定')).hitCount, 1);
  assert.ok(target.details.find((detail) => detail.line.includes('失效约定')).invalidatedAt);
  assert.ok(!target.lines.some((line) => line.includes('无法确定归属')));
  for (const id of [container.id, requirement.id]) {
    const legacy = groups.find((item) => item.name === id);
    assert.match(legacy.title, /未归属仓库/);
    assert.match(legacy.lines[0], /无法确定归属/);
  }
});

test('显式记忆命令不回退到父目录或全局，指定仓库后才报告保存', async () => {
  const { container, repos } = createRepositories();
  const { processMessage } = require('../lib/pipeline');
  const { normalizeGlobalDecision } = require('../lib/router');
  const routeDecision = normalizeGlobalDecision({ intent: 'memory', project: container, projectId: container.id,
    memoryScope: 'project', memoryText: '在 CI 中运行回归' });
  assert.equal((await processMessage('记住构建规则', { routeDecision })).status, 'needs_input');
  assert.equal((await processMessage('记住 web-api 的构建规则', { routeDecision })).status, 'memory_saved');
  const [scope] = memory.repositoryMemoryScopes(container, repos[1].repoPath);
  assert.match(memory.readMemory(scope.id, '在 CI 中运行回归'), /在 CI 中运行回归/);
  for (const id of [container.id, memory.GLOBAL_FILE]) {
    assert.doesNotMatch(memory.readMemory(id, '在 CI 中运行回归'), /在 CI 中运行回归/);
  }
});

test('已注册的深层子仓库和独立 worktree 都定位到源仓库', () => {
  const { container, registered } = createRepositories();
  const nested = { id: 'nested-frontend', path: path.join(container.path, 'modules', 'nested') };
  const admin = path.join(nested.path, '.git', 'worktrees', 'review');
  const worktree = path.join(container.path, 'review');
  fs.mkdirSync(admin, { recursive: true });
  fs.mkdirSync(path.join(nested.path, 'src'));
  fs.mkdirSync(worktree);
  fs.writeFileSync(path.join(admin, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${admin}\n`);
  fs.writeFileSync(process.env.MSG_AGENT_PROJECTS_FILE, JSON.stringify({ projects: [container, registered, nested] }));
  const scopes = memory.repositoryMemoryScopes(container);
  assert.equal(scopes.filter(scope => scope.id === nested.id).length, 1);
  for (const request of ['在 nested/src 做修改', '在 review/src 做修改']) {
    assert.deepEqual(memory.relevantRepositoryScopes(scopes, request).map(scope => scope.id), [nested.id]);
  }
  assert.deepEqual(memory.repositoryMemoryScopes(container, path.join(nested.path, 'src')).map(scope => scope.id), [nested.id]);
  assert.equal(memory.repositoryMemoryScopes({ id: 'worktree-entry', path: worktree })[0].id, nested.id);
});

test('未注册的深层同名仓库按实际 Git 根目录隔离，不能定位时不使用父项目记忆', async () => {
  const parent = { id: 'deep-container', path: fs.mkdtempSync(path.join(dataDir, 'deep-')) };
  const repos = ['frontend', 'backend'].map(group => path.join(parent.path, 'packages', group, 'common'));
  for (const repo of repos) {
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    execFileSync('git', ['init', '--quiet', repo]);
  }
  fs.writeFileSync(process.env.MSG_AGENT_PROJECTS_FILE, JSON.stringify({ projects: [parent] }));
  memory.appendMemory(parent.id, '构建约定：旧目录记录');
  const unknown = memory.repositoryMemoryScopes(parent);
  assert.deepEqual(unknown, []);
  assert.equal((await memory.readMemoryContextHybrid(null, '构建约定', unknown)).project, '');
  assert.equal(memory.saveRepositoryMark(parent, '无归属记录'), false);
  assert.deepEqual(memory.repositoryMemoryScopes({ id: parent.id }), []);

  const scopes = repos.map(repo => memory.repositoryMemoryScopes(parent, path.join(repo, 'src')));
  for (const [index, repo] of repos.entries()) {
    const expected = memory.repositoryMemoryScopes({ ...parent, requirement: { workspaces: [{ repoPath: repo }] } });
    assert.deepEqual(scopes[index], expected);
    assert.equal(memory.saveRepositoryMark(parent, `构建约定：仓库${index}`, null, scopes[index]), true);
  }
  assert.notEqual(scopes[0][0].id, scopes[1][0].id);
  for (const [index, scope] of scopes.entries()) {
    const context = await memory.readMemoryContextHybrid(null, '构建约定', scope);
    assert.match(context.project, new RegExp(`仓库${index}`));
    assert.doesNotMatch(context.project, new RegExp(`旧目录记录|仓库${1 - index}`));
  }
  fs.mkdirSync(path.join(parent.path, 'visible', '.git'), { recursive: true });
  const files = repos.map(repo => path.relative(parent.path, path.join(repo, 'src', 'new.js')));
  assert.deepEqual(memory.repositoryMemoryScopes(parent, parent.path, [files[0]]), scopes[0]);
  const both = memory.repositoryMemoryScopes(parent, parent.path, files);
  assert.deepEqual(both, scopes.flat());
  assert.equal(memory.saveRepositoryMark(parent, '仓库:common| 同名无法区分', null, both), false);
  assert.deepEqual(memory.repositoryMemoryScopes(parent, parent.path, ['README.md']), []);
  assert.deepEqual(memory.repositoryMemoryScopes(parent, parent.path, [path.join(__dirname, 'outside.js')]), []);
  assert.deepEqual(memory.repositoryMemoryScopes(parent, repos[1]), scopes[1]);
  assert.deepEqual(memory.repositoryMemoryScopes(parent, path.join(parent.path, 'packages')), []);
  assert.doesNotMatch(fs.readFileSync(memory.memFile(parent.id), 'utf8'), /无归属记录|仓库[01]/);
});

test('旧记录合并后再次追加不会一次裁掉超出默认上限的整批记录', () => {
  const id = 'large-repository-history';
  fs.mkdirSync(memory.MEM_DIR, { recursive: true });
  fs.writeFileSync(memory.memFile(id), Array.from({ length: 68 }, (_, index) => `- (2026-08-01) 旧记录 ${index}`).join('\n') + '\n');
  memory.appendMemory(id, '新增记录');
  const lines = memory.listAll().find(group => group.name === id).lines;
  assert.equal(lines.length, 68);
  assert.match(lines.at(-1), /新增记录/);
});

test('从容器执行时，显式记忆跟随工作目录或编辑器文件，执行结果跟随实际改动文件', async (t) => {
  const { container, repos } = createRepositories();
  const relativeRepo = path.join('packages', 'services', 'jobs');
  const nested = path.join(container.path, relativeRepo);
  fs.mkdirSync(path.join(nested, '.git'), { recursive: true });
  const [target] = memory.repositoryMemoryScopes(container, nested);
  const editorFile = path.join(repos[1].repoPath, 'index.js');
  const [editor] = memory.repositoryMemoryScopes(container, repos[1].repoPath);
  t.mock.method(require('../lib/dispatcher'), 'dispatch', async (decision, options) => {
    assert.equal(options.memoryFile, editorFile);
    options.onStage('activity', { kind: 'file_change', files: [{ path: path.join(relativeRepo, 'worker.js') }] });
    return { projectId: container.id, cwd: container.path, output: '已完成\n[[MEMORY: 定时任务使用独立队列]]' };
  });
  const pipelinePath = require.resolve('../lib/pipeline');
  delete require.cache[pipelinePath];
  t.after(() => { delete require.cache[pipelinePath]; });
  const { processMessage } = require(pipelinePath);
  const routeDecision = { intent: 'memory', project: container, projectId: container.id, memoryScope: 'project' };
  assert.equal((await processMessage('本仓任务队列规则', { routeDecision, fixedWorkdir: nested })).status, 'memory_saved');
  assert.equal((await processMessage('编辑器构建规则', { routeDecision, memoryFile: editorFile })).status, 'memory_saved');
  assert.equal((await processMessage('未归属规则', { routeDecision, memoryFile: 'README.md' })).status, 'needs_input');
  const result = await processMessage('修改定时任务', { execute: true, memoryFile: editorFile,
    directDispatch: { project: container, projectId: container.id, taskType: 'code', isWrite: true } });
  assert.equal(result.status, 'executed', result.reason);
  const targetText = fs.readFileSync(memory.memFile(target.id), 'utf8');
  const editorText = fs.readFileSync(memory.memFile(editor.id), 'utf8');
  assert.match(targetText, /本仓任务队列规则/);
  assert.match(targetText, /定时任务使用独立队列/);
  assert.doesNotMatch(targetText, /编辑器构建规则|未归属规则/);
  assert.match(editorText, /编辑器构建规则/);
  assert.doesNotMatch(editorText, /定时任务使用独立队列|未归属规则/);
  assert.doesNotMatch(memory.readMemory(container.id) || '', /任务队列规则|独立队列|编辑器构建规则|未归属规则/);
});
