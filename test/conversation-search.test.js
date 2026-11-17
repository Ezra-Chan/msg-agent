'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-search-'));
process.env.MSG_AGENT_DATA = dataDirectory;
const store = require('../lib/store');

test.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));

function conversationWithMessages(title, messages) {
  const conversation = store.createConversation(title);
  for (const message of messages) store.appendMessage(conversation.id, message);
  return conversation;
}

test('关键词命中会话中间的消息正文，不只命中标题', () => {
  const target = conversationWithMessages('聊聊排期', [
    { role: 'user', text: '个人任务看板里的排期要拆开' },
    { role: 'agent', text: '', result: '已把甘特条按前端后端拆成两条，各自算时间。', status: 'executed' },
    { role: 'user', text: '单角色的时候还要带角色标签吗' },
  ]);
  conversationWithMessages('另一个会话', [{ role: 'user', text: '和排期无关的话题' }]);

  const hits = store.listConversations('甘特条');
  assert.deepEqual(hits.map((item) => item.id), [target.id]);
  assert.match(hits[0].matchSnippet, /甘特条/);
});

test('命中只出现在正文时也返回可读的命中预览，且长度受控', () => {
  const padding = '前情提要'.repeat(80);
  const conversation = conversationWithMessages('很长的会话', [
    { role: 'user', text: '开始吧' },
    { role: 'agent', text: '', result: `${padding}这里提到了 markdown 分栏拖拽${padding}`, status: 'executed' },
  ]);

  const hit = store.listConversations('分栏拖拽')[0];
  assert.equal(hit.id, conversation.id);
  assert.match(hit.matchSnippet, /分栏拖拽/);
  assert.ok(hit.matchSnippet.length < 140, `预览过长：${hit.matchSnippet.length}`);
  assert.ok(hit.matchSnippet.startsWith('…') && hit.matchSnippet.endsWith('…'));
});

test('标题和别名仍然可以搜索', () => {
  const byTitle = conversationWithMessages('首发版本发布流程', [{ role: 'user', text: '无关内容' }]);
  const byAlias = conversationWithMessages('随便', [{ role: 'user', text: '无关内容' }]);
  store.setAlias(byAlias.id, '支付回调修复');

  assert.deepEqual(store.listConversations('发布流程').map((item) => item.id), [byTitle.id]);
  assert.deepEqual(store.listConversations('支付回调').map((item) => item.id), [byAlias.id]);
});

test('按项目中文名搜索，需要调用方传入 id→中文名映射', () => {
  const conversation = conversationWithMessages('某个需求', [{ role: 'user', text: '这个需求怎么做' }]);
  const saved = store.getConversation(conversation.id);
  saved.messages[0].projectId = 'youshu-web';
  store.saveConversation(saved);

  // 只有项目 id 时，中文名搜不到（正文和标题都没有这个词）
  assert.deepEqual(store.listConversations('有数'), []);
  assert.deepEqual(
    store.listConversations('有数', { projectNames: { 'youshu-web': '有数' } }).map((item) => item.id),
    [conversation.id],
  );
  assert.deepEqual(store.listConversations('舒适家'), []);
  assert.deepEqual(
    store.listConversations('舒适家', { projectNames: { 'youshu-web': '舒适家' } }).map((item) => item.id),
    [conversation.id],
  );
});

test('搜索不再由渲染层按标题二次过滤，主进程补上项目中文名映射', async () => {
  const list = fs.readFileSync('app/renderer/src/components/ConvList.jsx', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  const rendererStore = fs.readFileSync('app/renderer/src/store.js', 'utf8');

  // 渲染层只保留状态/标签过滤；再拿 alias/title/projects 拼 haystack 会把全文命中全丢掉
  assert.doesNotMatch(list, /haystack/);
  assert.match(list, /conversation\.matchSnippet/);
  assert.match(list, /splitByKeyword/);
  assert.match(main, /store\.listConversations\(query, \{ projectNames \}\)/);
  // 搜索请求乱序时只让最后一次生效
  assert.match(rendererStore, /let convListSeq = 0;/);
  assert.match(rendererStore, /if \(seq !== convListSeq\) return;/);

  const module = await import('../app/renderer/src/utils/searchSnippet.mjs');
  assert.deepEqual(module.splitByKeyword('把甘特条拆成两条', '甘特条'), [
    { text: '把', match: false },
    { text: '甘特条', match: true },
    { text: '拆成两条', match: false },
  ]);
  assert.deepEqual(module.splitByKeyword('Markdown 分栏', 'markdown'), [
    { text: 'Markdown', match: true },
    { text: ' 分栏', match: false },
  ]);
  assert.deepEqual(module.splitByKeyword('没有命中', '甘特'), [{ text: '没有命中', match: false }]);
});
