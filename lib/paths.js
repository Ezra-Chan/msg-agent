'use strict';
const path = require('path');
const fs = require('fs');

// 统一解析「可写数据目录」。
// - 打包成 .app 后：app/main.js 会设 MSG_AGENT_DATA 指向用户数据目录(可写)
// - 命令行(CLI/watch)：未设该 env，回退到项目根目录(与原行为一致)
const PROJECT_ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.MSG_AGENT_DATA || PROJECT_ROOT;

// 只读资源(代码/注册表/脚本)始终在项目/包内
const CODE_ROOT = PROJECT_ROOT;

function dataPath(...segs) {
  const p = path.join(DATA_DIR, ...segs);
  return p;
}
function codePath(...segs) {
  return path.join(CODE_ROOT, ...segs);
}
// 确保可写目录存在
function ensureDir(p) {
  try { if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true }); } catch (e) {}
  return p;
}

module.exports = { dataPath, codePath, ensureDir, DATA_DIR, CODE_ROOT, PROJECT_ROOT };
