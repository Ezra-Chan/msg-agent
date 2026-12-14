'use strict';

const { execFile } = require('child_process');

const TASK_RESULT_STATUS = Object.freeze({
  EXECUTED: 'executed',
  NEEDS_INPUT: 'needs_input',
  ROUTE_ERROR: 'route_error',
  DISPATCH_ERROR: 'dispatch_error',
});
const NOTIFIABLE_TASK_STATUSES = new Set(Object.values(TASK_RESULT_STATUS));

function notify(info = {}, options = {}) {
  const { title = 'msg-agent', subtitle = '', message = '' } = info;
  const NotificationClass = options.Notification;

  if (NotificationClass) {
    try {
      if (typeof NotificationClass.isSupported !== 'function' || NotificationClass.isSupported()) {
        const notification = new NotificationClass({ title, subtitle, body: message || ' ', silent: options.sound === false });
        if (typeof options.onClick === 'function') notification.on('click', options.onClick);
        notification.show();
        return Promise.resolve(true);
      }
    } catch (_) {}
  }

  return new Promise((resolve) => {
    const args = ['-title', title, '-message', message || ' ', '-group', 'msg-agent'];
    if (options.sound !== false) args.push('-sound', 'default');
    if (subtitle) args.push('-subtitle', subtitle);
    execFile('terminal-notifier', args, (error) => {
      if (!error) return resolve(true);
      const script = `display notification ${JSON.stringify(message)} with title ${JSON.stringify(title)}${subtitle ? ` subtitle ${JSON.stringify(subtitle)}` : ''}${options.sound === false ? '' : ' sound name "default"'}`;
      execFile('osascript', ['-e', script], (fallbackError) => resolve(!fallbackError));
    });
  });
}

// 通知里不能出现 [object Object]：待拍板问题是 {text, options} 对象，其余对象退化为 JSON 文本
function summaryText(value) {
  if (Array.isArray(value)) return value.map(summaryText).filter(Boolean).join('；');
  if (value && typeof value === 'object') return summaryText(value.text || value.question || '') || JSON.stringify(value);
  return value == null ? '' : String(value);
}

function buildTaskNotification(result, message) {
  if (!result || !NOTIFIABLE_TASK_STATUSES.has(result.status)) return null;

  const task = String(message || '').replace(/\s+/g, ' ').trim().slice(0, 80) || '未提供任务内容';
  const statusMap = {
    [TASK_RESULT_STATUS.EXECUTED]: '✅ 已完成',
    [TASK_RESULT_STATUS.NEEDS_INPUT]: '🙋 需要你拍板',
    [TASK_RESULT_STATUS.ROUTE_ERROR]: '❌ 路由失败',
    [TASK_RESULT_STATUS.DISPATCH_ERROR]: '❌ 执行失败',
  };
  const decision = result.decision || {};
  const project = decision.projectId || (decision.scaffold ? '新建应用' : '未知');
  const status = statusMap[result.status] || result.status;
  const asked = result.status === TASK_RESULT_STATUS.NEEDS_INPUT ? summaryText(result.questions) : '';
  const summary = asked || summaryText(result.result || result.reason) || '任务已结束';

  return {
    title: `msg-agent · ${status}`,
    subtitle: `项目：${project}`,
    message: `任务：${task}\n结果：${summary.replace(/\s+/g, ' ').trim().slice(0, 160)}`,
  };
}

function notifyResult(result, message, options) {
  const notification = buildTaskNotification(result, message);
  return notification ? notify(notification, { ...options, sound: result.status === TASK_RESULT_STATUS.EXECUTED && options?.sound !== false }) : Promise.resolve(false);
}

module.exports = { notify, notifyResult, buildTaskNotification, TASK_RESULT_STATUS, NOTIFIABLE_TASK_STATUSES };
