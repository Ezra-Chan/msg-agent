'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isMarkdownFile, readMarkdownDocument, writeMarkdownDocument } = require('../lib/markdown-doc');

const MARKDOWN_FILTERS = Object.freeze([{ name: 'Markdown', extensions: ['md', 'markdown', 'mdx'] }]);
const WATCH_INTERVAL_MS = 250;

function watchableMarkdownPath(filePath) {
  const raw = String(filePath || '').trim();
  if (!raw || !path.isAbsolute(raw) || !isMarkdownFile(raw)) return '';
  try { return fs.realpathSync(raw); } catch (_) { return raw; }
}

function registerMarkdownIpc({ ipcMain, dialog, getMainWindow }) {
  const watchedBySender = new WeakMap();
  const trackedSenders = new WeakSet();

  const cleanupSender = (sender) => {
    const watched = watchedBySender.get(sender);
    if (!watched) return;
    for (const stop of watched.values()) stop();
    watchedBySender.delete(sender);
  };

  ipcMain.handle('markdown:read', (event, filePath) => readMarkdownDocument(filePath));
  ipcMain.handle('markdown:write', (event, filePath, content, options) => writeMarkdownDocument(filePath, content, options));
  ipcMain.handle('markdown:watch', (event, filePath, version) => {
    const sender = event?.sender;
    const target = watchableMarkdownPath(filePath);
    if (!target || !sender?.send || sender.isDestroyed?.()) return { ok: false, error: '无效的 Markdown 监听目标' };

    let watched = watchedBySender.get(sender);
    if (!watched) {
      watched = new Map();
      watchedBySender.set(sender, watched);
      if (!trackedSenders.has(sender) && typeof sender.once === 'function') {
        trackedSenders.add(sender);
        sender.once('destroyed', () => cleanupSender(sender));
      }
    }
    if (watched.has(target)) return { ok: true };

    let lastMtimeMs = Number(version?.mtimeMs);
    let lastSize = Number(version?.size);
    if (!Number.isFinite(lastMtimeMs) || !Number.isFinite(lastSize)) {
      try {
        const stat = fs.statSync(target);
        lastMtimeMs = stat.mtimeMs;
        lastSize = stat.size;
      } catch (_) {
        lastMtimeMs = 0;
        lastSize = -1;
      }
    }
    let existed = true;
    const notify = () => {
      if (!sender.isDestroyed?.()) sender.send('markdown:file-changed', target);
    };
    const check = () => {
      let stat;
      try {
        stat = fs.statSync(target);
      } catch (_) {
        if (existed) {
          existed = false;
          lastMtimeMs = 0;
          lastSize = -1;
          notify();
        }
        return;
      }
      const changed = !existed || stat.mtimeMs !== lastMtimeMs || stat.size !== lastSize;
      existed = true;
      lastMtimeMs = stat.mtimeMs;
      lastSize = stat.size;
      if (changed) notify();
    };
    const timer = setInterval(check, WATCH_INTERVAL_MS);
    timer.unref?.();
    watched.set(target, () => clearInterval(timer));
    setImmediate(check);
    return { ok: true };
  });
  ipcMain.handle('markdown:unwatch', (event, filePath) => {
    const sender = event?.sender;
    const target = watchableMarkdownPath(filePath);
    const watched = sender ? watchedBySender.get(sender) : null;
    const stop = target && watched?.get(target);
    if (!stop) return { ok: true };
    stop();
    watched.delete(target);
    return { ok: true };
  });
  ipcMain.handle('markdown:pick', async () => {
    const parent = typeof getMainWindow === 'function' ? getMainWindow() : null;
    const options = {
      title: '打开 Markdown 文件',
      properties: ['openFile'],
      filters: MARKDOWN_FILTERS.slice(),
    };
    const result = parent && !parent.isDestroyed()
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths?.length) return { ok: false, canceled: true };
    return readMarkdownDocument(result.filePaths[0]);
  });
}

module.exports = { MARKDOWN_FILTERS, registerMarkdownIpc };
