'use strict';
const fs = require('fs');
const path = require('path');
const { dataPath, ensureDir } = require('./paths');

// 项目级持久化记忆：集中存在 msg-agent 的 memory/ 下，每个项目一个 md 文件。
// 记录跨任务的项目知识(接口约定、坑、待办等)，subAgent 干活前自动读、可追加。

const MEM_DIR = dataPath('memory');

function memFile(projectId) {
  // projectId 已是安全的 kebab/字母数字，直接用
  const safe = String(projectId).replace(/[^a-zA-Z0-9_.-]/g, '_');
  return path.join(MEM_DIR, `${safe}.md`);
}

// 读取某项目的记忆(不存在返回空串)
function readMemory(projectId) {
  if (!projectId) return '';
  try { return fs.readFileSync(memFile(projectId), 'utf8').trim(); }
  catch (e) { return ''; }
}

// 追加一条记忆(带时间戳前缀)。ts 由调用方传入(避免脚本环境 Date 限制)
function appendMemory(projectId, note, ts) {
  if (!projectId || !note) return null;
  ensureDir(MEM_DIR);
  const f = memFile(projectId);
  const header = fs.existsSync(f) ? '' : `# ${projectId} 项目记忆\n\n`;
  const stamp = ts || new Date().toISOString().slice(0, 10);
  fs.appendFileSync(f, `${header}- (${stamp}) ${note.trim()}\n`);
  return f;
}

module.exports = { readMemory, appendMemory, memFile, MEM_DIR };
