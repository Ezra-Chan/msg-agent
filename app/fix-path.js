'use strict';
const { execSync } = require('child_process');
const os = require('os');

// Electron 从 Finder/Dock 启动时不继承登录 shell 的 PATH，导致 spawn
// claude/codegraph/o2/git 等找不到。这里用登录 shell 抓真实 PATH 注入 process.env。
// 从终端 `npm start` 启动时 PATH 已正常，此函数是幂等的补强。
function fixPath() {
  // 已经能找到 claude 就无需修复（终端启动的情况）
  try {
    execSync('command -v claude', { stdio: 'ignore', env: process.env });
    return { fixed: false, path: process.env.PATH };
  } catch (e) { /* 找不到，继续修复 */ }

  const shell = process.env.SHELL || '/bin/zsh';
  try {
    // 用交互式登录 shell 打印 PATH（会加载 .zshrc/.zprofile 等）
    const out = execSync(`${shell} -ilc 'printf "%s" "$PATH"'`, {
      encoding: 'utf8',
      timeout: 5000,
    }).trim();
    if (out) {
      process.env.PATH = out;
      return { fixed: true, path: out };
    }
  } catch (e) { /* 交互式失败，退回常见路径兜底 */ }

  // 兜底：拼上常见的用户级 bin 目录
  const home = os.homedir();
  const extra = [
    `${home}/.local/bin`,
    `${home}/.volta/bin`,
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ];
  const merged = [...new Set((process.env.PATH || '').split(':').concat(extra))].filter(Boolean);
  process.env.PATH = merged.join(':');
  return { fixed: true, path: process.env.PATH, fallback: true };
}

module.exports = { fixPath };
