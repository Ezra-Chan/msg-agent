'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  findMarkdownFilesInArgv,
  isMarkdownFile,
  readMarkdownDocument,
  writeMarkdownDocument,
} = require('../lib/markdown-doc');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-markdown-'));
}

test('只把 .md / .markdown / .mdx 当作 Markdown 文档', () => {
  assert.equal(isMarkdownFile('/tmp/a.md'), true);
  assert.equal(isMarkdownFile('/tmp/a.MARKDOWN'), true);
  assert.equal(isMarkdownFile('/tmp/a.mdx'), true);
  assert.equal(isMarkdownFile('/tmp/a.txt'), false);
  assert.equal(isMarkdownFile('/tmp/a.md.txt'), false);
  assert.equal(isMarkdownFile(''), false);
});

test('读取 Markdown 文档返回内容、大小与修改时间', () => {
  const dir = tempDir();
  const file = path.join(dir, '笔记.md');
  fs.writeFileSync(file, '# 标题\n\n正文\n', 'utf8');

  const result = readMarkdownDocument(file);
  assert.equal(result.ok, true);
  assert.equal(result.file.name, '笔记.md');
  assert.equal(result.file.path, fs.realpathSync(file));
  assert.equal(result.file.content, '# 标题\n\n正文\n');
  assert.equal(result.file.size, Buffer.byteLength('# 标题\n\n正文\n'));
  assert.equal(typeof result.file.mtimeMs, 'number');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('拒绝非 Markdown、相对路径、二进制与大文件', () => {
  const dir = tempDir();
  const text = path.join(dir, 'note.txt');
  fs.writeFileSync(text, 'plain');
  assert.equal(readMarkdownDocument(text).ok, false);
  assert.equal(readMarkdownDocument('note.md').ok, false);

  const binary = path.join(dir, 'binary.md');
  fs.writeFileSync(binary, Buffer.from([0x23, 0x00, 0x01]));
  assert.match(readMarkdownDocument(binary).error, /二进制/);

  const big = path.join(dir, 'big.md');
  fs.writeFileSync(big, 'a'.repeat(2 * 1024 * 1024 + 1));
  assert.match(readMarkdownDocument(big).error, /2MB/);

  assert.equal(readMarkdownDocument(path.join(dir, 'missing.md')).ok, false);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('保存 Markdown 文档并检测外部修改', () => {
  const dir = tempDir();
  const file = path.join(dir, 'draft.md');
  fs.writeFileSync(file, 'v1');
  const first = readMarkdownDocument(file);

  const saved = writeMarkdownDocument(file, 'v2', { expectedMtimeMs: first.file.mtimeMs });
  assert.equal(saved.ok, true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'v2');

  const stale = writeMarkdownDocument(file, 'v3', { expectedMtimeMs: first.file.mtimeMs - 10000 });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'STALE');
  assert.equal(fs.readFileSync(file, 'utf8'), 'v2');

  const forced = writeMarkdownDocument(file, 'v3', { expectedMtimeMs: first.file.mtimeMs, force: true });
  assert.equal(forced.ok, true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'v3');

  assert.equal(writeMarkdownDocument(path.join(dir, 'nope.md'), 'x').ok, false);
  assert.equal(writeMarkdownDocument(file, 42).ok, false);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('命令行参数里只挑真实存在的 Markdown 文件', () => {
  const dir = tempDir();
  const doc = path.join(dir, 'plan.md');
  const other = path.join(dir, 'readme.txt');
  fs.writeFileSync(doc, '# plan');
  fs.writeFileSync(other, 'x');

  const found = findMarkdownFilesInArgv([
    '/Applications/msg-agent.app/Contents/MacOS/msg-agent',
    '--inspect',
    doc,
    doc,
    other,
    path.join(dir, 'missing.md'),
  ]);
  assert.deepEqual(found, [doc]);

  fs.rmSync(dir, { recursive: true, force: true });
});
