'use strict';

const fs = require('fs');
const path = require('path');

const MARKDOWN_EXTENSIONS = Object.freeze(['.md', '.markdown', '.mdx']);
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;

function extensionOf(filePath) {
  return path.extname(String(filePath || '')).toLowerCase();
}

function isMarkdownFile(filePath) {
  return MARKDOWN_EXTENSIONS.includes(extensionOf(filePath));
}

function normalizeDocumentPath(input) {
  const raw = String(input || '').trim();
  if (!raw) return { ok: false, error: '文件路径为空' };
  if (raw.startsWith('file://')) {
    try {
      return { ok: true, value: require('url').fileURLToPath(raw) };
    } catch (_) {
      return { ok: false, error: '文件路径无效' };
    }
  }
  if (!path.isAbsolute(raw)) return { ok: false, error: '需要绝对路径' };
  return { ok: true, value: raw };
}

function readMarkdownDocument(filePath, options = {}) {
  const normalized = normalizeDocumentPath(filePath);
  if (!normalized.ok) return normalized;
  if (!isMarkdownFile(normalized.value)) return { ok: false, error: '仅支持 .md / .markdown / .mdx 文件' };

  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : MAX_DOCUMENT_BYTES;
  try {
    if (!fs.existsSync(normalized.value)) return { ok: false, error: '文件不存在' };
    const target = fs.realpathSync(normalized.value);
    const stat = fs.statSync(target);
    if (!stat.isFile()) return { ok: false, error: '目标不是文件' };
    if (stat.size > maxBytes) return { ok: false, error: `文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB，无法打开` };

    const buffer = fs.readFileSync(target);
    if (buffer.subarray(0, 8192).includes(0)) return { ok: false, error: '暂不支持编辑二进制文件' };
    return {
      ok: true,
      file: {
        path: target,
        name: path.basename(target),
        content: buffer.toString('utf8'),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      },
    };
  } catch (error) {
    return { ok: false, error: error.message || '文件读取失败' };
  }
}

function writeMarkdownDocument(filePath, content, options = {}) {
  if (typeof content !== 'string') return { ok: false, error: '文件内容无效' };
  const normalized = normalizeDocumentPath(filePath);
  if (!normalized.ok) return normalized;
  if (!isMarkdownFile(normalized.value)) return { ok: false, error: '仅支持 .md / .markdown / .mdx 文件' };
  if (Buffer.byteLength(content, 'utf8') > MAX_DOCUMENT_BYTES) return { ok: false, error: '文件超过 2MB，无法保存' };

  try {
    if (!fs.existsSync(normalized.value)) return { ok: false, error: '文件不存在' };
    const target = fs.realpathSync(normalized.value);
    const stat = fs.statSync(target);
    if (!stat.isFile()) return { ok: false, error: '目标不是文件' };

    const expectedMtimeMs = Number(options.expectedMtimeMs);
    if (!options.force && Number.isFinite(expectedMtimeMs) && Math.abs(stat.mtimeMs - expectedMtimeMs) > 1) {
      return { ok: false, code: 'STALE', error: '文件已在其他应用中被修改，继续保存会覆盖那些改动' };
    }

    fs.writeFileSync(target, content, 'utf8');
    const next = fs.statSync(target);
    return { ok: true, path: target, size: next.size, mtimeMs: next.mtimeMs };
  } catch (error) {
    return { ok: false, error: error.message || '文件保存失败' };
  }
}

// 双击 .md 启动应用时，macOS 走 open-file 事件，Windows/Linux 走命令行参数。
// 只认「绝对路径 + Markdown 扩展名 + 文件真实存在」，避免把 Electron 自身参数当成文档。
function findMarkdownFilesInArgv(argv = [], options = {}) {
  const exists = typeof options.exists === 'function' ? options.exists : (candidate) => fs.existsSync(candidate);
  const result = [];
  for (const arg of Array.isArray(argv) ? argv : []) {
    if (typeof arg !== 'string') continue;
    const normalized = normalizeDocumentPath(arg);
    if (!normalized.ok || !isMarkdownFile(normalized.value)) continue;
    if (!exists(normalized.value)) continue;
    if (!result.includes(normalized.value)) result.push(normalized.value);
  }
  return result;
}

module.exports = {
  MARKDOWN_EXTENSIONS,
  MAX_DOCUMENT_BYTES,
  findMarkdownFilesInArgv,
  isMarkdownFile,
  readMarkdownDocument,
  writeMarkdownDocument,
};
