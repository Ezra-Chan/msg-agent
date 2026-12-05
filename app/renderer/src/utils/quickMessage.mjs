export const QUICK_MESSAGE_LABEL_MAX = 8;

export function quickMessageLabel(text) {
  const value = String(text || '').trim();
  const chars = Array.from(value);
  return chars.length > QUICK_MESSAGE_LABEL_MAX
    ? `${chars.slice(0, QUICK_MESSAGE_LABEL_MAX).join('')}…`
    : value;
}
