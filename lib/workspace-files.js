'use strict';

const fs = require('fs');
const path = require('path');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_DIRECTORY_ENTRIES = 1000;
const IGNORED_DIRECTORIES = new Set([
  '.git',
  '.next',
  '.turbo',
  'coverage',
  'dist',
  'dist-app',
  'node_modules',
  'out',
]);

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function resolveWorkspacePath(rootPath, relativePath = '') {
  const root = fs.realpathSync(rootPath);
  const normalized = String(relativePath || '').replace(/\\/g, '/');
  if (path.posix.isAbsolute(normalized) || normalized.includes('\0')) throw new Error('文件路径无效');

  const target = path.resolve(root, normalized);
  if (!isInside(root, target)) throw new Error('文件路径超出当前仓库');

  const realTarget = fs.realpathSync(target);
  if (!isInside(root, realTarget)) throw new Error('文件路径超出当前仓库');
  return { root, target: realTarget };
}

function toWorkspacePath(root, target) {
  return path.relative(root, target).split(path.sep).join('/');
}

function listDirectory(rootPath, relativePath = '') {
  try {
    const { root, target } = resolveWorkspacePath(rootPath, relativePath);
    if (!fs.statSync(target).isDirectory()) return { ok: false, error: '目标不是目录' };

    const entries = fs.readdirSync(target, { withFileTypes: true })
      .filter((entry) => !entry.isSymbolicLink())
      .filter((entry) => !(entry.isDirectory() && IGNORED_DIRECTORIES.has(entry.name)))
      .sort((left, right) => {
        if (left.isDirectory() !== right.isDirectory()) return left.isDirectory() ? -1 : 1;
        return left.name.localeCompare(right.name, 'zh-CN', { numeric: true });
      })
      .slice(0, MAX_DIRECTORY_ENTRIES)
      .map((entry) => {
        const entryPath = path.join(target, entry.name);
        return {
          name: entry.name,
          path: toWorkspacePath(root, entryPath),
          type: entry.isDirectory() ? 'directory' : 'file',
        };
      });

    return { ok: true, path: toWorkspacePath(root, target), entries };
  } catch (error) {
    return { ok: false, error: error.message || '目录读取失败' };
  }
}

function readFile(rootPath, relativePath) {
  try {
    const { root, target } = resolveWorkspacePath(rootPath, relativePath);
    const stat = fs.statSync(target);
    if (!stat.isFile()) return { ok: false, error: '目标不是文件' };
    if (stat.size > MAX_FILE_BYTES) return { ok: false, error: '文件超过 2MB，轻量编辑器暂不支持' };

    const buffer = fs.readFileSync(target);
    if (buffer.subarray(0, 8192).includes(0)) return { ok: false, error: '暂不支持编辑二进制文件' };
    let content;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      return { ok: false, error: '暂不支持编辑非 UTF-8 文件' };
    }
    return {
      ok: true,
      file: {
        path: toWorkspacePath(root, target),
        content,
        size: stat.size,
      },
    };
  } catch (error) {
    return { ok: false, error: error.message || '文件读取失败' };
  }
}

function writeFile(rootPath, relativePath, content) {
  try {
    if (typeof content !== 'string') return { ok: false, error: '文件内容无效' };
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) return { ok: false, error: '文件超过 2MB，无法保存' };

    const { root, target } = resolveWorkspacePath(rootPath, relativePath);
    const stat = fs.statSync(target);
    if (!stat.isFile()) return { ok: false, error: '目标不是文件' };

    const current = fs.readFileSync(target);
    if (current.subarray(0, 8192).includes(0)) return { ok: false, error: '暂不支持编辑二进制文件' };
    fs.writeFileSync(target, content, 'utf8');
    return { ok: true, path: toWorkspacePath(root, target), size: Buffer.byteLength(content, 'utf8') };
  } catch (error) {
    return { ok: false, error: error.message || '文件保存失败' };
  }
}

module.exports = {
  MAX_FILE_BYTES,
  listDirectory,
  readFile,
  writeFile,
};
