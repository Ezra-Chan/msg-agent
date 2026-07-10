'use strict';
// 术语纠正:whisper 转写结果的后处理。
// 1) 繁→简(whisper small 倾向输出繁体);
// 2) 拼音近似纠错:whisper 把项目名听错成同音词(游客→有客),用拼音匹配纠回项目库真实名;
// 3) 自定义纠正词精确替换。

const path = require('path');
const fs = require('fs');
let pinyinFn = null;
try { pinyinFn = require('pinyin-pro').pinyin; } catch (_) { /* 没装则跳过拼音纠错 */ }

// 繁→简:用 opencc-js 全量转换(whisper small 倾向输出繁体)。懒加载,失败则原样返回。
let _t2sConv = null;
function t2s(text) {
  const s = String(text || '');
  if (!s) return s;
  try {
    if (!_t2sConv) { const OpenCC = require('opencc-js'); _t2sConv = OpenCC.Converter({ from: 'twp', to: 'cn' }); }
    return _t2sConv(s);
  } catch (_) { return s; }
}

// 取一个词的无调拼音(空格连接),失败返回 null
function py(word) {
  if (!pinyinFn) return null;
  try { return pinyinFn(word, { toneType: 'none', type: 'array' }).join(' '); } catch (_) { return null; }
}

// 从 projects.json 收集"标准中文词库"(各项目 alias 里 ≥2 字的中文词),建拼音→标准词索引。
// 缓存,避免每次转写都读文件。
let _dictCache = null;
function buildDict() {
  if (_dictCache) return _dictCache;
  const map = new Map();   // 拼音 → 标准词(优先短词,避免长句误纠)
  try {
    // 优先可写副本,回落仓库原件
    let raw = null;
    const candidates = [
      path.join(process.env.MSG_AGENT_DATA || '', 'projects.json'),
      path.join(__dirname, '..', 'projects.json'),
    ].filter(Boolean);
    for (const p of candidates) { try { raw = JSON.parse(fs.readFileSync(p, 'utf8')); break; } catch (_) {} }
    const arr = Array.isArray(raw) ? raw : (raw && raw.projects) || [];
    for (const proj of arr) {
      const aliases = [].concat(proj.alias || [], proj.keywords || [], proj.name || []);
      for (const a of aliases) {
        const w = String(a || '').trim();
        // 只收纯中文、2-4 字的词(项目名/术语),英文别名/长句不进拼音表
        if (/^[一-龥]{2,4}$/.test(w)) {
          const k = py(w);
          if (k && !map.has(k)) map.set(k, w);
        }
      }
    }
  } catch (_) {}
  _dictCache = map;
  return map;
}

// 拼音近似纠错:滑窗扫描文本,片段拼音命中标准词但字不同则替换
function pinyinCorrect(text) {
  if (!pinyinFn) return text;
  const dict = buildDict();
  if (!dict.size) return text;
  let t = text;
  // 从长到短匹配(4→2字),避免短词抢先
  for (let len = 4; len >= 2; len--) {
    let i = 0;
    let out = '';
    while (i < t.length) {
      const seg = t.slice(i, i + len);
      if (/^[一-龥]+$/.test(seg) && seg.length === len) {
        const k = py(seg);
        const std = k && dict.get(k);
        if (std && std !== seg) { out += std; i += len; continue; }
      }
      out += t[i]; i += 1;
    }
    t = out;
  }
  return t;
}

// whisper 对静音/噪音的常见幻觉输出(字幕组尾注、B站/油管口头语等),整句命中则视为无效
const HALLUCINATIONS = [
  /字幕(制作|by|君|组|志愿者)/i, /謝謝觀看|谢谢观看/, /請點贊|请点赞|點贊訂閱|点赞订阅/,
  /訂閱|订阅频道|關注/, /下期再見|下期再见|我们下期见/, /MING\s*PAO/i, /^by\s/i,
  /^[（(].*(字幕|制作|翻译|校对).*[）)]$/,
];

// 判断是否是幻觉输出(去标点后极短 或 命中已知幻觉模式)
function isHallucination(text) {
  const t = String(text || '').trim();
  const bare = t.replace(/[\s（）()【】\[\].,。，!！?？…、:：]/g, '');
  if (bare.length <= 1) return true;
  return HALLUCINATIONS.some((re) => re.test(t));
}

// 主入口:繁转简 → 拼音近似纠错 → 自定义词替换。幻觉输出返回空串。
function correct(text, corrections) {
  let t = t2s(text);
  if (isHallucination(t)) return '';
  t = pinyinCorrect(t);
  const rules = Array.isArray(corrections) ? corrections : [];
  for (const r of rules) {
    if (r && r.from && r.to) { try { t = t.split(r.from).join(r.to); } catch (_) {} }
  }
  return t.trim();
}

// 项目变更后清缓存(设置面板改项目时可调)
function resetDict() { _dictCache = null; }

module.exports = { correct, t2s, pinyinCorrect, resetDict };
