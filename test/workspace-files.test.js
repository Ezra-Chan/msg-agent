'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { entryTarget, isFileOpenable, listDirectory, renameEntry, searchFiles, searchText, readFile, writeFile } = require('../lib/workspace-files');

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

test('读取图片时返回可直接预览的数据地址，SVG 保持可编辑文本', (t) => {
  const root = createWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  fs.writeFileSync(path.join(root, 'pixel.png'), png);
  fs.writeFileSync(path.join(root, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="5" r="5"/></svg>');

  const image = readFile(root, 'pixel.png');
  const svg = readFile(root, 'icon.svg');

  assert.equal(image.ok, true);
  assert.equal(image.file.kind, 'image');
  assert.equal(image.file.mimeType, 'image/png');
  assert.match(image.file.dataUrl, /^data:image\/png;base64,/);
  assert.equal(svg.ok, true);
  assert.equal(svg.file.kind, 'svg');
  assert.match(svg.file.content, /^<svg/);
});

test('拒绝访问仓库外文件和二进制文件', (t) => {
  const root = createWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'binary.dat'), Buffer.from([0, 1, 2]));

  assert.equal(readFile(root, '../outside.txt').ok, false);
  assert.equal(readFile(root, 'binary.dat').ok, false);
});

test('识别内置编辑器可打开的文件', (t) => {
  const root = createWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'binary.dat'), Buffer.from([0, 1, 2]));

  assert.equal(isFileOpenable(root, 'README.md'), true);
  assert.equal(isFileOpenable(root, 'binary.dat'), false);
  assert.equal(isFileOpenable(root, 'missing.txt'), false);
});

test('重命名文件与文件夹并返回新的相对路径', (t) => {
  const root = createWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const file = renameEntry(root, 'README.md', 'README.zh.md');
  assert.equal(file.ok, true);
  assert.equal(file.path, 'README.zh.md');

  const directory = renameEntry(root, 'src', 'source');
  assert.equal(directory.ok, true);
  assert.equal(directory.path, 'source');
  assert.equal(directory.isDirectory, true);
  assert.equal(fs.existsSync(path.join(root, 'source', 'index.js')), true);
});

test('重命名拒绝空名称、路径分隔符、已存在名称和根目录', (t) => {
  const root = createWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  assert.equal(renameEntry(root, 'README.md', '  ').ok, false);
  assert.equal(renameEntry(root, 'README.md', '../escape.md').ok, false);
  assert.equal(renameEntry(root, 'README.md', 'a/b.md').ok, false);
  assert.equal(renameEntry(root, 'README.md', 'src').ok, false);
  assert.equal(renameEntry(root, '', 'renamed').ok, false);
  assert.equal(fs.existsSync(path.join(root, 'README.md')), true);
});

test('解析条目的绝对路径并标记目录与根目录', (t) => {
  const root = createWorkspace();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const file = entryTarget(root, 'src/index.js');
  assert.equal(file.ok, true);
  assert.equal(file.relativePath, 'src/index.js');
  assert.equal(file.absolutePath, fs.realpathSync(path.join(root, 'src/index.js')));
  assert.equal(file.isDirectory, false);
  assert.equal(file.isRoot, false);

  const directory = entryTarget(root, 'src');
  assert.equal(directory.isDirectory, true);
  assert.equal(entryTarget(root, '').isRoot, true);
  assert.equal(entryTarget(root, '../outside.txt').ok, false);
});
