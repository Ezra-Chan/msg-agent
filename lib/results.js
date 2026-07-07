'use strict';
const fs = require('fs');
const path = require('path');
const { dataPath } = require('./paths');

const OUT_DIR = dataPath('outputs');

// 把消息压成安全的文件名片段
function slugify(msg, maxLen = 30) {
  const cleaned = String(msg)
    .replace(/[\/\\:*?"<>|\n\r\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .replace(/\s/g, '_');
  return cleaned || 'task';
}

// 时间戳片段：2026-07-04_15-52-05
function stamp(date) {
  const iso = date.toISOString();
  return iso.slice(0, 10) + '_' + iso.slice(11, 19).replace(/:/g, '-');
}

// HTML 转义
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// 极简 Markdown → HTML（够用即可：标题/表格/代码块/列表/粗体/行内码）
function mdToHtml(md) {
  const lines = String(md || '').split('\n');
  const out = [];
  let i = 0;
  let inUl = false;
  const closeUl = () => { if (inUl) { out.push('</ul>'); inUl = false; } };

  while (i < lines.length) {
    let line = lines[i];

    // 代码块 ```
    if (/^```/.test(line)) {
      closeUl();
      const lang = line.replace(/^```/, '').trim();
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++; // 跳过结尾 ```
      out.push(`<pre><code data-lang="${esc(lang)}">${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }

    // 表格：当前行含 | 且下一行是分隔行 |---|
    if (/\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      closeUl();
      const parseRow = (r) => r.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
      const headers = parseRow(line);
      i += 2; // 跳过表头和分隔行
      const rows = [];
      while (i < lines.length && /\|/.test(lines[i]) && lines[i].trim()) { rows.push(parseRow(lines[i])); i++; }
      let t = '<table><thead><tr>' + headers.map((h) => `<th>${inline(h)}</th>`).join('') + '</tr></thead><tbody>';
      for (const r of rows) t += '<tr>' + r.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>';
      t += '</tbody></table>';
      out.push(t);
      continue;
    }

    // 标题
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { closeUl(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i++; continue; }

    // 引用
    if (/^>\s?/.test(line)) { closeUl(); out.push(`<blockquote>${inline(line.replace(/^>\s?/, ''))}</blockquote>`); i++; continue; }

    // 无序列表
    if (/^[-*]\s+/.test(line)) {
      if (!inUl) { out.push('<ul>'); inUl = true; }
      out.push(`<li>${inline(line.replace(/^[-*]\s+/, ''))}</li>`);
      i++; continue;
    }

    // 分隔线
    if (/^---+$/.test(line.trim())) { closeUl(); out.push('<hr>'); i++; continue; }

    // 空行
    if (!line.trim()) { closeUl(); i++; continue; }

    // 普通段落
    closeUl();
    out.push(`<p>${inline(line)}</p>`);
    i++;
  }
  closeUl();
  return out.join('\n');
}

// 行内：粗体、行内码（先转义再替换标记）
function inline(s) {
  let t = esc(s);
  t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return t;
}

const STYLE = `
:root{color-scheme:light dark}
body{max-width:860px;margin:2rem auto;padding:0 1.2rem;font:16px/1.7 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#1a1a1a;background:#fff}
@media(prefers-color-scheme:dark){body{color:#e0e0e0;background:#1a1a1a}}
h1{font-size:1.7rem;border-bottom:2px solid #e0672310;padding-bottom:.4rem}
h2{font-size:1.3rem;margin-top:1.8rem;color:#c0392b}
@media(prefers-color-scheme:dark){h2{color:#ff7a5c}}
.meta{background:#f6f6f6;border-radius:8px;padding:.8rem 1rem;font-size:.85rem;color:#555;margin:1rem 0}
@media(prefers-color-scheme:dark){.meta{background:#262626;color:#aaa}}
.meta span{display:inline-block;margin-right:1.2rem}
.badge{display:inline-block;padding:.1rem .5rem;border-radius:4px;font-size:.8rem;font-weight:600}
.badge.read{background:#2e7d3220;color:#2e7d32}
.badge.write{background:#e6572220;color:#e65722}
table{border-collapse:collapse;width:100%;margin:1rem 0;font-size:.92rem}
th,td{border:1px solid #ddd;padding:.5rem .7rem;text-align:left}
@media(prefers-color-scheme:dark){th,td{border-color:#444}}
th{background:#f0f0f0}
@media(prefers-color-scheme:dark){th{background:#333}}
pre{background:#f6f8fa;border-radius:6px;padding:1rem;overflow-x:auto;font-size:.88rem}
@media(prefers-color-scheme:dark){pre{background:#0d1117}}
code{font-family:"SF Mono",Monaco,Consolas,monospace;font-size:.9em}
p code,li code,td code{background:#e0672315;padding:.1rem .35rem;border-radius:3px}
blockquote{border-left:3px solid #e06723;margin:1rem 0;padding:.3rem 1rem;color:#666;background:#e0672308}
@media(prefers-color-scheme:dark){blockquote{color:#aaa}}
hr{border:none;border-top:1px solid #ddd;margin:1.5rem 0}
footer{margin-top:2rem;padding-top:1rem;border-top:1px solid #ddd;font-size:.8rem;color:#999}
`;

// 把一次任务的完整结果存成 HTML，返回文件绝对路径
// info: { message, decision, result, permissionMode, sessionId, hasCodegraph, prepSteps }
function saveResult(info, date) {
  const now = date || new Date();
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

  const d = info.decision || {};
  const proj = d.projectId || 'unknown';
  const fname = `${stamp(now)}_${proj}_${slugify(info.message)}.html`;
  const fpath = path.join(OUT_DIR, fname);

  const prep = (info.prepSteps && info.prepSteps.length)
    ? '<h2>执行前准备</h2><ul>' + info.prepSteps.map((s) => `<li>${esc(s)}</li>`).join('') + '</ul>'
    : '';

  const metaRow = [
    `<span>项目 <b>${esc(proj)}</b></span>`,
    `<span>类型 ${esc(d.taskType || '')}</span>`,
    `<span class="badge ${d.isWrite ? 'write' : 'read'}">${d.isWrite ? '写操作' : '只读'}</span>`,
    d.targetBranch ? `<span>分支 ${esc(d.targetBranch)}</span>` : '',
    info.hasCodegraph ? '<span>codegraph ✓</span>' : '',
  ].filter(Boolean).join('');

  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(info.message)}</title>
<style>${STYLE}</style></head>
<body>
<h1>${esc(info.message)}</h1>
<div class="meta">${metaRow}<br><span>时间 ${esc(now.toLocaleString('zh-CN'))}</span><span>session ${esc(info.sessionId || 'n/a')}</span></div>
${prep}
<h2>执行结果</h2>
${mdToHtml(info.result)}
<footer>由 msg-agent 自动执行并归档 · ${esc(d.project ? d.project.path : '')}</footer>
</body></html>`;

  fs.writeFileSync(fpath, html);
  return fpath;
}

// 清理归档：删除超过 maxAgeDays 天、或超出 maxCount 个(保留最新的)的 .html 归档。
// 两个上限都生效(谁先命中删谁)。启动时调用一次即可。返回删除的文件数。
function cleanupOutputs({ maxAgeDays = 30, maxCount = 500 } = {}) {
  let removed = 0;
  try {
    if (!fs.existsSync(OUT_DIR)) return 0;
    const now = Date.now();
    const cutoff = now - maxAgeDays * 24 * 60 * 60 * 1000;
    const files = fs.readdirSync(OUT_DIR)
      .filter((f) => f.endsWith('.html'))
      .map((f) => {
        const fp = path.join(OUT_DIR, f);
        let mtime = 0;
        try { mtime = fs.statSync(fp).mtimeMs; } catch (e) {}
        return { fp, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);   // 新→旧

    files.forEach((item, idx) => {
      const tooOld = item.mtime && item.mtime < cutoff;
      const overCount = idx >= maxCount;
      if (tooOld || overCount) {
        try { fs.unlinkSync(item.fp); removed++; } catch (e) {}
      }
    });
  } catch (e) {}
  return removed;
}

module.exports = { saveResult, cleanupOutputs, OUT_DIR };
