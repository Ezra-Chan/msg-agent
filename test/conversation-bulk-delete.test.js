'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-bulk-delete-'));
process.env.MSG_AGENT_DATA = dataDirectory;
const store = require('../lib/store');

test.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));

test('批量删除会话一次更新索引并保留未选会话', () => {
  const first = store.createConversation('待删除一');
  const second = store.createConversation('待删除二');
  const retained = store.createConversation('保留');

  store.deleteConversations([first.id, second.id, first.id]);

  assert.equal(store.getConversation(first.id), null);
  assert.equal(store.getConversation(second.id), null);
  assert.ok(store.getConversation(retained.id));
  assert.deepEqual(store.listConversations().map((conversation) => conversation.id), [retained.id]);
});

test('批量删除链路暴露 IPC 并在列表提供选择和确认交互', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const rendererStore = fs.readFileSync('app/renderer/src/store.js', 'utf8');
  const list = fs.readFileSync('app/renderer/src/components/ConvList.jsx', 'utf8');

  assert.match(main, /ipcMain\.handle\('conv:deleteMany'/);
  assert.match(main, /运行中的会话不能删除/);
  assert.match(preload, /deleteConversations: \(ids\) => ipcRenderer\.invoke\('conv:deleteMany', ids\)/);
  assert.match(rendererStore, /deleteConvs: async \(ids\)/);
  assert.match(list, /\{ key: 'batch', label: '批量管理', icon: <CheckSquareOutlined \/> \}/);
  assert.match(list, /key === 'batch'[\s\S]*?setBatchMode\(true\)/);
  assert.doesNotMatch(list, />批量管理<\/Button>/);
  assert.match(list, /batchMode \|\| showCount \? <div className="conversation-list__toolbar">/);
  assert.match(list, /删除选中的 \$\{targets\.length\} 个会话/);
  assert.match(list, /disabled=\{selectionDisabled\}/);
});
