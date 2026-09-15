'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PRODUCT_PREVIEW_SCHEME = 'msg-agent';
const PRODUCT_PREVIEW_URL = `${PRODUCT_PREVIEW_SCHEME}://app`;
const PRODUCT_PREVIEW_RENDERER_URL = `${PRODUCT_PREVIEW_URL}/?window=app-preview`;
const installedSessions = new WeakSet();

const CONTENT_TYPES = Object.freeze({
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
});

function registerAppPreviewScheme(protocol) {
  protocol.registerSchemesAsPrivileged([{
    scheme: PRODUCT_PREVIEW_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      codeCache: true,
    },
  }]);
}

function resolveAppPreviewPath(rendererRoot, requestUrl) {
  if (/%(?:2e|2f|5c)/i.test(requestUrl)) return null;
  const url = new URL(requestUrl);
  if (url.protocol !== `${PRODUCT_PREVIEW_SCHEME}:` || url.hostname !== 'app') return null;
  const relativePath = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
  const resolvedPath = path.resolve(rendererRoot, relativePath);
  const normalizedRoot = `${path.resolve(rendererRoot)}${path.sep}`;
  return resolvedPath.startsWith(normalizedRoot) ? resolvedPath : null;
}

async function installAppPreviewProtocol(browserSession, rendererRoot = path.join(__dirname, '../renderer/dist')) {
  if (installedSessions.has(browserSession)) return;
  await browserSession.protocol.handle(PRODUCT_PREVIEW_SCHEME, async (request) => {
    try {
      const filePath = resolveAppPreviewPath(rendererRoot, request.url);
      if (!filePath) return new Response('Not Found', { status: 404 });
      const body = await fs.promises.readFile(filePath);
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': CONTENT_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        },
      });
    } catch (error) {
      return new Response(error?.code === 'ENOENT' ? 'Not Found' : 'Failed to load app preview', {
        status: error?.code === 'ENOENT' ? 404 : 500,
      });
    }
  });
  installedSessions.add(browserSession);
}

module.exports = {
  CONTENT_TYPES,
  PRODUCT_PREVIEW_RENDERER_URL,
  PRODUCT_PREVIEW_SCHEME,
  PRODUCT_PREVIEW_URL,
  installAppPreviewProtocol,
  registerAppPreviewScheme,
  resolveAppPreviewPath,
};
