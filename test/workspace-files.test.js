'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { listDirectory, readFile, writeFile } = require('../lib/workspace-files');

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
