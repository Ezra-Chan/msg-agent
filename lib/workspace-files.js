'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_DIRECTORY_ENTRIES = 1000;
const MAX_SEARCH_RESULTS = 500;
const IMAGE_MIME_BY_EXTENSION = Object.freeze({
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
});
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

function getIgnoredPaths(root, relativePaths) {
  if (!relativePaths.length) return new Set();
  const result = spawnSync('git', ['check-ignore', '-z', '--stdin'], {
    cwd: root,
    encoding: 'utf8',
    input: `${relativePaths.join('\0')}\0`,
    timeout: 3000,
    windowsHide: true,
  });
  if (result.status !== 0 && result.status !== 1) return new Set();
  return new Set(String(result.stdout || '').split('\0').filter(Boolean));
}

function listDirectory(rootPath, relativePath = '') {
  try {
    const { root, target } = resolveWorkspacePath(rootPath, relativePath);
    if (!fs.statSync(target).isDirectory()) return { ok: false, error: '目标不是目录' };

    const directoryEntries = fs.readdirSync(target, { withFileTypes: true })
      .filter((entry) => !entry.isSymbolicLink())
      .filter((entry) => !(entry.isDirectory() && IGNORED_DIRECTORIES.has(entry.name)))
      .sort((left, right) => {
        if (left.isDirectory() !== right.isDirectory()) return left.isDirectory() ? -1 : 1;
        return left.name.localeCompare(right.name, 'zh-CN');
      })
      .slice(0, MAX_DIRECTORY_ENTRIES);
    const paths = directoryEntries.map((entry) => toWorkspacePath(root, path.join(target, entry.name)));
    const ignoredPaths = getIgnoredPaths(root, paths);

    return {
      ok: true,
      path: toWorkspacePath(root, target),
      entries: directoryEntries.map((entry, index) => ({
        name: entry.name,
        path: paths[index],
        type: entry.isDirectory() ? 'directory' : 'file',
        ignored: ignoredPaths.has(paths[index]),
      })),
    };
  } catch (error) {
    return { ok: false, error: error.message || '目录读取失败' };
  }
}

function searchFiles(rootPath, query, limit = MAX_SEARCH_RESULTS) {
  try {
    const { root } = resolveWorkspacePath(rootPath);
    const keyword = String(query || '').trim().toLocaleLowerCase();
    if (!keyword) return { ok: true, entries: [], truncated: false };

    const maxResults = Math.max(1, Math.min(Number(limit) || MAX_SEARCH_RESULTS, MAX_SEARCH_RESULTS));
    const matches = [];
    const directories = [root];
    let truncated = false;

    while (directories.length && !truncated) {
      const directory = directories.pop();
      const entries = fs.readdirSync(directory, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (!IGNORED_DIRECTORIES.has(entry.name)) directories.push(path.join(directory, entry.name));
          continue;
        }
        if (!entry.isFile()) continue;

        const relativePath = toWorkspacePath(root, path.join(directory, entry.name));
        if (!relativePath.toLocaleLowerCase().includes(keyword)) continue;
        matches.push(relativePath);
        if (matches.length >= maxResults) {
          truncated = true;
          break;
        }
      }
    }

    matches.sort((left, right) => left.localeCompare(right, 'zh-CN'));
    const ignoredPaths = getIgnoredPaths(root, matches);
    return {
      ok: true,
      entries: matches.map((relativePath) => ({
        name: path.posix.basename(relativePath),
        path: relativePath,
        type: 'file',
        ignored: ignoredPaths.has(relativePath),
      })),
      truncated,
    };
  } catch (error) {
    return { ok: false, error: error.message || '文件搜索失败' };
  }
}

function searchText(rootPath, query, limit = MAX_SEARCH_RESULTS) {
  try {
    const root = fs.realpathSync(rootPath);
    const keyword = String(query || '').trim().toLocaleLowerCase();
    if (!keyword) return { ok: true, matches: [], truncated: false };
    const maxResults = Math.max(1, Math.min(Number(limit) || MAX_SEARCH_RESULTS, MAX_SEARCH_RESULTS));
    const directories = [root];
    const matches = [];
    let truncated = false;

    while (directories.length && !truncated) {
      const directory = directories.pop();
      const entries = fs.readdirSync(directory, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const target = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          if (!IGNORED_DIRECTORIES.has(entry.name)) directories.push(target);
          continue;
        }
        if (!entry.isFile()) continue;
        let stat;
        let buffer;
        try {
          stat = fs.statSync(target);
          if (stat.size > MAX_FILE_BYTES) continue;
          buffer = fs.readFileSync(target);
        } catch (_) {
          continue;
        }
        if (buffer.subarray(0, 8192).includes(0)) continue;
        const relativePath = toWorkspacePath(root, target);
        const lines = buffer.toString('utf8').split(/\r?\n/);
        for (let index = 0; index < lines.length; index += 1) {
          const column = lines[index].toLocaleLowerCase().indexOf(keyword);
          if (column < 0) continue;
          matches.push({
            path: relativePath,
            line: index + 1,
            column: column + 1,
            preview: lines[index].trim().slice(0, 240),
          });
          if (matches.length >= maxResults) {
            truncated = true;
            break;
          }
        }
      }
    }

    const ignoredPaths = getIgnoredPaths(root, [...new Set(matches.map((match) => match.path))]);
    return {
      ok: true,
      matches: matches.map((match) => ({ ...match, ignored: ignoredPaths.has(match.path) })),
      truncated,
    };
  } catch (error) {
    return { ok: false, error: error.message || '全文搜索失败' };
  }
}

function readFile(rootPath, relativePath) {
  try {
    const { root, target } = resolveWorkspacePath(rootPath, relativePath);
    const stat = fs.statSync(target);
    if (!stat.isFile()) return { ok: false, error: '目标不是文件' };
    const mimeType = IMAGE_MIME_BY_EXTENSION[path.extname(target).toLowerCase()];
    const maxBytes = mimeType ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
    if (stat.size > maxBytes) return { ok: false, error: mimeType ? '图片超过 20MB，无法预览' : '文件超过 2MB，无法打开' };

    const buffer = fs.readFileSync(target);
    if (mimeType) {
      return {
        ok: true,
        file: {
          path: toWorkspacePath(root, target),
          kind: 'image',
          mimeType,
          dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`,
          size: stat.size,
        },
      };
    }
    if (buffer.subarray(0, 8192).includes(0)) return { ok: false, error: '暂不支持编辑二进制文件' };
    return {
      ok: true,
      file: {
        path: toWorkspacePath(root, target),
        kind: path.extname(target).toLowerCase() === '.svg' ? 'svg' : 'text',
        content: buffer.toString('utf8'),
        size: stat.size,
      },
    };
  } catch (error) {
    return { ok: false, error: error.message || '文件读取失败' };
  }
}

function isFileOpenable(rootPath, relativePath) {
  try {
    const { target } = resolveWorkspacePath(rootPath, relativePath);
    const stat = fs.statSync(target);
    if (!stat.isFile()) return false;
    const mimeType = IMAGE_MIME_BY_EXTENSION[path.extname(target).toLowerCase()];
    if (stat.size > (mimeType ? MAX_IMAGE_BYTES : MAX_FILE_BYTES)) return false;
    if (mimeType) return true;
    const descriptor = fs.openSync(target, 'r');
    try {
      const sample = Buffer.alloc(Math.min(stat.size, 8192));
      fs.readSync(descriptor, sample, 0, sample.length, 0);
      return !sample.includes(0);
    } finally {
      fs.closeSync(descriptor);
    }
  } catch (_) {
    return false;
  }
}

function entryTarget(rootPath, relativePath) {
  try {
    const { root, target } = resolveWorkspacePath(rootPath, relativePath);
    return {
      ok: true,
      absolutePath: target,
      relativePath: toWorkspacePath(root, target),
      isRoot: target === root,
      isDirectory: fs.statSync(target).isDirectory(),
    };
  } catch (error) {
    return { ok: false, error: error.message || '路径无效' };
  }
}

function renameEntry(rootPath, relativePath, nextName) {
  try {
    const { root, target } = resolveWorkspacePath(rootPath, relativePath);
    if (target === root) return { ok: false, error: '不能重命名工作区根目录' };
    const name = String(nextName == null ? '' : nextName).trim();
    if (!name) return { ok: false, error: '名称不能为空' };
    if (name === '.' || name === '..' || /[\\/]/.test(name) || name.includes('\0')) {
      return { ok: false, error: '名称不能包含路径分隔符' };
    }
    if (name === path.basename(target)) return { ok: true, path: toWorkspacePath(root, target), name };

    const nextTarget = path.join(path.dirname(target), name);
    // macOS/Windows 大小写不敏感：只改大小写时 existsSync 会命中自身，不能当成重名。
    const samePathIgnoringCase = process.platform === 'darwin' || process.platform === 'win32'
      ? nextTarget.toLowerCase() === target.toLowerCase()
      : nextTarget === target;
    if (!samePathIgnoringCase && fs.existsSync(nextTarget)) return { ok: false, error: '同名文件或文件夹已存在' };

    fs.renameSync(target, nextTarget);
    return {
      ok: true,
      path: toWorkspacePath(root, nextTarget),
      name,
      isDirectory: fs.statSync(nextTarget).isDirectory(),
    };
  } catch (error) {
    return { ok: false, error: error.message || '重命名失败' };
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
  MAX_IMAGE_BYTES,
  entryTarget,
  isFileOpenable,
  listDirectory,
  renameEntry,
  searchFiles,
  searchText,
  readFile,
  writeFile,
};
