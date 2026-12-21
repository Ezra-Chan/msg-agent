'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('消息区快捷滚动按钮：不在底部时回到底部，不在顶部时回到顶部', () => {
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(chat, /scrollButtons\.scrollable && !scrollButtons\.atBottom/);
  assert.match(chat, /scrollButtons\.scrollable && !scrollButtons\.atTop/);
  assert.match(chat, /scrollToEdge\('bottom'\)/);
  assert.match(chat, /scrollToEdge\('top'\)/);
  assert.match(chat, /behavior: 'smooth'/);
  assert.match(chat, /className="chat-scroll-fab chat-scroll-fab--bottom"/);
  assert.match(chat, /className="chat-scroll-fab chat-scroll-fab--top"/);
  assert.match(styles, /\.chat-scroll-fab--bottom\s*\{\s*left: 50%;/);
  assert.match(styles, /\.chat-scroll-fab--top\s*\{\s*right: 20px;/);
});
