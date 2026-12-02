'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('项目管理列表展示本产品项目', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-project-list-'));
  const projectsFile = path.join(tempDir, 'projects.json');
  const selfDevPath = path.join(tempDir, 'msg-agent');
  const normalPath = path.join(tempDir, 'other-project');
  fs.mkdirSync(selfDevPath);
  fs.mkdirSync(normalPath);
  fs.writeFileSync(projectsFile, JSON.stringify({
    projects: [
      { id: 'msg-agent', path: selfDevPath, selfDev: true },
      { id: 'other-project', path: normalPath },
    ],
  }));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const previousProjectsFile = process.env.MSG_AGENT_PROJECTS_FILE;
  process.env.MSG_AGENT_PROJECTS_FILE = projectsFile;
  const modulePath = require.resolve('../lib/projects-store');
  delete require.cache[modulePath];
  t.after(() => {
    delete require.cache[modulePath];
    if (previousProjectsFile == null) delete process.env.MSG_AGENT_PROJECTS_FILE;
    else process.env.MSG_AGENT_PROJECTS_FILE = previousProjectsFile;
  });

  const { listProjects, chineseName } = require('../lib/projects-store');
  assert.deepEqual(listProjects().projects.map(({ id }) => id), ['msg-agent', 'other-project']);
  assert.equal(listProjects().projects[0].selfDev, true);
  assert.equal(chineseName({ id: 'idoga', description: '【爱导购顾客服务】' }), '爱导购顾客服务');
});

test('业务项目入口过滤本产品项目但新建项目仍能识别重复 ID', () => {
  const chatSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'renderer', 'src', 'components', 'Chat.jsx'), 'utf8');
  const taskCardSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'renderer', 'src', 'components', 'TaskCard.jsx'), 'utf8');

  assert.match(chatSource, /const selectableProjects = projects\.filter\(\(project\) => !project\.selfDev\)/);
  assert.match(chatSource, /options=\{selectableProjects\.map\(\(project\) => \(\{/);
  assert.match(chatSource, /existingIds=\{projects\.map\(\(project\) => project\.id\)\}/);
  assert.match(chatSource, /selectProjectFolder[\s\S]*?pickProjectDir\(\)[\s\S]*?addProject\(\{ id, path: folder, name: base \}\)/);
  assert.match(chatSource, /选择文件夹作为项目/);
  assert.match(taskCardSource, /\.filter\(\(p\) => p\.id !== current && !p\.selfDev\)/);
  assert.match(taskCardSource, /\.filter\(\(project\) => project\.id !== decision\.projectId && !project\.selfDev\)/);
});
