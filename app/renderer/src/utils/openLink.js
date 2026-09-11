export function shouldUseBuiltInBrowser(url, enabled) {
  return enabled && /^https?:\/\//i.test(String(url || '').trim());
}

export function openLink(url) {
  const value = String(url || '').trim();
  if (!value) return;
  window.dispatchEvent(new CustomEvent('app:open-link', { detail: { url: value } }));
}
