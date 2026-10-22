'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { DATA_DIR } = require('./paths');

const CACHE_CATEGORY = Object.freeze({
  DOCUMENTS: 'documents',
  SCREENSHOTS: 'screenshots',
  TEMPORARY: 'temporary',
  LOGS: 'logs',
  LEGACY_RESULTS: 'legacy-results',
  BROWSER: 'browser',
});
const BROWSER_CACHE_PATHS = Object.freeze(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache']);
const TEMP_DIRECTORY_PATTERNS = Object.freeze([/^msg-doc-/, /^msg-agent-update-/, /^msgagent-rec-\d+\.(?:wav|out\.json)$/]);

function documentCacheDir(dataDir = DATA_DIR) {
  const directory = path.join(dataDir, 'cache', 'joyspace');
  for (const target of [path.join(dataDir, 'cache'), directory]) {
    if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw new Error('文档缓存目录不能是符号链接');
  }
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}

async function inspectFiles(target, files = [], errors = []) {
  try {
    const stat = await fs.promises.lstat(target);
    if (stat.isSymbolicLink()) return files;
    if (stat.isDirectory()) {
      for (const name of await fs.promises.readdir(target)) await inspectFiles(path.join(target, name), files, errors);
    } else if (stat.isFile()) {
      files.push({ path: target, bytes: stat.size });
    }
  } catch (error) {
    if (error.code !== 'ENOENT') errors.push(`${target}: ${error.message}`);
  }
  return files;
}

async function hasSymlink(target) {
  let current = path.resolve(target);
  while (current !== path.dirname(current)) {
    try {
      if ((await fs.promises.lstat(current)).isSymbolicLink()) return true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    current = path.dirname(current);
  }
  return false;
}

function toolCommands(value) {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.flatMap(toolCommands);
  return Object.entries(value).flatMap(([key, item]) => {
    if (key === 'cmd' || key === 'command') return typeof item === 'string' ? [item] : Array.isArray(item) ? [item.join(' ')] : [];
    return item && typeof item === 'object' ? toolCommands(item) : [];
  });
}

function exportedPaths(command, tempRoots) {
  if (/^\s*(?:rg|sed|cat|node)\b/.test(command)) return [];
  const pattern = /\bwebcli\b[^\n;]*?\s+joyspace\s+export\s+(?:https?:\/\/\S+|[A-Za-z0-9_-]{8,})[^\n;]*?--output(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g;
  return [...command.matchAll(pattern)].map((match) => match[1] || match[2] || match[3]).filter((target) => (
    path.isAbsolute(target) && path.extname(target) === '.md' && !/[$`<>*]/.test(target)
    && tempRoots.some((root) => path.resolve(target).startsWith(`${root}${path.sep}`))
  ));
}

async function legacyDocumentPaths(dataDirs, home, tempRoots) {
  const sessionIds = new Set();
  const targets = new Set();
  for (const dataDir of dataDirs) {
    const directory = path.join(dataDir, 'conversations');
    const entries = await fs.promises.readdir(directory).catch(() => []);
    for (const name of entries.filter((entry) => entry.endsWith('.json'))) {
      if (await hasSymlink(path.join(directory, name))) continue;
      let conversation;
      try { conversation = JSON.parse(await fs.promises.readFile(path.join(directory, name), 'utf8')); } catch (_) { continue; }
      for (const source of [conversation, conversation.activeTask, ...Object.values(conversation.projectSessions || {}), ...(conversation.messages || [])]) {
        if (source?.sessionId) sessionIds.add(String(source.sessionId));
      }
      for (const message of conversation.messages || []) {
        for (const stage of message.stages || []) {
          const label = stage.detail?.label;
          if (stage.stage === 'activity' && typeof label === 'string' && label.startsWith('执行 ')) {
            for (const target of exportedPaths(label.slice(3), tempRoots)) targets.add(target);
          }
        }
      }
    }
  }
  if (!sessionIds.size) return [...targets];
  const roots = ['.codex/sessions', '.codex/archived_sessions', '.joycode/sessions', '.joycode/archived_sessions', '.claude/projects'];
  async function visit(directory) {
    const entries = await fs.promises.readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const target = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await visit(target);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl') && [...sessionIds].some((id) => entry.name.includes(id))) {
        const input = fs.createReadStream(target);
        const lines = readline.createInterface({ input, crlfDelay: Infinity });
        try {
          for await (const line of lines) {
            if (!line.includes('export')) continue;
            let row;
            try { row = JSON.parse(line); } catch (_) { continue; }
            const calls = row.type === 'response_item' && row.payload?.type === 'function_call'
              ? [row.payload] : Array.isArray(row.message?.content) ? row.message.content.filter((item) => item.type === 'tool_use') : [];
            for (const call of calls) {
              let args = call.input;
              try { if (!args) args = JSON.parse(call.arguments); } catch (_) { continue; }
              for (const command of toolCommands(args)) {
                for (const exported of exportedPaths(command, tempRoots)) targets.add(exported);
              }
            }
          }
        } finally {
          lines.close();
          input.destroy();
        }
      }
    }
  }
  for (const root of roots) {
    const directory = path.join(home, root);
    if (!(await hasSymlink(directory))) await visit(directory);
  }
  return [...targets];
}

function createCacheManager({ dataDir = DATA_DIR, userDataDir = dataDir, home = os.homedir(), tempDirs = [os.tmpdir(), process.platform === 'win32' ? os.tmpdir() : '/tmp'], browserSessions = () => [], isBusy = () => false } = {}) {
  const canonicalRoot = (directory) => {
    try { return fs.realpathSync(directory); } catch (_) { return path.resolve(directory); }
  };
  const dataDirs = [...new Set([dataDir, userDataDir].map(canonicalRoot))];
  home = canonicalRoot(home);
  let clearing = false;

  async function categories() {
    const tempRoots = [...new Set(await Promise.all(tempDirs.map((directory) => fs.promises.realpath(directory).catch(() => path.resolve(directory)))))];
    const tempAliases = await Promise.all(tempDirs.map(async (directory) => ({ alias: path.resolve(directory), root: await fs.promises.realpath(directory).catch(() => path.resolve(directory)) })));
    const legacyDocs = (await legacyDocumentPaths(dataDirs, home, [...new Set([...tempRoots, ...tempAliases.map((item) => item.alias)])])).map((target) => {
      const match = tempAliases.find((item) => target.startsWith(`${item.alias}${path.sep}`));
      return match ? path.join(match.root, path.relative(match.alias, target)) : target;
    });
    const temporary = [];
    const screenshots = [];
    for (const root of tempRoots) {
      const entries = await fs.promises.readdir(root).catch(() => []);
      screenshots.push(path.join(root, 'msg-agent-browser-screenshots'));
      temporary.push(path.join(root, 'msg-agent-clipboard'));
      temporary.push(...entries.filter((name) => TEMP_DIRECTORY_PATTERNS.some((pattern) => pattern.test(name))).map((name) => path.join(root, name)));
    }
    const sessions = browserSessions();
    return [
      { id: CACHE_CATEGORY.DOCUMENTS, label: '文档读取缓存', description: 'JoySpace 导出文件及本产品历史会话可确认的临时 Markdown；清理后需重新导出。', paths: [...dataDirs.map((directory) => path.join(directory, 'cache', 'joyspace')), ...legacyDocs] },
      { id: CACHE_CATEGORY.SCREENSHOTS, label: '临时截图', description: 'Agent 浏览器截图和电脑操作截图；清理后历史结果中的本地截图将无法打开。会话文字不受影响。', paths: [...screenshots, ...dataDirs.map((directory) => path.join(directory, 'cache', 'computer-use'))] },
      { id: CACHE_CATEGORY.TEMPORARY, label: '运行临时文件', description: '剪贴板临时副本、录音、更新解包与旧上传临时文件；不含已保存附件。', paths: temporary },
      { id: CACHE_CATEGORY.LOGS, label: '运行日志', description: '审计和运行日志；清理后无法通过这些日志排查旧问题，不删除会话记录。', paths: dataDirs.map((directory) => path.join(directory, 'logs')) },
      { id: CACHE_CATEGORY.LEGACY_RESULTS, label: '旧版结果文件', description: '旧版本生成的 HTML 结果；归档功能已移除，清理不影响会话中的文字结果。', paths: dataDirs.map((directory) => path.join(directory, 'outputs')) },
      { id: CACHE_CATEGORY.BROWSER, label: '浏览器缓存', description: '网页资源和代码缓存；下次访问重新加载，不清除 Cookie、登录态、书签或浏览记录。', paths: sessions.flatMap((browserSession) => {
        const storagePath = browserSession.getStoragePath();
        const directory = storagePath ? canonicalRoot(storagePath) : null;
        return directory ? BROWSER_CACHE_PATHS.map((name) => path.join(directory, name)) : [];
      }) },
    ];
  }

  async function inventory() {
    const result = [];
    for (const category of await categories()) {
      const files = [];
      const errors = [];
      const paths = [...new Set(await Promise.all(category.paths.map(async (target) => {
        if (await hasSymlink(target)) return null;
        return path.resolve(target);
      })))].filter(Boolean);
      for (const target of paths) await inspectFiles(target, files, errors);
      const uniqueFiles = [...new Map(files.map((file) => [file.path, file])).values()];
      result.push({ ...category, paths, files: uniqueFiles, count: uniqueFiles.length, bytes: uniqueFiles.reduce((total, file) => total + file.bytes, 0), errors });
    }
    return result;
  }

  function summary(items) {
    return { categories: items.map(({ files, ...item }) => item), totalBytes: items.reduce((total, item) => total + item.bytes, 0), busy: isBusy() || clearing };
  }

  async function scan() { return summary(await inventory()); }

  async function clear(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => !Object.values(CACHE_CATEGORY).includes(id))) throw new Error('请选择有效的缓存分类');
    if (clearing || isBusy()) throw new Error('任务或安装正在运行，请完成后再清理缓存');
    clearing = true;
    const errors = [];
    let releasedBytes = 0;
    try {
      const items = (await inventory()).filter((item) => ids.includes(item.id));
      for (const item of items) {
        errors.push(...item.errors);
        if (isBusy()) {
          errors.push('任务或安装已开始，停止清理缓存');
          break;
        }
        if (item.id === CACHE_CATEGORY.BROWSER) {
          for (const browserSession of browserSessions()) {
            try {
              await browserSession.clearCache();
              await browserSession.clearCodeCaches({});
              await browserSession.clearStorageData({ storages: ['shadercache'] });
            } catch (error) { errors.push(`${item.label}: ${error.message}`); }
          }
          const remaining = [];
          for (const target of item.paths) {
            if (!(await hasSymlink(target))) await inspectFiles(target, remaining, errors);
          }
          releasedBytes += Math.max(0, item.bytes - remaining.reduce((total, file) => total + file.bytes, 0));
          continue;
        }
        for (const file of item.files) {
          try {
            if (isBusy()) throw new Error('任务已开始，停止清理缓存');
            if (await hasSymlink(file.path)) continue;
            const stat = await fs.promises.lstat(file.path);
            if (!stat.isFile()) continue;
            await fs.promises.unlink(file.path);
            releasedBytes += stat.size;
          } catch (error) {
            if (error.code !== 'ENOENT') errors.push(`${file.path}: ${error.message}`);
            if (isBusy()) break;
          }
        }
      }
      return { ok: errors.length === 0, releasedBytes, errors };
    } finally { clearing = false; }
  }

  return { scan, clear };
}

module.exports = { CACHE_CATEGORY, BROWSER_CACHE_PATHS, documentCacheDir, createCacheManager, exportedPaths };
