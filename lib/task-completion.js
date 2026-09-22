'use strict';

const CONTROL_MARKER_RE = /\[\[(?:NEEDS_INPUT|MEMORY|SCREENSHOT):/i;
const COMPLETION_SIGNAL_RE = /(?:已(?:完成|修复|定位|确认|检查|核对|审查|验证|更新|修改)|完成了|测试通过|构建通过|无需|不需要|结果(?:是|如下)|发现(?:了|问题)|done|completed|fixed|verified|no changes? (?:are )?needed)/i;
const CHINESE_PREAMBLE_RE = /^(?:好的[，,。!！\s]*)?(?:我(?:(?:会|将)(?:先)?|先|来|现在|这就|准备)|接下来(?:我)?(?:会|将|先)?|先(?:从)?)[^，。！？\n]{0,32}?(?:检查|确认|核对|审查|查看|定位|排查|分析|读取|搜索|梳理|了解|复现|验证|调查|追踪|检查一下|看一下)/;
const ENGLISH_PREAMBLE_RE = /^(?:okay[,!\s]*)?(?:i(?:'ll|’ll| will| am going to)|let me|next,?\s+i(?:'ll|’ll| will)|first,?\s+i(?:'ll|’ll| will))\s+(?:first\s+)?(?:check|inspect|review|trace|investigate|analyze|read|search|verify|reproduce|look\s+at)/i;

function looksLikeActionPreamble(text) {
  const value = String(text || '').trim();
  if (!value || value.length > 240 || CONTROL_MARKER_RE.test(value)) return false;
  if (value.split(/\n/).filter(Boolean).length > 3 || /(^|\n)\s*(?:[-*]|\d+[.)])\s+/.test(value)) return false;
  if (COMPLETION_SIGNAL_RE.test(value)) return false;
  const sentences = value.split(/[。！？!?；;\n]+|\.(?:\s+|$)/).map((part) => part.trim()).filter(Boolean);
  return sentences.length > 0 && sentences.every((sentence) => (
    CHINESE_PREAMBLE_RE.test(sentence) || ENGLISH_PREAMBLE_RE.test(sentence)
  ));
}

module.exports = { looksLikeActionPreamble };
