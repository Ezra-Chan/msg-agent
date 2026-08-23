// 通用格式化工具(从 renderer.js 抽取，供各组件复用)

// 时间戳 → "月/日 时:分"
export function fmtTime(ts) {
  try {
    return new Date(ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch (e) { return ''; }
}

// 字节数 → 人类可读
export function fmtSize(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(2) + ' MB';
}

// 毫秒 → "3.2s" / "1分5秒"
export function fmtDuration(ms) {
  if (!ms || ms < 0) return '0s';
  const s = ms / 1000;
  if (s < 60) return s.toFixed(s < 10 ? 1 : 0) + 's';
  const m = Math.floor(s / 60);
  const rest = Math.round(s % 60);
  return `${m}分${rest}秒`;
}

// token 数 → "1.2M" / "12.3k" / "980"
export function fmtTokens(n) {
  if (!n) return '0';
  if (n < 1000) return String(n);
  if (n >= 1000000) return (n / 1000000).toFixed(n < 100000000 ? 1 : 0) + 'M';
  return (n / 1000).toFixed(n < 100000 ? 1 : 0) + 'k';
}
