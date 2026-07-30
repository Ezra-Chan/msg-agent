'use strict';
// JoySpace 建档：走 webcli(浏览器登录态)，不碰 jd-sso 缓存。
//   webcli joyspace upload <file.md>  →  .md 转富文本协作文档，本地图片自动上传 CDN 替换路径
//   输出(-f yaml)含 url: https://joyspace.jd.com/pages/<id>
// 失败抛错，由上层 screenshot.archiveShots 统一降级(不阻断主流程)。

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

// webcli 可执行文件：优先 volta 垫片，回退 PATH。
const WEBCLI = (() => {
  const volta = path.join(os.homedir(), '.volta', 'bin', 'webcli');
  try { if (fs.existsSync(volta)) return volta; } catch (_) {}
  return 'webcli';
})();

// execFile 数组传参(不拼 shell,防注入)，失败/超时 reject。
function runWebcli(args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
    const child = execFile(WEBCLI, args, { env: process.env, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return done(reject, new Error(`webcli 失败: ${(stderr || err.message || '').toString().slice(0, 200)}`));
      done(resolve, stdout || '');
    });
    const hard = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} done(reject, new Error('webcli 超时')); }, timeoutMs + 3000);
    hard.unref && hard.unref();
  });
}

// 建 markdown 文档，返回 { pageId, link }。图片用本地绝对路径写进 markdown，webcli 上传时自动传 CDN。
async function createDoc({ title, markdown }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-doc-'));
  const mdFile = path.join(dir, 'doc.md');
  try {
    fs.writeFileSync(mdFile, markdown || '', 'utf8');
    const args = ['joyspace', 'upload', mdFile, '--window', 'background', '-f', 'yaml'];
    if (title) args.push('--title', String(title).slice(0, 60));
    const out = await runWebcli(args);
    const m = out.match(/https:\/\/joyspace\.jd\.com\/pages\/([A-Za-z0-9_-]+)/);
    if (!m) throw new Error(`JoySpace 建档失败: 未从 webcli 输出解析到文档链接`);
    return { pageId: m[1], link: m[0] };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}

module.exports = { createDoc };
