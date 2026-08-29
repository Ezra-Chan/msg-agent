'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-store-'));
process.env.MSG_AGENT_DATA = dataDir;
const store = require('../lib/store');

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('会话和索引以完整 JSON 落盘', () => {
  const conversation = store.createConversation('原子写测试');
  store.appendMessage(conversation.id, { role: 'user', text: 'hello' });

  const conversationFile = path.join(dataDir, 'conversations', `${conversation.id}.json`);
  const indexFile = path.join(dataDir, 'conversations', 'index.json');
  assert.equal(conversation.permissionMode, 'acceptEdits');
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(conversationFile, 'utf8')));
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(indexFile, 'utf8')));
  assert.deepEqual(
    fs.readdirSync(path.join(dataDir, 'conversations')).filter((file) => file.endsWith('.tmp')),
    [],
  );
});

test('新会话保存默认引擎和自定义模型', () => {
  const conversation = store.createConversation('自定义模型测试', {
    engine: 'codex',
    model: 'GPT-5.6-Sol-joybuilder',
    effort: 'high',
    multiAgentMode: 'ultra',
  });
  const saved = store.getConversation(conversation.id);

  assert.equal(saved.engine, 'codex');
  assert.equal(saved.model, 'GPT-5.6-Sol-joybuilder');
  assert.equal(saved.effort, 'high');
  assert.equal(saved.multiAgentMode, 'ultra');

  const branch = store.branchConversation(conversation.id);
  assert.equal(branch.effort, 'high');
  assert.equal(branch.multiAgentMode, 'ultra');
});

test('会话别名写入会话和索引，空值可清除', () => {
  const conversation = store.createConversation('自动生成标题');

  assert.equal(store.setAlias(conversation.id, ' 修复登录页白屏 '), '修复登录页白屏');
  assert.equal(store.getConversation(conversation.id).alias, '修复登录页白屏');
  assert.equal(store.listConversations().find((item) => item.id === conversation.id).alias, '修复登录页白屏');

  assert.equal(store.setAlias(conversation.id, '  '), '');
  assert.equal(store.getConversation(conversation.id).alias, undefined);
  assert.equal(store.listConversations().find((item) => item.id === conversation.id).alias, '');
});

test('重命名失败时清理临时文件且不留下半文件', () => {
  const renameSync = fs.renameSync;
  fs.renameSync = () => { throw new Error('rename failed'); };

  try {
    assert.throws(() => store.createConversation('失败测试'), /rename failed/);
  } finally {
    fs.renameSync = renameSync;
  }

  assert.deepEqual(
    fs.readdirSync(path.join(dataDir, 'conversations')).filter((file) => file.endsWith('.tmp')),
    [],
  );
});
