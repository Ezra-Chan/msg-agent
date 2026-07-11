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
const fs = require('fs');
const { dataPath } = require('./paths');

// jdmail 可执行路径：pipx 装在 ~/.local/bin
const JDMAIL = path.join(os.homedir(), '.local', 'bin', 'jdmail');

// 邮件会话续接:记录最近活跃的邮件会话 id(持久化,重启不丢)。
// 用户"回复"邮件(标题带 Re:/答复:)时免口令续接到它,符合"空标题+直接回复"的习惯。
const THREADS_FILE = dataPath('mail-threads.json');
function loadLastConv() {
  try { const d = JSON.parse(fs.readFileSync(THREADS_FILE, 'utf8')); return d && d.lastConvId ? d : {}; } catch (e) { return {}; }
}
function saveLastConv(convId) {
  try { fs.writeFileSync(THREADS_FILE, JSON.stringify({ lastConvId: convId, ts: 0 }, null, 2)); } catch (e) {}
}
// 是不是一封"回复"(标题带 答复:/Re:/回复: 前缀)
function isReplySubject(subj) {
  return /^\s*(答复|回复|re|fw|fwd|转发)\s*[:：]/i.test(String(subj || ''));
}
// 是不是 agent 自己发出的回信(正文以【msg-agent】开头),用于防自触发
function isAgentReply(body) {
  return /^\s*【msg-agent】/.test(String(body || ''));
}
// 从正文里剥掉引用原文 + 邮件签名噪音,取用户真正的指令。
// 处理两类:
//  回复引用:  正文 \n\n____下划线分割线____\n发件人 X\n发送时间 X\n主题 X\n\n【msg-agent】...
//  签名尾巴:  末尾单独一行 erp(如 chenxin559)
// signature: 发件人 erp,用于剥掉末尾签名行
function cleanMailBody(body, secret, signature) {
  let t = String(body || '').replace(/\r\n/g, '\n');
  // 1) 截断到引用块前:命中任一引用标志就砍掉后面
  const marks = [
    /\n\s*_{5,}/,                              // Outlook 下划线分割线 ________
    /\n\s*-{2,}\s*原始邮件\s*-{2,}/,
    /\n\s*-{2,}\s*Original Message\s*-{2,}/i,
    /\n\s*发件人[ :：]/,                        // "发件人 陈鑫"(空格)或"发件人:"
    /\n\s*From[ :：]/i,
    /\n\s*在.*(写道|wrote)\s*[:：]/i,
    /【msg-agent】/,                            // 引用到 agent 回信
    /\n\s*>{1,}/,
  ];
  let cut = t.length;
  for (const re of marks) { const mm = t.match(re); if (mm && mm.index < cut) cut = mm.index; }
  t = t.slice(0, cut);
  // 2) 剥口令
  if (secret) t = t.split(secret).join('');
  // 3) 剥末尾签名行(单独一行的 erp,大小写不敏感)
  if (signature) {
    const sig = String(signature).trim().toLowerCase();
    t = t.split('\n').filter((line) => line.trim().toLowerCase() !== sig).join('\n');
  }
  return t.trim();
}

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

// markdown → 邮件纯文本:jdmail 只支持纯文本正文,去掉标记符号但保留可读结构(换行/列表/序号)。
function mdToPlain(md) {
  let t = String(md || '');
  // 代码块:去掉```围栏,保留里面内容
  t = t.replace(/```[\w-]*\n?([\s\S]*?)```/g, (_, code) => code.replace(/\n$/, ''));
  // 行内代码去反引号
  t = t.replace(/`([^`]+)`/g, '$1');
  // 图片 ![alt](url) → alt;链接 [text](url) → text(url)
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  t = t.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1（$2）');
  // 标题 #### xx → xx(前面空行分隔)
  t = t.replace(/^#{1,6}\s+(.*)$/gm, '$1');
  // 无序列表 - / * / + → ·
  t = t.replace(/^\s*[-*+]\s+/gm, '· ');
  // 引用 > xx → xx
  t = t.replace(/^\s*>\s?/gm, '');
  // 加粗/斜体标记去掉
  t = t.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1').replace(/__([^_]+)__/g, '$1');
  // 分隔线 --- / *** → 一行短横
  t = t.replace(/^\s*([-*_]){3,}\s*$/gm, '————————');
  // 表格竖线简化(| a | b | → a  b)
  t = t.replace(/^\s*\|(.+)\|\s*$/gm, (_, row) => row.split('|').map((c) => c.trim()).filter(Boolean).join('  '));
  t = t.replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, '');   // 表格分隔行删掉
  // 收敛多余空行
  t = t.replace(/\n{3,}/g, '\n\n');
  return t.trim();
}

// 组装回信正文：状态头 + 结果(markdown 转纯文本，邮件里更清爽)
function buildReply(r, STATUS_TEXT) {
  const proj = r.decision ? (r.decision.projectId || (r.decision.scaffold ? '新建应用' : '-')) : '-';
  const status = (STATUS_TEXT && STATUS_TEXT[r.status]) || r.status || '';
  const head = `【msg-agent】${status} · 项目：${proj}${r.decision && r.decision.isWrite ? ' · 写操作' : ' · 只读'}`;
  // 需拍板:把问题+选项列清楚,并提示"直接回复邮件说选哪个"(回复免口令续接)
  if (r.status === 'needs_input' && Array.isArray(r.questions) && r.questions.length) {
    const qs = r.questions.map((q, i) => {
      const text = typeof q === 'string' ? q : (q.text || '');
      const opts = (q && Array.isArray(q.options)) ? q.options : [];
      const optLines = opts.map((o) => {
        const label = typeof o === 'string' ? o : (o.label || '');
        const rec = (o && o.recommended) ? '（推荐）' : '';
        const desc = (o && o.desc) ? ` —— ${o.desc}` : '';
        return `    · ${label}${rec}${desc}`;
      }).join('\n');
      const num = r.questions.length > 1 ? `${i + 1}. ` : '';
      return `${num}${text}${optLines ? '\n' + optLines : ''}`;
    }).join('\n\n');
    return `${head}\n\n需要你拍板才能继续：\n\n${qs}\n\n——— 直接回复本邮件，说出你的选择即可（无需带口令）。`;
  }
  const raw = r.result || r.reason || '(无输出)';
  const body = mdToPlain(raw);
  const docLine = r.docLink ? `\n\n🖼 效果预览：${r.docLink}` : '';
  return `${head}\n\n${body}${docLine}`;
}

// 创建邮件桥接控制器。deps: { handleMessage, STATUS_TEXT, log, getConfig, audit }
// 返回 { start, stop, isRunning }，由 main.js 按 mode(off/on/auto)+锁屏态决定启停。
function startMailBridge(deps) {
  const { handleMessage, audit, STATUS_TEXT, log = console.log, getConfig, onOffline } = deps;
  const seen = new Set();                // 已处理 message_id，进程内幂等
  let timer = null;
  let polling = false;   // 防重入:一次 poll 未跑完(长任务执行中)不启动下一次,避免重复处理同一封
  let offlineNotified = false;   // 掉线通知只发一次,恢复后重置,避免刷屏
  // 每轮实时读配置(start 时可能配置已变),poll 内用闭包变量
  let whitelist = [], secret = '#agent', allowWrite = false;

  async function poll() {
    if (polling) return;
    polling = true;
    try {
      const ready = await checkReady();
      if (!ready) {
        log('📧 jdmail 未登录，跳过本轮(需在 Chrome 登录 mail.jd.com 后 jdmail login)');
        if (!offlineNotified) { offlineNotified = true; try { if (onOffline) onOffline(); } catch (e) {} }
        return;
      }
      offlineNotified = false;   // 已登录,重置(下次掉线可再提醒)

      const listed = await jdmail(['list', '--unread', '--limit', '10']);
      if (!listed || !listed.ok) return;
      const mails = (listed.result && (listed.result.messages || listed.result.items || listed.result)) || [];
      const arr = Array.isArray(mails) ? mails : [];

      for (const m of arr) {
        const id = m.id || m.message_id;
        if (!id || seen.has(id)) continue;
        const from = String(m.from_email || '').toLowerCase().trim();
        const subj = String(m.subject || '');
        const isReply = isReplySubject(subj);
        log(`📬 收到未读: from=${from} subj="${subj.slice(0,30)}" reply=${isReply} id=${id}`);

        // 安全闸门1：发件人白名单
        if (whitelist.length && !whitelist.includes(from)) {
          log(`   ↪︎ 跳过:发件人 ${from} 不在白名单`);
          seen.add(id); await jdmail(['mark-read', id]); continue;
        }

        // 读正文
        const readRes = await jdmail(['read', id]);
        const body = (readRes && readRes.ok && readRes.result && readRes.result.body) || '';

        // 防自触发:agent 自己发出的回信(正文以【msg-agent】开头)一律跳过
        if (isAgentReply(body)) {
          log(`   ↪︎ 跳过:这是 agent 自己的回信(防自触发)`);
          seen.add(id); await jdmail(['mark-read', id]); continue;
        }

        // 取出任务文本 + 决定是否续接。erp(from 邮箱前缀)作为签名剥掉。
        const erp = from.split('@')[0] || '';
        let task, followConvId = null;
        if (isReply) {
          // 用户回复:免口令,续接最近的邮件会话。清理引用原文/签名,取新指令。
          const lastConv = loadLastConv();
          followConvId = lastConv.lastConvId || null;
          task = cleanMailBody(body, secret, erp);
          if (!task) { log(`   ↪︎ 跳过:回复正文为空`); seen.add(id); await jdmail(['mark-read', id]); continue; }
          if (!followConvId) log(`   ⚠️ 回复但无最近会话可续接,当新任务处理`);
        } else {
          // 非回复(新任务):必须含口令
          if (secret && body.indexOf(secret) === -1) {
            log(`   ↪︎ 跳过:新任务正文未含口令"${secret}"`);
            seen.add(id); await jdmail(['mark-read', id]); continue;
          }
          task = cleanMailBody(body, secret, erp);
          if (!task) { log(`   ↪︎ 跳过:清理后任务为空`); seen.add(id); await jdmail(['mark-read', id]); continue; }
        }

        seen.add(id);
        log(`📨 邮件任务(from ${from})${followConvId ? ' [续接 ' + followConvId + ']' : ' [新会话]'}: "${task.slice(0, 40)}${task.length > 40 ? '…' : ''}"`);
        audit('mail_received', { source: 'mail', from, message: task, messageId: id, followConvId });

        // 处理(强制只读，除非显式开 allowWrite)。走 handleMessage → 存会话+进收件箱列表(带 📧 标记)
        let r;
        try {
          r = await handleMessage(task, 'mail', followConvId, [], { execute: true, allowWrite });
        } catch (e) {
          r = { status: 'dispatch_error', reason: e.message, decision: null };
        }
        // 更新"最近邮件会话":下次回复续接到它
        try { if (r && r.convId) saveLastConv(r.convId); } catch (e) {}

        // 回信 + 标记已读。回信失败若因登录失效 → 触发 onOffline(自动打开网页重登)
        try {
          const rep = await jdmail(['reply', id, '--body', buildReply(r, STATUS_TEXT), '--confirm']);
          if (rep && rep.ok === false && isAuthErr(rep.error)) {
            log(`   ⚠️ 回信失败:登录失效,触发重登`);
            if (!offlineNotified) { offlineNotified = true; try { if (onOffline) onOffline(); } catch (e) {} }
          } else {
            log(`   ↩️ 已回信 (${(STATUS_TEXT && STATUS_TEXT[r.status]) || r.status})`);
          }
        } catch (e) { log(`   ⚠️ 回信失败: ${e.message}`); }
        await jdmail(['mark-read', id]);
      }
    } catch (e) { log(`📧 邮件轮询出错: ${e.message}`); }
    finally { polling = false; }
  }
  // jdmail 错误是否为"登录失效"(token/session 过期、未登录)
  function isAuthErr(err) {
    return /未登录|登录|过期|session|expired|401|403|unauthor|auth/i.test(String(err || ''));
  }

  function start() {
    if (timer) return;   // 已在跑
    const cfg = (getConfig && getConfig().mailBridge) || {};
    whitelist = (cfg.whitelist || []).map((s) => String(s).toLowerCase().trim()).filter(Boolean);
    secret = cfg.secret || '#agent';
    allowWrite = !!cfg.allowWrite;
    const intervalSec = Math.max(20, Number(cfg.intervalSec) || 60);
    log(`📧 邮件桥接启动：白名单 ${whitelist.length} 人，口令 "${secret}"，每 ${intervalSec}s 轮询，${allowWrite ? '含写操作' : '只读'}`);
    poll();
    timer = setInterval(poll, intervalSec * 1000);
  }
  function stop() {
    if (!timer) return;
    clearInterval(timer); timer = null;
    log('📧 邮件桥接已停止');
  }
  function isRunning() { return !!timer; }

  return { start, stop, isRunning };
}

module.exports = { startMailBridge, jdmail, checkReady };
