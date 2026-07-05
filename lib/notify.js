'use strict';
const { execFile } = require('child_process');
const path = require('path');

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

// 根据 processMessage 的结果构造并发送通知
// r: processMessage 返回值；message: 原始消息
function notifyResult(r, message) {
  const msgShort = String(message).slice(0, 50);
  const statusMap = {
    executed: '✅ 已完成',
    routed_only: '📋 已路由(未执行)',
    scaffold: '🆕 新建应用(待执行)',
    no_match: '❓ 未匹配项目',
    low_confidence: '⚠️ 置信度低,跳过',
    skipped_write: '⏸️ 写操作待确认',
    needs_input: '🙋 需要你拍板',
    route_error: '❌ 路由失败',
    dispatch_error: '❌ 执行失败',
  };
  const d = r.decision || {};
  const proj = d.projectId || (d.scaffold ? '新建应用' : '未知');
  const status = statusMap[r.status] || r.status;
  // needs_input 时，通知正文直接显示要你定的问题
  const body = (r.status === 'needs_input' && Array.isArray(r.questions) && r.questions.length)
    ? r.questions.join('；')
    : (r.reason || (d.taskDescription ? d.taskDescription.slice(0, 80) : msgShort));

  return notify({
    title: `${status} · ${proj}`,
    subtitle: msgShort,
    message: body,
    openFile: r.file || null,   // 有归档就点击打开
  });
}

module.exports = { notify, notifyResult };
