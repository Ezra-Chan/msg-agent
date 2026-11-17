// 把「命中预览」按关键词切成若干段，供列表高亮使用。
// 大小写不敏感，但保留原文大小写；没有关键词或没命中时整段返回。
export function splitByKeyword(text, keyword) {
  const source = String(text || '');
  const needle = String(keyword || '').trim();
  if (!needle) return [{ text: source, match: false }];
  const lower = source.toLowerCase();
  const target = needle.toLowerCase();
  const parts = [];
  let index = 0;
  for (;;) {
    const hit = lower.indexOf(target, index);
    if (hit < 0) break;
    if (hit > index) parts.push({ text: source.slice(index, hit), match: false });
    parts.push({ text: source.slice(hit, hit + target.length), match: true });
    index = hit + target.length;
  }
  if (!parts.length) return [{ text: source, match: false }];
  if (index < source.length) parts.push({ text: source.slice(index), match: false });
  return parts;
}
