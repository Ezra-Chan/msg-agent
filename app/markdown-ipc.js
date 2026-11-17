'use strict';

const { readMarkdownDocument, writeMarkdownDocument } = require('../lib/markdown-doc');

const MARKDOWN_FILTERS = Object.freeze([{ name: 'Markdown', extensions: ['md', 'markdown', 'mdx'] }]);

function registerMarkdownIpc({ ipcMain, dialog, getMainWindow }) {
  ipcMain.handle('markdown:read', (event, filePath) => readMarkdownDocument(filePath));
  ipcMain.handle('markdown:write', (event, filePath, content, options) => writeMarkdownDocument(filePath, content, options));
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
