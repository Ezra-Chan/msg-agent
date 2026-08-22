'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { listDirectory, searchFiles, searchText, readFile, writeFile } = require('../lib/workspace-files');

function createWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-workspace-'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'README.md'), '# demo\n');
  fs.writeFileSync(path.join(root, 'src', 'index.js'), 'console.log("demo");\n');
  return root;
}

test('列出目录时目录优先并过滤大型生成目录', (t) => {
  const root = createWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const result = listDirectory(root);
  assert.equal(result.ok, true);
  assert.deepEqual(result.entries.map((entry) => entry.name), ['src', 'README.md']);
});

test('搜索尚未展开目录中的文件', (t) => {
  const root = createWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src', 'nested'));
  fs.writeFileSync(path.join(root, 'src', 'nested', 'deep-file.ts'), 'export const value = 1;\n');

  const result = searchFiles(root, 'deep-file');
  assert.equal(result.ok, true);
  assert.deepEqual(result.entries.map((entry) => entry.path), ['src/nested/deep-file.ts']);
});

test('全文搜索返回文件路径和匹配位置', (t) => {
  const root = createWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'src', 'search-target.js'), 'const first = true;\nconst keyword = "needle";\n');

  const result = searchText(root, 'needle');
  assert.equal(result.ok, true);
  assert.deepEqual(result.matches.map(({ path: filePath, line, column, preview }) => ({ filePath, line, column, preview })), [
    { filePath: 'src/search-target.js', line: 2, column: 18, preview: 'const keyword = "needle";' },
  ]);
});

test('目录和搜索结果标记 Git 忽略文件', (t) => {
  const root = createWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, '.gitignore'), 'logs/\n');
  fs.mkdirSync(path.join(root, 'logs'));
  fs.writeFileSync(path.join(root, 'logs', 'app.log'), 'ignored\n');
  spawnSync('git', ['init', '-q'], { cwd: root });

  const rootResult = listDirectory(root);
  const searchResult = searchFiles(root, 'app.log');
  assert.equal(rootResult.entries.find((entry) => entry.name === 'logs').ignored, true);
  assert.equal(searchResult.entries[0].ignored, true);
});

test('读取并保存仓库内的文本文件', (t) => {
  const root = createWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const before = readFile(root, 'src/index.js');
  assert.equal(before.file.content, 'console.log("demo");\n');

  const saved = writeFile(root, 'src/index.js', 'export default 1;\n');
  assert.equal(saved.ok, true);
  assert.equal(fs.readFileSync(path.join(root, 'src', 'index.js'), 'utf8'), 'export default 1;\n');
});

test('拒绝访问仓库外文件和二进制文件', (t) => {
  const root = createWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'binary.dat'), Buffer.from([0, 1, 2]));

  assert.equal(readFile(root, '../outside.txt').ok, false);
  assert.equal(readFile(root, 'binary.dat').ok, false);
});
