'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const darwin = process.platform === 'darwin';
const { embeddingScores, clearEmbeddingCache } = require('../lib/embedding-retrieval');

function writeHelper(dir, name, body) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env node\n${body}\n`);
  fs.chmodSync(file, 0o755);
  return file;
}

test('embedding 分片并行后按原始顺序合并，并缓存重复查询', { skip: !darwin }, async (t) => {
  clearEmbeddingCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-embedding-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const countFile = path.join(dir, 'calls.txt');
  process.env.MSG_AGENT_EMBEDDING_COUNT = countFile;
  const helper = writeHelper(dir, 'helper.js', `
const fs = require('fs');
let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  fs.appendFileSync(process.env.MSG_AGENT_EMBEDDING_COUNT, 'x');
  const { texts } = JSON.parse(input);
  process.stdout.write(JSON.stringify({ scores: texts.map((text) => Number(String(text).slice(1))) }));
});
`);

  const texts = Array.from({ length: 20 }, (_, index) => `t${index}`);
  const query = '分片并行';
  const scores = await embeddingScores(query, texts, { executable: helper });
  assert.deepEqual(scores, texts.map((_, index) => index));
  const calls = fs.readFileSync(countFile, 'utf8').length;
  assert.equal(calls, 3, '20 条文本应按每片至少 8 条拆成 3 片');

  const cached = await embeddingScores(query, texts, { executable: helper });
  assert.deepEqual(cached, scores);
  assert.equal(fs.readFileSync(countFile, 'utf8').length, calls, '相同查询应直接命中缓存');
  delete process.env.MSG_AGENT_EMBEDDING_COUNT;
});

test('helper 失败后进入冷却，避免每次调度都白等超时', { skip: !darwin }, async (t) => {
  clearEmbeddingCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-embedding-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const countFile = path.join(dir, 'calls.txt');
  process.env.MSG_AGENT_EMBEDDING_COUNT = countFile;
  const helper = writeHelper(dir, 'helper.js', `
const fs = require('fs');
process.stdin.resume();
process.stdin.on('end', () => {
  fs.appendFileSync(process.env.MSG_AGENT_EMBEDDING_COUNT, 'x');
  process.exit(1);
});
`);

  assert.equal(await embeddingScores('查询一', ['a', 'b'], { executable: helper }), null);
  assert.equal(await embeddingScores('查询二', ['c', 'd'], { executable: helper }), null);
  assert.equal(fs.readFileSync(countFile, 'utf8').length, 1, '冷却期内不应再次拉起 helper');
  delete process.env.MSG_AGENT_EMBEDDING_COUNT;
  clearEmbeddingCache();
});
