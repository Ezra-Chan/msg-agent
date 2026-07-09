'use strict';
const fs = require('fs');
const { dataPath } = require('../lib/paths');

const CONFIG_PATH = dataPath('config.json');

// 默认配置（开关）
const DEFAULTS = {
  execMode: 'dryRun',      // dryRun(只路由) | readonly(执行只读,写操作交人工) | full(含写操作)
  concurrent: 3,           // 并发任务上限
  inboxWatch: false,       // 是否内置 inbox 文件夹监听
  notify: true,            // 完成后是否发桌面通知
  bypass: false,           // subAgent 写任务是否用 bypassPermissions(全权限,跳过所有拦截,慎用)
  theme: 'auto',           // 外观主题：light(浅) | dark(深) | auto(跟随系统)
  defaultModel: '',        // 全局默认模型(空=claude CLI 默认)；会话可单独覆盖
  sourceDir: '',           // 源码目录(git 仓库)，空=默认 ~/msg-agent；用于自检更新
  outputsRetainDays: 30,   // 归档保留天数(超过则清理)
  outputsMaxCount: 500,    // 归档最多保留个数(超过则清理最旧的)
  mailBridge: {            // 邮件桥接：手机发邮件→电脑处理→回信。用 jdmail(需先登录)
    enabled: false,        // 总开关
    whitelist: [],         // 发件人白名单(只处理这些邮箱发来的)
    secret: '#agent',      // 正文口令(含它才处理)
    intervalSec: 60,       // 轮询间隔秒
    allowWrite: false,     // 邮件渠道是否允许写操作(默认只读，更安全)
  },
};

function loadConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch (e) {
    return { ...DEFAULTS };
  }
}

function saveConfig(cfg) {
  const merged = { ...DEFAULTS, ...cfg };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2) + '\n');
  return merged;
}

// 把 execMode 开关翻译成 processMessage 的 execute/allowWrite 参数
function modeToExecOpts(execMode) {
  switch (execMode) {
    case 'full':     return { execute: true, allowWrite: true };
    case 'readonly': return { execute: true, allowWrite: false };
    case 'dryRun':
    default:         return { execute: false, allowWrite: false };
  }
}

module.exports = { loadConfig, saveConfig, modeToExecOpts, DEFAULTS, CONFIG_PATH };
