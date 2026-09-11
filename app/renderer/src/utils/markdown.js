// markdown → html 渲染工具(从 renderer.js 原样抽取)。
// 所有函数都先整体转义再解析，防 XSS；React 侧用 dangerouslySetInnerHTML 消费。
const EXPLICIT_LOCAL_PATH_PATTERN = /^(?:~[\\/]|\/|[A-Za-z]:[\\/]|\.{1,2}[\\/])[^`\n]+$/;
const RELATIVE_LOCAL_PATH_PATTERN = /^(?:[^/\\\s`]+[\\/])+[^/\\\s`]+(?::\d+(?::\d+)?)?$/;
const LOCAL_PATH_IN_TEXT_PATTERN = /(^|[\s（(，,：:])((?:~[\\/]|[A-Za-z]:[\\/]|\/)?(?:[\w.@()+-]+[\\/])+[\w.@()+-]+(?:\.[A-Za-z0-9_-]+)?(?::\d+(?::\d+)?)?)(?=$|[\s）)，,。；;：:])/g;

export function isLocalPath(value) {
  const text = String(value || '').trim();
  if (!text || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text) || /^\d+[\\/]\d+$/.test(text)) return false;
  return EXPLICIT_LOCAL_PATH_PATTERN.test(text) || RELATIVE_LOCAL_PATH_PATTERN.test(text);
}

export function enhanceMarkdownLocalPaths(text) {
  let inFence = false;
  return String(text || '').split('\n').map((line) => {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      return line;
    }
    if (inFence || !line.trim()) return line;
    return line.split(/(`[^`]*`)/g).map((part, index) => (
      index % 2 ? part : part.replace(LOCAL_PATH_IN_TEXT_PATTERN, (match, prefix, filePath) => `${prefix}\`${filePath}\``)
    )).join('');
  }).join('\n');
}

function inlineCode(tag, value) {
  const pathClass = isLocalPath(value) ? ' local-path-candidate' : '';
  return `<${tag} class="inline-code${pathClass}">${value}</${tag}>`;
}

const BARE_URL_PATTERN = /\b(?:https?|ftp):\/\/[^\s<]+/gi;
const TRAILING_URL_PUNCTUATION = /[.,;!?，。；！？：）】]$/;

function linkifyBareUrls(html) {
  let insideAnchor = false;
  let insideCode = false;
  return String(html).split(/(<[^>]+>)/g).map((part) => {
    if (part.startsWith('<')) {
      if (/^<a\b/i.test(part)) insideAnchor = true;
      else if (/^<\/a\b/i.test(part)) insideAnchor = false;
      else if (/^<code\b/i.test(part)) insideCode = true;
      else if (/^<\/code\b/i.test(part)) insideCode = false;
      return part;
    }
    if (insideAnchor || insideCode) return part;
    return part.replace(BARE_URL_PATTERN, (match) => {
      let url = match;
      let trailing = '';
      while (TRAILING_URL_PUNCTUATION.test(url)) {
        trailing = url.slice(-1) + trailing;
        url = url.slice(0, -1);
      }
      return `<a href="${url}" class="md-link" data-href="${url}">${url}</a>${trailing}`;
    });
  }).join('');
}

// 极简 markdown → html(粗体/行内码/换行)，用于标题、chip 等短文本
export function mdInline(s) {
  const esc = String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc.replace(/`([^`]+)`/g, (_match, value) => inlineCode('span', value))
            .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
}

// 行内 markdown：在已转义文本上处理 行内码/粗体/斜体/删除线/链接
export function mdInlineRich(escaped) {
  const html = escaped
    .replace(/`([^`]+)`/g, (_match, value) => inlineCode('code', value))
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|ftp:\/\/|mailto:|tel:|\/|\.)[^)\s]+)\)/g, '<a href="$2" class="md-link" data-href="$2">$1</a>');
  return linkifyBareUrls(html);
}

// 完整 markdown -> html。先整体转义(防 XSS)，再解析块级结构。
export function mdBlock(src) {
  const esc = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = String(src == null ? '' : src).replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  const listStack = [];
  function closeLists(toIndent) {
    while (listStack.length && listStack[listStack.length - 1].indent >= toIndent) {
      out.push('</' + listStack.pop().type + '>');
    }
  }
  function closeAllLists() { while (listStack.length) out.push('</' + listStack.pop().type + '>'); }

  while (i < lines.length) {
    let line = lines[i];
    const fence = line.match(/^\s*```(\w*)\s*$/);
    if (fence) {
      closeAllLists();
      const buf = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++;
      const language = String(fence[1] || '').toLowerCase();
      if (language === 'mermaid') out.push('<div class="md-mermaid mermaid">' + esc(buf.join('\n')) + '</div>');
      else out.push('<pre class="md-pre"><code>' + esc(buf.join('\n')) + '</code></pre>');
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      closeAllLists();
      const parseRow = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const headers = parseRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(parseRow(lines[i])); i++; }
      let t = '<table class="md-table"><thead><tr>';
      for (const hh of headers) t += '<th>' + mdInlineRich(esc(hh)) + '</th>';
      t += '</tr></thead><tbody>';
      for (const row of rows) {
        t += '<tr>';
        for (let c = 0; c < headers.length; c++) t += '<td>' + mdInlineRich(esc(row[c] || '')) + '</td>';
        t += '</tr>';
      }
      t += '</tbody></table>';
      out.push(t);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      closeAllLists();
      const lv = h[1].length;
      out.push('<h' + lv + ' class="md-h md-h' + lv + '">' + mdInlineRich(esc(h[2])) + '</h' + lv + '>');
      i++;
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      closeAllLists();
      out.push('<hr class="md-hr">');
      i++;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      closeAllLists();
      const buf = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
      out.push('<blockquote class="md-quote">' + mdInlineRich(esc(buf.join(' '))) + '</blockquote>');
      continue;
    }
    const li = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (li) {
      const indent = li[1].length;
      const type = /\d+\./.test(li[2]) ? 'ol' : 'ul';
      closeLists(indent + 1);
      const top = listStack[listStack.length - 1];
      if (!top || top.indent < indent || top.type !== type) {
        if (top && top.indent === indent && top.type !== type) out.push('</' + listStack.pop().type + '>');
        out.push('<' + type + ' class="md-list">');
        listStack.push({ type, indent });
      }
      out.push('<li>' + mdInlineRich(esc(li[3])) + '</li>');
      i++;
      continue;
    }
    if (/^\s*$/.test(line)) { closeAllLists(); i++; continue; }
    closeAllLists();
    const buf = [line];
    i++;
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^\s*(#{1,6}\s|[-*+]\s|\d+\.\s|>|```|\|)/.test(lines[i]) && !/^\s*([-*_])\1{2,}\s*$/.test(lines[i])) {
      buf.push(lines[i]); i++;
    }
    out.push('<p class="md-p">' + mdInlineRich(esc(buf.join('\n'))).replace(/\n/g, '<br>') + '</p>');
  }
  closeAllLists();
  return out.join('');
}
