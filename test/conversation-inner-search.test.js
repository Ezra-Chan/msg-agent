'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

async function loadSearch() {
  return import('../app/renderer/src/utils/conversationSearch.mjs');
}

test('会话内搜索：大小写不敏感，返回一条文本里的全部命中位置', async () => {
  const { findMatchRanges } = await loadSearch();
  assert.deepEqual(findMatchRanges('Alpha alpha ALPHA', 'alpha'), [
    { start: 0, end: 5 },
    { start: 6, end: 11 },
    { start: 12, end: 17 },
  ]);
  assert.deepEqual(findMatchRanges('排期拆分和排期联调', '排期'), [
    { start: 0, end: 2 },
    { start: 5, end: 7 },
  ]);
});

test('会话内搜索：空关键词、纯空格和超长关键词都不产生命中', async () => {
  const { findMatchRanges } = await loadSearch();
  assert.deepEqual(findMatchRanges('有内容', ''), []);
  assert.deepEqual(findMatchRanges('有内容', '   '), []);
  assert.deepEqual(findMatchRanges('短', '更长的关键词'), []);
  assert.deepEqual(findMatchRanges('', 'x'), []);
});

test('会话内搜索：命中条数可以限制，避免超长会话卡住渲染', async () => {
  const { findMatchRanges, MAX_CONVERSATION_SEARCH_MATCHES } = await loadSearch();
  assert.equal(MAX_CONVERSATION_SEARCH_MATCHES, 500);
  assert.deepEqual(findMatchRanges('aaaa', 'a', { limit: 2 }), [
    { start: 0, end: 1 },
    { start: 1, end: 2 },
  ]);
  assert.deepEqual(findMatchRanges('aaaa', 'a', { limit: 0 }), []);
});

test('会话内搜索：命中之间循环切换，前后都从另一端绕回', async () => {
  const { nextMatchIndex, formatMatchProgress } = await loadSearch();
  assert.equal(nextMatchIndex(0, 3, 1), 1);
  assert.equal(nextMatchIndex(2, 3, 1), 0);
  assert.equal(nextMatchIndex(0, 3, -1), 2);
  assert.equal(nextMatchIndex(5, 3, 1), 0);
  assert.equal(nextMatchIndex(0, 0, 1), 0);
  assert.equal(formatMatchProgress(0, 3), '1/3');
  assert.equal(formatMatchProgress(4, 500), '5/500+');
  assert.equal(formatMatchProgress(0, 0), '');
});

test('会话内搜索快捷键与全局搜索区分开，且按键匹配正确', async () => {
  const { DEFAULT_SHORTCUTS, matchesShortcut } = await import('../app/renderer/src/utils/shortcuts.js');
  assert.equal(DEFAULT_SHORTCUTS.search, 'CommandOrControl+F');
  assert.equal(DEFAULT_SHORTCUTS.searchConversation, 'CommandOrControl+Alt+F');
  assert.notEqual(DEFAULT_SHORTCUTS.searchConversation, DEFAULT_SHORTCUTS.search);

  const event = { type: 'keydown', metaKey: true, ctrlKey: false, altKey: true, shiftKey: false, code: 'KeyF', key: 'ƒ' };
  assert.equal(matchesShortcut(event, DEFAULT_SHORTCUTS.searchConversation), true);
  assert.equal(matchesShortcut({ ...event, altKey: false }, DEFAULT_SHORTCUTS.searchConversation), false);
  assert.equal(matchesShortcut(event, DEFAULT_SHORTCUTS.search), false);
});

test('会话内搜索接入：App 触发事件、Chat 打开搜索条、消息根节点带检索标记', () => {
  const app = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const component = fs.readFileSync('app/renderer/src/components/ConversationSearch.jsx', 'utf8');
  const taskCard = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const globalMessage = fs.readFileSync('app/renderer/src/components/GlobalAssistantMessage.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');

  assert.match(app, /matchesShortcut\(e, shortcuts\.searchConversation/);
  assert.match(app, /new CustomEvent\('conversation:search'\)/);
  assert.match(app, /st\.requestFocus\('search'\)/);
  assert.match(chat, /window\.addEventListener\('conversation:search'/);
  assert.match(chat, /<ConversationSearch/);
  assert.match(component, /data-conversation-message/);
  assert.match(component, /data-conversation-search-ignore/);
  assert.match(component, /CSS\.highlights\.set/);
  assert.match(component, /new Highlight/);
  assert.match(taskCard, /data-conversation-message/);
  assert.match(globalMessage, /data-conversation-message/);
  assert.match(styles, /::highlight\(msg-agent-conversation-search\)/);
  assert.match(styles, /::highlight\(msg-agent-conversation-search-active\)/);
  assert.match(settings, /patchShortcut\('searchConversation'/);
});

test('从收件箱搜索结果点进会话时带上关键词，打开会话内搜索并定位命中', () => {
  const list = fs.readFileSync('app/renderer/src/components/ConvList.jsx', 'utf8');
  const store = fs.readFileSync('app/renderer/src/store.js', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const component = fs.readFileSync('app/renderer/src/components/ConversationSearch.jsx', 'utf8');

  assert.match(list, /openConv\(conversation\.id, searchQuery \? \{ searchQuery \} : undefined\)/);
  assert.match(store, /openConv: async \(id, options = \{\}\)/);
  assert.match(store, /pendingConversationSearch:/);
  assert.match(chat, /pendingConversationSearch\.convId !== currentConvId/);
  assert.match(chat, /initialQuery=\{conversationSearchQuery\}/);
  assert.match(component, /useState\(\(\) => normalizeSearchQuery\(initialQuery\)\)/);
  assert.match(component, /scrollRangeIntoView\(containerRef\.current, ranges\[next\]\)/);
});
