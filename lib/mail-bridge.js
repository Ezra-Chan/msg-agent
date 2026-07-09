'use strict';
// 邮件桥接：手机发邮件 → 电脑轮询未读 → 白名单+口令校验 → processMessage(只读) → 回信。
// 复用 jdmail CLI(pipx 安装，OWA 登录态)。安全基线：发件人白名单 + 口令 + 强制只读。
//
// 配置(config.json 的 mailBridge)：
//   { enabled, whitelist:[邮箱...], secret:'#agent', intervalSec:60, allowWrite:false }
// 未配置或 enabled=false 则不启动。

const { execFile } = require('child_process');
const path = require('path');
const os = require('os');

// jdmail 可执行路径：pipx 装在 ~/.local/bin
const JDMAIL = path.join(os.homedir(), '.local', 'bin', 'jdmail');

// 调 jdmail --json，返回解析后的对象 { ok, result?, error?, next? }
function jdmail(args, timeoutMs = 60000) {
  return new Promise((resolve) => {
    execFile(JDMAIL, ['--json', ...args], { timeout: timeoutMs, env: process.env, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      try { resolve(JSON.parse(String(stdout || '').trim())); }
      catch (e) { resolve({ ok: false, error: (err && err.message) || 'jdmail 输出解析失败' }); }
    });
  });
}

// 登录态检查
async function checkReady() {
  const r = await jdmail(['doctor']);
  return !!(r && r.ok && r.ready);
}

// 组装回信正文：状态头 + 结果
function buildReply(r, STATUS_TEXT) {
  const proj = r.decision ? (r.decision.projectId || (r.decision.scaffold ? '新建应用' : '-')) : '-';
  const status = (STATUS_TEXT && STATUS_TEXT[r.status]) || r.status || '';
  const head = `【msg-agent】${status} · 项目：${proj}${r.decision && r.decision.isWrite ? ' · 写操作' : ' · 只读'}`;
  const body = r.result || r.reason || '(无输出)';
  return `${head}\n\n${body}`;
}

// 启动邮件桥接。deps: { processMessage, audit, STATUS_TEXT, log, getConfig }
function startMailBridge(deps) {
  const { processMessage, audit, STATUS_TEXT, log = console.log, getConfig } = deps;
  const cfg = (getConfig && getConfig().mailBridge) || {};
  if (!cfg.enabled) return null;

  const whitelist = (cfg.whitelist || []).map((s) => String(s).toLowerCase().trim()).filter(Boolean);
  const secret = cfg.secret || '#agent';
  const intervalSec = Math.max(20, Number(cfg.intervalSec) || 60);
  const allowWrite = !!cfg.allowWrite;   // 默认 false，邮件渠道强制只读更安全
  const seen = new Set();                // 已处理 message_id，进程内幂等

  log(`📧 邮件桥接启动：白名单 ${whitelist.length} 人，口令 "${secret}"，每 ${intervalSec}s 轮询，${allowWrite ? '含写操作' : '只读'}`);

  async function poll() {
    try {
      const ready = await checkReady();
      if (!ready) { log('📧 jdmail 未登录，跳过本轮(需在 Chrome 登录 mail.jd.com 后 jdmail login)'); return; }

      const listed = await jdmail(['list', '--unread', '--limit', '10']);
      if (!listed || !listed.ok) return;
      const mails = (listed.result && (listed.result.messages || listed.result.items || listed.result)) || [];
      const arr = Array.isArray(mails) ? mails : [];

      for (const m of arr) {
        const id = m.id || m.message_id;
        if (!id || seen.has(id)) continue;
        const from = String(m.from_email || '').toLowerCase().trim();

        // 安全闸门1：发件人白名单
        if (whitelist.length && !whitelist.includes(from)) {
          seen.add(id); await jdmail(['mark-read', id]); continue;
        }

        // 读正文
        const readRes = await jdmail(['read', id]);
        const body = (readRes && readRes.ok && readRes.result && readRes.result.body) || '';
        const firstLine = body.split('\n')[0] || '';

        // 安全闸门2：口令校验(正文含口令才处理)
        if (secret && body.indexOf(secret) === -1) {
          seen.add(id); await jdmail(['mark-read', id]); continue;
        }

        // 剥掉口令，得到任务文本
        const task = body.replace(secret, '').trim();
        if (!task) { seen.add(id); await jdmail(['mark-read', id]); continue; }

        seen.add(id);
        log(`📨 邮件任务(from ${from}): "${task.slice(0, 40)}${task.length > 40 ? '…' : ''}"`);
        audit('mail_received', { source: 'mail', from, message: task, messageId: id });

        // 处理(强制只读，除非显式开 allowWrite)
        let r;
        try {
          r = await processMessage(task, { source: 'mail', execute: true, allowWrite });
        } catch (e) {
          r = { status: 'dispatch_error', reason: e.message, decision: null };
        }

        // 回信 + 标记已读
        try {
          await jdmail(['reply', id, '--body', buildReply(r, STATUS_TEXT), '--confirm']);
          log(`   ↩️ 已回信 (${(STATUS_TEXT && STATUS_TEXT[r.status]) || r.status})`);
        } catch (e) { log(`   ⚠️ 回信失败: ${e.message}`); }
        await jdmail(['mark-read', id]);
      }
    } catch (e) { log(`📧 邮件轮询出错: ${e.message}`); }
  }

  poll();
  const timer = setInterval(poll, intervalSec * 1000);
  return { stop: () => clearInterval(timer) };
}

module.exports = { startMailBridge, jdmail, checkReady };
