'use strict';
const { execFile } = require('child_process');
const path = require('path');

const TASK_RESULT_STATUS = Object.freeze({
  EXECUTED: 'executed',
  NEEDS_INPUT: 'needs_input',
  ROUTE_ERROR: 'route_error',
  DISPATCH_ERROR: 'dispatch_error',
});
const NOTIFIABLE_TASK_STATUSES = new Set(Object.values(TASK_RESULT_STATUS));

// 发一条 macOS 桌面通知。点击可打开归档文件(若提供)。
// 优先用 terminal-notifier(可点击/带声音)，回退到 osascript。
// info: { title, subtitle, message, openFile }
function notify(info = {}) {
  const { title = 'msg-agent', subtitle = '', message = '', openFile = null } = info;

  return new Promise((resolve) => {
    // 优先 terminal-notifier
    const args = ['-title', title, '-message', message || ' ', '-sound', 'default', '-group', 'msg-agent'];
    if (subtitle) args.push('-subtitle', subtitle);
    if (openFile) {
      // 用 open 命令打开文件，避开中文路径的 URI 编码问题
      args.push('-execute', `open ${JSON.stringify(openFile)}`);
    }
    execFile('terminal-notifier', args, (err) => {
      if (!err) return resolve(true);
      // 回退：osascript(不可点击打开文件，仅提示)
      const script = `display notification ${JSON.stringify(message)} with title ${JSON.stringify(title)}${subtitle ? ' subtitle ' + JSON.stringify(subtitle) : ''} sound name "default"`;
      execFile('osascript', ['-e', script], (err2) => resolve(!err2));
    });
  });
}

// 根据 processMessage 的结果构造通知
// r: processMessage 返回值；message: 原始消息
function buildTaskNotification(r, message) {
  if (!r || !NOTIFIABLE_TASK_STATUSES.has(r.status)) return null;

  const task = String(message || '').replace(/\s+/g, ' ').trim().slice(0, 80) || '未提供任务内容';
  const statusMap = {
    [TASK_RESULT_STATUS.EXECUTED]: '✅ 已完成',
    [TASK_RESULT_STATUS.NEEDS_INPUT]: '🙋 需要你拍板',
    [TASK_RESULT_STATUS.ROUTE_ERROR]: '❌ 路由失败',
    [TASK_RESULT_STATUS.DISPATCH_ERROR]: '❌ 执行失败',
  };
  const d = r.decision || {};
  const proj = d.projectId || (d.scaffold ? '新建应用' : '未知');
  const status = statusMap[r.status] || r.status;
  // needs_input 时，通知正文直接显示要你定的问题
  const result = (r.status === TASK_RESULT_STATUS.NEEDS_INPUT && Array.isArray(r.questions) && r.questions.length)
    ? r.questions.join('；')
    : (r.result || r.reason || '任务已处理完成');

  return {
    title: `msg-agent · ${status}`,
    subtitle: `项目：${proj}`,
    message: `任务：${task}\n结果：${String(result).replace(/\s+/g, ' ').trim().slice(0, 160)}`,
    openFile: r.file || null,   // 有归档就点击打开
  };
}

function notifyResult(r, message) {
  const notification = buildTaskNotification(r, message);
  if (!notification) return Promise.resolve(false);
  return notify(notification);
}

module.exports = { notify, notifyResult, buildTaskNotification, TASK_RESULT_STATUS, NOTIFIABLE_TASK_STATUSES };
