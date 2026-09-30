'use strict';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['mailto:', 'tel:']);
const ALLOWED_SHELL_PROTOCOLS = new Set(['http:', 'https:', 'ftp:', 'mailto:', 'tel:']);
const LOCAL_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#]|$)/i;
const URL_SCHEME = /^[a-zA-Z][a-zA-Z\d+.-]*:/;
const HOST_WITH_PORT = /^(?:[a-z\d-]+\.)+[a-z\d-]+:\d+(?:[/?#]|$)/i;

function normalizeBrowserUrl(input) {
  const value = String(input || '').trim();
  if (!value) return '';
  const hasScheme = URL_SCHEME.test(value) && !HOST_WITH_PORT.test(value);
  if (!hasScheme && !LOCAL_HOST.test(value) && (/\s/.test(value) || !value.includes('.'))) return `https://www.bing.com/search?q=${encodeURIComponent(value)}`;

  const candidate = LOCAL_HOST.test(value)
    ? `http://${value}`
    : hasScheme ? value : `https://${value}`;
  const url = new URL(candidate);
  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new Error('仅支持 http 和 https 地址');
  }
  return url.toString();
}

function isWebUrl(input) {
  try {
    return ALLOWED_PROTOCOLS.has(new URL(input).protocol);
  } catch {
    return false;
  }
}

function isAllowedExternalUrl(input) {
  try {
    return ALLOWED_EXTERNAL_PROTOCOLS.has(new URL(input).protocol);
  } catch {
    return false;
  }
}

function isAllowedShellUrl(input) {
  try {
    return ALLOWED_SHELL_PROTOCOLS.has(new URL(input).protocol);
  } catch {
    return false;
  }
}

module.exports = { isAllowedExternalUrl, isAllowedShellUrl, isWebUrl, normalizeBrowserUrl };
