'use strict';

const fs = require('fs');
const path = require('path');
const { isFileOpenable } = require('../lib/workspace-files');
const { isAllowedShellUrl } = require('./browser/browser-url');

const IMAGE_MIME_BY_EXTENSION = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
});

const MAX_PREVIEW_IMAGE_BYTES = 30 * 1024 * 1024;

function resolveExistingPath(app, input, workdir) {
  const rawPath = String(input || '').trim().replace(/^['"`]|['"`]$/g, '');
  if (!rawPath) return null;
  const expandedPath = rawPath.startsWith('~/') ? path.join(app.getPath('home'), rawPath.slice(2)) : rawPath;
  const candidates = [expandedPath, expandedPath.replace(/:(\d+)(?::\d+)?$/, '')];
  for (const candidate of candidates) {
    const resolvedPath = path.isAbsolute(candidate)
      ? path.normalize(candidate)
      : path.resolve(String(workdir || app.getPath('home')), candidate);
    if (fs.existsSync(resolvedPath)) return resolvedPath;
  }
  return null;
}

function discardClipboardTemp(app, filePath) {
  const tempRoot = path.resolve(path.join(app.getPath('temp'), 'msg-agent-clipboard'));
  const resolvedPath = path.resolve(String(filePath || ''));
  if (!resolvedPath.startsWith(`${tempRoot}${path.sep}`)) return false;
  try {
    fs.rmSync(resolvedPath, { force: true });
    return true;
  } catch (_) {
    return false;
  }
}

function registerFileIpc({ app, clipboard, dialog, getMainWindow, ipcMain, nativeImage, shell, store }) {
  ipcMain.handle('open:file', async (event, file) => (file ? shell.openPath(file) : '文件路径为空'));
  ipcMain.handle('show:itemInFolder', (event, file) => {
    if (!file) return { ok: false, error: '文件路径为空' };
    try {
      shell.showItemInFolder(file);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle('reveal:path', async (event, input, workdir) => {
    const resolvedPath = resolveExistingPath(app, input, workdir);
    if (!resolvedPath) return { ok: false, error: '路径不存在' };
    try {
      if (fs.statSync(resolvedPath).isDirectory()) {
        const error = await shell.openPath(resolvedPath);
        return error ? { ok: false, error } : { ok: true };
      }
      shell.showItemInFolder(resolvedPath);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle('path:exists', (event, input, workdir) => {
    const resolvedPath = resolveExistingPath(app, input, workdir);
    if (!resolvedPath) return { exists: false, isFile: false, workspacePath: '' };
    const root = workdir ? path.resolve(String(workdir)) : '';
    const relativePath = root ? path.relative(root, resolvedPath) : '';
    const insideWorkspace = !!root && relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath);
    const workspacePath = insideWorkspace ? relativePath.split(path.sep).join('/') : '';
    return {
      exists: true,
      isFile: fs.statSync(resolvedPath).isFile(),
      workspacePath,
      editorOpenable: !!workspacePath && isFileOpenable(root, workspacePath),
    };
  });
  ipcMain.handle('open:external', (event, url) => {
    if (isAllowedShellUrl(url)) shell.openExternal(url);
  });
  ipcMain.handle('attachment:imageData', (event, filePath) => {
    const mime = IMAGE_MIME_BY_EXTENSION[path.extname(String(filePath || '')).toLowerCase()];
    if (!mime) return { ok: false, error: '不是支持预览的图片格式' };
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) return { ok: false, error: '图片文件不存在' };
      if (stat.size > MAX_PREVIEW_IMAGE_BYTES) return { ok: false, error: '图片超过 30MB，请使用系统应用打开' };
      return { ok: true, dataUrl: `data:${mime};base64,${fs.readFileSync(filePath).toString('base64')}` };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle('attachment:discardTemp', (event, filePath) => ({ ok: true, removed: discardClipboardTemp(app, filePath) }));
  ipcMain.handle('attachment:delete', (event, { convId, msgId, filePath }) => store.deleteAttachment(convId, msgId, filePath));
  ipcMain.handle('clipboard:write', (event, text) => {
    try {
      clipboard.writeText(String(text == null ? '' : text));
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle('clipboard:writeImage', (event, dataUrl) => {
    try {
      const image = nativeImage.createFromDataURL(String(dataUrl || ''));
      if (image.isEmpty()) return { ok: false, error: '图片数据无效' };
      clipboard.writeImage(image);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle('clipboard:saveImage', () => {
    const image = clipboard.readImage();
    if (image.isEmpty()) return null;
    const directory = path.join(app.getPath('temp'), 'msg-agent-clipboard');
    fs.mkdirSync(directory, { recursive: true });
    const filePath = path.join(directory, `pasted-image-${Date.now()}.png`);
    const buffer = image.toPNG();
    fs.writeFileSync(filePath, buffer);
    return { name: path.basename(filePath), path: filePath, size: buffer.length, type: 'image/png' };
  });
  ipcMain.handle('dialog:pickFiles', async () => {
    const result = await dialog.showOpenDialog(getMainWindow(), {
      title: '选择要发给 subAgent 的附件',
      properties: ['openFile', 'multiSelections'],
    });
    if (result.canceled) return [];
    return result.filePaths.map((filePath) => ({
      name: path.basename(filePath),
      path: filePath,
      size: (() => { try { return fs.statSync(filePath).size; } catch (_) { return 0; } })(),
    }));
  });
  ipcMain.handle('dialog:pickFile', async (event, options = {}) => {
    const result = await dialog.showOpenDialog(getMainWindow(), {
      title: options.title || '选择文件',
      properties: ['openFile'],
      ...(Array.isArray(options.filters) ? { filters: options.filters } : {}),
    });
    return result.canceled ? null : result.filePaths[0] || null;
  });
}

module.exports = { discardClipboardTemp, registerFileIpc, resolveExistingPath };
