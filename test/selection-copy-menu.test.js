'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { attachSelectionCopyMenu } = require('../app/selection-copy-menu');

class FakeWebContents extends EventEmitter {
  constructor() {
    super();
    this.copyCount = 0;
  }

  copy() { this.copyCount += 1; }
}

test('有可复制选区时显示原生复制菜单并复制当前 WebContents', () => {
  const webContents = new FakeWebContents();
  const popups = [];
  const Menu = {
    buildFromTemplate(template) {
      return { popup: (options) => popups.push({ template, options }) };
    },
  };
  const ownerWindow = {};
  attachSelectionCopyMenu(webContents, { Menu, getWindow: () => ownerWindow });

  webContents.emit('context-menu', {}, {
    selectionText: '选中的内容',
    editFlags: { canCopy: true },
  });

  assert.equal(popups.length, 1);
  assert.equal(popups[0].options.window, ownerWindow);
  assert.equal(popups[0].template[0].label, '复制');
  popups[0].template[0].click();
  assert.equal(webContents.copyCount, 1);
});

test('可编辑区域保留剪切、复制、粘贴和全选操作', () => {
  const webContents = new FakeWebContents();
  let template = [];
  const Menu = {
    buildFromTemplate(items) {
      template = items;
      return { popup() {} };
    },
  };
  attachSelectionCopyMenu(webContents, { Menu });

  webContents.emit('context-menu', {}, {
    selectionText: '选中的内容',
    isEditable: true,
    editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true },
  });

  assert.deepEqual(template.filter((item) => item.role).map((item) => item.role), ['cut', 'copy', 'paste', 'selectAll']);
});

test('可编辑区域无选区时仍显示编辑菜单并按能力禁用操作', () => {
  const webContents = new FakeWebContents();
  let template = [];
  let popupCount = 0;
  const Menu = {
    buildFromTemplate(items) {
      template = items;
      return { popup: () => { popupCount += 1; } };
    },
  };
  attachSelectionCopyMenu(webContents, { Menu });

  webContents.emit('context-menu', {}, {
    selectionText: '',
    isEditable: true,
    editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true },
  });

  assert.equal(popupCount, 1);
  assert.deepEqual(
    template.filter((item) => item.role).map(({ role, enabled }) => ({ role, enabled })),
    [
      { role: 'cut', enabled: false },
      { role: 'copy', enabled: false },
      { role: 'paste', enabled: true },
      { role: 'selectAll', enabled: true },
    ],
  );
});

test('主窗口可跳过已有业务菜单的消息选区，其他区域仍使用原生复制', async () => {
  const webContents = new FakeWebContents();
  let popupCount = 0;
  let skipBusinessMenu = true;
  const Menu = {
    buildFromTemplate() {
      return { popup: () => { popupCount += 1; } };
    },
  };
  attachSelectionCopyMenu(webContents, { Menu, shouldSkipNonEditable: async () => skipBusinessMenu });

  webContents.emit('context-menu', {}, { selectionText: '消息选区', editFlags: { canCopy: true } });
  await new Promise((resolve) => setImmediate(resolve));
  skipBusinessMenu = false;
  webContents.emit('context-menu', {}, { selectionText: '设置页选区', editFlags: { canCopy: true } });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(popupCount, 1);
});

test('非编辑区域无选区或不可复制时不显示复制菜单', () => {
  const webContents = new FakeWebContents();
  let popupCount = 0;
  const Menu = {
    buildFromTemplate() {
      return { popup: () => { popupCount += 1; } };
    },
  };
  attachSelectionCopyMenu(webContents, { Menu });

  webContents.emit('context-menu', {}, { selectionText: '', editFlags: { canCopy: true } });
  webContents.emit('context-menu', {}, { selectionText: '文字', editFlags: { canCopy: false } });

  assert.equal(popupCount, 0);
});

test('主窗口、网页 View 与聊天业务菜单均接入选区复制', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const adapter = fs.readFileSync('app/browser/electron-browser-adapter.js', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');

  assert.match(main, /attachSelectionCopyMenu\(mainWindow\.webContents, \{[\s\S]*?shouldSkipNonEditable[\s\S]*?message-context-menu[\s\S]*?branchable-task-card/);
  assert.match(adapter, /attachSelectionCopyMenu\(webContents/);
  assert.match(chat, /复制选中文字/);
  assert.match(chat, /className=\{queued \? undefined : 'message-context-menu'\}/);
  assert.match(chat, /const StableTaskCard = memo\(TaskCard\)/);
  assert.match(chat, /className="branchable-task-card"[\s\S]*?<StableTaskCard msg=\{msg\}/);
  assert.match(chat, /const selection = window\.getSelection\(\)/);
  assert.match(chat, /container\.contains\(selection\.anchorNode\)[\s\S]*?container\.contains\(selection\.focusNode\)/);
  assert.match(chat, /if \(!text\.trim\(\)[\s\S]*?return text/);
});
