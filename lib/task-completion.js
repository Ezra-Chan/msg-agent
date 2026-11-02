'use strict';

const CONTROL_MARKER_RE = /\[\[(?:NEEDS_INPUT|MEMORY|SCREENSHOT):/i;
const COMPLETION_SIGNAL_RE = /(?:已(?:完成|修复|定位|确认|检查|核对|审查|验证|更新|修改)|完成了|测试通过|构建通过|无需|不需要|结果(?:是|如下)|发现(?:了|问题)|done|completed|fixed|verified|no changes? (?:are )?needed)/i;
const CHINESE_PREAMBLE_RE = /^(?:好的[，,。!！\s]*)?(?:我(?:(?:会|将)(?:先)?|先|来|现在|这就|准备)|接下来(?:我)?(?:会|将|先)?|先(?:从)?)[^，。！？\n]{0,32}?(?:检查|确认|核对|审查|查看|定位|排查|分析|读取|搜索|梳理|了解|复现|验证|调查|追踪|检查一下|看一下)/;
const ENGLISH_PREAMBLE_RE = /^(?:okay[,!\s]*)?(?:i(?:'ll|’ll| will| am going to)|let me|next,?\s+i(?:'ll|’ll| will)|first,?\s+i(?:'ll|’ll| will))\s+(?:first\s+)?(?:check|inspect|review|trace|investigate|analyze|read|search|verify|reproduce|look\s+at)/i;

// 中途播报：模型已经跑过一两条命令，用一句话汇报进度并声明还要继续做什么。
// 形如「目前只命中一个接口常量，继续追踪 service 引用和页面调用链」——
// 这类句子不以「我先/我会」开头，旧规则识别不到，codex 会把它当成正常结束。
const CHINESE_CONTINUATION_RE = /(?:继续|接下来|下一步|接着|随后|还需|仍需|尚未|还没)[^，。！？\n]{0,24}?(?:追踪|追查|排查|检查|查看|检索|搜索|读取|定位|确认|核对|梳理|分析|复现|验证|调用链|引用|查找)/;
const ENGLISH_CONTINUATION_RE = /(?:continue|continuing|next|still need to)[^.!?\n]{0,48}?(?:trace|track|check|inspect|search|review|investigate|read|verify|locate|look\s+at)/i;
// 建议/征询/否定语境里的「继续排查」是收尾话术，不代表还有活没干。
const ADVICE_RE = /(?:建议|如需|如果需要|如果|若|可以|请|不妨|是否|要不要|要我|需要我|无需|不必|不用|不需要|不再|没必要)/;
// 出现这些就是真的干完了，即便后面还跟了一句"接下来继续…"也不再续跑。
const HARD_DONE_RE = /(?:已完成|已经完成|均已完成|全部完成|任务完成|完成修复|已修复|测试通过|构建通过|已提交|已推送|done|completed|fixed|verified)/i;

function isPreambleSentence(sentence) {
  return CHINESE_PREAMBLE_RE.test(sentence) || ENGLISH_PREAMBLE_RE.test(sentence);
}

function hasContinuation(sentence) {
  const value = String(sentence || '');
  const match = CHINESE_CONTINUATION_RE.exec(value) || ENGLISH_CONTINUATION_RE.exec(value);
  if (!match) return false;
  const before = value.slice(Math.max(0, match.index - 12), match.index);
  return !ADVICE_RE.test(before);
}

function looksLikeActionPreamble(text) {
  const value = String(text || '').trim();
  if (!value || value.length > 240 || CONTROL_MARKER_RE.test(value)) return false;
  if (value.split(/\n/).filter(Boolean).length > 3 || /(^|\n)\s*(?:[-*]|\d+[.)])\s+/.test(value)) return false;
  const sentences = value.split(/[。！？!?；;\n]+|\.(?:\s+|$)/).map((part) => part.trim()).filter(Boolean);
  if (!sentences.length) return false;

  // 最后一句仍是"继续/接下来 + 动作"：模型在中途播报而非给出结论。
  // 只要没出现明确的完成信号，就按"没干完"处理。
  if (!HARD_DONE_RE.test(value) && hasContinuation(sentences[sentences.length - 1])) return true;

  if (COMPLETION_SIGNAL_RE.test(value)) return false;
  return sentences.every(isPreambleSentence);
}

module.exports = { looksLikeActionPreamble };
