'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ComposerDrafts, normalizeDrafts } = require('../app/composer-drafts');

test('输入草稿原子持久化并按会话恢复，空草稿不落盘', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-composer-drafts-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'composer-drafts.json');
  const drafts = new ComposerDrafts(file);
  const expected = {
    '': '新会话草稿',
    conversation: '第一行\n第二行',
  };

  drafts.save({
    ...expected,
    empty: '',
    invalid: 123,
  });

  assert.deepEqual(drafts.load(), expected);
  assert.deepEqual(new ComposerDrafts(file).load(), expected);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), expected);
  assert.equal(fs.existsSync(`${file}.tmp`), false);
});

test('损坏的输入草稿文件不会阻止应用启动', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-composer-drafts-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'composer-drafts.json');
  fs.writeFileSync(file, '{broken');

  assert.deepEqual(new ComposerDrafts(file).load(), {});
  assert.deepEqual(normalizeDrafts(['invalid']), {});
});

test('主进程与预加载层提供输入草稿持久化通道', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const store = fs.readFileSync('app/renderer/src/store.js', 'utf8');

  assert.match(main, /new ComposerDrafts\(dataPath\('composer-drafts\.json'\)\)/);
  assert.match(main, /ipcMain\.on\('composerDrafts:load'[\s\S]*?composerDrafts\.load\(\)/);
  assert.match(main, /ipcMain\.on\('composerDrafts:save'[\s\S]*?composerDrafts\.save\(drafts\)/);
  assert.match(preload, /loadComposerDrafts: \(\) => ipcRenderer\.sendSync\('composerDrafts:load'\)/);
  assert.match(preload, /saveComposerDrafts: \(drafts\) => ipcRenderer\.sendSync\('composerDrafts:save', drafts\)/);
  assert.match(store, /draftByConv: loadComposerDrafts\(\)/);
  assert.match(store, /scheduleComposerDrafts\(state\.draftByConv\)/);
  assert.match(store, /addEventListener\('beforeunload', flushComposerDrafts\)/);
});

test('渲染器启动恢复草稿，编辑后延迟保存并在关闭前强制刷新', async (context) => {
  const previousWindow = global.window;
  const saved = [];
  let flushBeforeUnload = null;
  global.window = {
    agent: {
      loadComposerDrafts: () => ({ ok: true, data: { conversation: '重启前草稿' } }),
      saveComposerDrafts: (drafts) => {
        saved.push(structuredClone(drafts));
        return { ok: true };
      },
    },
    addEventListener: (name, listener) => {
      if (name === 'beforeunload') flushBeforeUnload = listener;
    },
  };
  context.after(() => {
    if (previousWindow === undefined) delete global.window;
    else global.window = previousWindow;
  });

  const { useStore } = await import('../app/renderer/src/store.js');
  assert.deepEqual(useStore.getState().draftByConv, { conversation: '重启前草稿' });

  useStore.setState({ currentConvId: 'other' });
  useStore.getState().setInputValue('其他会话草稿');
  assert.equal(saved.length, 0);

  flushBeforeUnload();
  assert.deepEqual(saved.at(-1), { conversation: '重启前草稿', other: '其他会话草稿' });

  useStore.getState().setInputValue('延迟保存版本');
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(saved.at(-1), { conversation: '重启前草稿', other: '延迟保存版本' });
});
