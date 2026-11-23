'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-memory-requirement-'));
process.env.MSG_AGENT_DATA = dataDir;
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
  const ordinaryProject = { id: 'project-c', name: '普通项目' };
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
  assert.equal(group.title, '后端 仓库记忆（项目/一）');
});
