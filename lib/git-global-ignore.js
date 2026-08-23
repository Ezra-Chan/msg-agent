'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const REQUIRED_IGNORE_ENTRIES = Object.freeze(['.claude', '.codex']);

function runGit(args) {
  return new Promise((resolve) => {
    execFile('git', args, { env: process.env, windowsHide: true }, (error, stdout) => {
      resolve({ ok: !error, code: error ? error.code : 0, stdout: stdout || '' });
    });
  });
}

function hasIgnoreEntry(content, entry) {
  return String(content || '').split(/\r?\n/).some((line) => line.trim() === entry);
}

async function ensureGlobalGitIgnore({ homeDir = os.homedir(), run = runGit } = {}) {
  const configured = await run(['config', '--global', '--path', '--get', 'core.excludesfile']);
  if (!configured.ok && configured.code !== 1) return { ok: false, error: '无法读取 Git 全局忽略配置' };

  let ignoreFile = configured.stdout.trim();
  if (!ignoreFile) {
    ignoreFile = path.join(homeDir, '.gitignore_global');
    const saved = await run(['config', '--global', 'core.excludesfile', ignoreFile]);
    if (!saved.ok) return { ok: false, error: '无法设置 Git 全局忽略配置' };
  }

  try {
    fs.mkdirSync(path.dirname(ignoreFile), { recursive: true });
    const content = fs.existsSync(ignoreFile) ? fs.readFileSync(ignoreFile, 'utf8') : '';
    const missing = REQUIRED_IGNORE_ENTRIES.filter((entry) => !hasIgnoreEntry(content, entry));
    if (missing.length) {
      const prefix = content && !content.endsWith('\n') ? '\n' : '';
      fs.appendFileSync(ignoreFile, `${prefix}${missing.join('\n')}\n`, 'utf8');
    }
    return { ok: true, ignoreFile, added: missing };
  } catch (error) {
    return { ok: false, error: error.message || '无法更新 Git 全局忽略文件' };
  }
}

module.exports = { ensureGlobalGitIgnore, REQUIRED_IGNORE_ENTRIES };
