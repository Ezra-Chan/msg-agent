#!/usr/bin/env node
'use strict';
// 监听 inbox/ 文件夹：有新消息文件投递进来就自动路由处理。
// 作为通用消息投递层——任何渠道(手动/脚本/未来的咚咚桥接)只要往 inbox/ 写文件即可。
//
// 用法:
//   node watch.js                 # 只路由不执行(最安全，默认)
//   node watch.js --execute       # 执行只读任务；写操作默认跳过交人工
//   node watch.js --execute --allow-write   # 无人值守也执行写操作(慎用)
//
// 消息文件：inbox/ 下任意 .txt/.md 文件，文件内容即消息正文。
// 处理后移动到 inbox/processed/，并在 logs/ 留审计。

const fs = require('fs');
const path = require('path');
const { processMessage } = require('./lib/pipeline');
const { audit } = require('./lib/logger');
const { notifyResult } = require('./lib/notify');
const { createScheduler } = require('./lib/scheduler');

const INBOX = path.join(__dirname, 'inbox');
const PROCESSED = path.join(INBOX, 'processed');
const LOCK = path.join(__dirname, '.watch.lock');
const VALID_EXT = new Set(['.txt', '.md', '.message']);

// 单实例锁：避免误启动多个监听导致重复处理。用 'wx' 原子创建。
function acquireLock() {
  try {
    // 已存在锁 → 检查持有进程是否存活
    if (fs.existsSync(LOCK)) {
      const pid = parseInt(fs.readFileSync(LOCK, 'utf8').trim(), 10);
      let alive = false;
      try { process.kill(pid, 0); alive = true; } catch (e) { alive = false; }
      if (alive) {
        console.error(`已有 watch 在运行(PID ${pid})。若确认已退出，删除 ${LOCK} 后重试。`);
        process.exit(1);
      }
      fs.unlinkSync(LOCK); // 陈旧锁，清理
    }
    // 原子创建：若两个进程竞争，只有一个成功
    fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' });
    const clean = () => { try { const p = fs.readFileSync(LOCK, 'utf8').trim(); if (p === String(process.pid)) fs.unlinkSync(LOCK); } catch (e) {} };
    process.on('exit', clean);
    process.on('SIGINT', () => { clean(); process.exit(0); });
    process.on('SIGTERM', () => { clean(); process.exit(0); });
  } catch (e) {
    if (e.code === 'EEXIST') { console.error(`已有 watch 在运行。若确认已退出，删除 ${LOCK} 后重试。`); process.exit(1); }
    // 其他错误降级运行
  }
}

const args = process.argv.slice(2);
const EXECUTE = args.includes('--execute') || args.includes('-e');
const ALLOW_WRITE = args.includes('--allow-write');
// 并发上限：--concurrent N，默认 3
const ci = args.indexOf('--concurrent');
const MAX_CONCURRENT = (ci >= 0 && args[ci + 1]) ? Math.max(1, parseInt(args[ci + 1], 10) || 3) : 3;

const scheduler = createScheduler({ maxConcurrent: MAX_CONCURRENT });

const processing = new Set();   // 正在处理的文件，防重复
const done = new Set();         // 已处理过的文件名，防 watch 重复触发

function ts() { return new Date().toLocaleTimeString('zh-CN'); }
function log(...a) { console.log(`[${ts()}]`, ...a); }

const STATUS_TEXT = {
  routed_only: '已路由(未执行)',
  no_match: '未匹配项目',
  low_confidence: '置信度过低,跳过',
  scaffold: '识别为新建应用(未执行)',
  skipped_write: '写操作已跳过(交人工)',
  needs_input: '🙋 需要你拍板',
  executed: '已执行✓',
  route_error: '路由失败',
  dispatch_error: '执行失败',
};

async function handleFile(fname) {
  const full = path.join(INBOX, fname);
  if (processing.has(fname) || done.has(fname)) return;
  const ext = path.extname(fname).toLowerCase();
  if (!VALID_EXT.has(ext)) return;

  processing.add(fname);
  try {
    // 稍等，确保文件写完整(避免读到写一半的内容)
    await new Promise((r) => setTimeout(r, 300));
    let message;
    try { message = fs.readFileSync(full, 'utf8').trim(); }
    catch (e) { return; }  // 文件可能已被移走
    if (!message) { log(`跳过空文件: ${fname}`); moveToProcessed(fname, 'empty'); done.add(fname); return; }

    log(`📨 收到: ${fname} → "${message.slice(0, 40)}${message.length > 40 ? '…' : ''}"`);
    audit('inbox_received', { source: 'inbox', file: fname, message });

    const r = await processMessage(message, {
      execute: EXECUTE,
      allowWrite: ALLOW_WRITE,
      source: 'inbox',
      scheduler,
      onWorkspace: (dir, isBackup) => {
        if (isBackup) log(`   🔀 ${fname}: 主目录忙，分流到 backup 副本`);
      },
    });

    const proj = r.decision ? (r.decision.projectId || (r.decision.scaffold ? '新建应用' : '-')) : '-';
    const bak = r.isBackup ? ' [backup]' : '';
    log(`   → ${STATUS_TEXT[r.status] || r.status} | 项目: ${proj}${bak}${r.file ? ' | 归档: ' + path.basename(r.file) : ''}`);
    if (r.reason && (r.status === 'route_error' || r.status === 'dispatch_error')) log(`   ⚠️ ${r.reason}`);

    // 结果回传：发桌面通知(点击可打开归档)
    try { await notifyResult(r, message); } catch (e) { /* 通知失败不阻断 */ }

    moveToProcessed(fname, r.status);
    done.add(fname);
  } finally {
    processing.delete(fname);
  }
}

function moveToProcessed(fname, status) {
  try {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const dest = path.join(PROCESSED, `${stamp}_${status}_${fname}`);
    fs.renameSync(path.join(INBOX, fname), dest);
  } catch (e) { /* 已移走或不存在 */ }
}

// 启动时先处理 inbox 里已有的文件
function scanExisting() {
  let files;
  try { files = fs.readdirSync(INBOX); } catch (e) { return; }
  for (const f of files) {
    if (VALID_EXT.has(path.extname(f).toLowerCase())) handleFile(f);
  }
}

// 先抢锁（在任何输出之前），确保单实例
acquireLock();

log(`msg-agent 监听启动`);
log(`  投递箱: ${INBOX}`);
log(`  模式: ${EXECUTE ? (ALLOW_WRITE ? '执行(含写操作,无人值守)' : '执行(仅只读,写操作交人工)') : '只路由不执行'}`);
log(`  并发: 最多 ${MAX_CONCURRENT} 个任务，同项目忙时自动用 backup 副本`);
log(`  用法: 往 inbox/ 丢 .txt/.md 文件即可。Ctrl+C 退出。`);

scanExisting();

// fs.watch 监听新文件(可能重复触发，靠 done/processing 去重)
fs.watch(INBOX, (event, fname) => {
  if (!fname) return;
  if (fname === 'processed') return;
  // rename 事件通常表示新增/删除；change 表示内容变动
  const full = path.join(INBOX, fname);
  if (fs.existsSync(full) && fs.statSync(full).isFile()) {
    handleFile(fname);
  }
});
