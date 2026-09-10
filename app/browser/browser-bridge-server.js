'use strict';

const crypto = require('crypto');
const http = require('http');

const MAX_REQUEST_BYTES = 1024 * 1024;

function jsonResponse(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  response.end(body);
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) {
        reject(new Error('请求体过大'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (_) { reject(new Error('无效的 JSON 请求')); }
    });
    request.on('error', reject);
  });
}

async function dispatchBridgeRequest(service, token, request) {
  if (request.authorization !== `Bearer ${token}`) return { status: 401, payload: { ok: false, error: '未授权' } };
  if (request.method === 'GET' && request.url === '/health') return { status: 200, payload: { ok: true } };
  if (request.method !== 'POST' || request.url !== '/call') return { status: 404, payload: { ok: false, error: '接口不存在' } };
  try {
    const result = await service.invokeAgent(request.body?.method, Array.isArray(request.body?.args) ? request.body.args : []);
    return { status: 200, payload: { ok: true, result } };
  } catch (error) {
    return { status: 400, payload: { ok: false, error: error.message } };
  }
}

function createBrowserBridgeServer(service, options = {}) {
  const token = options.token || crypto.randomBytes(32).toString('hex');
  const port = Number.isInteger(options.port) ? options.port : 0;
  let server = null;
  let url = '';

  return {
    async start() {
      if (server) return { url, token };
      server = http.createServer(async (request, response) => {
        try {
          const authorized = request.headers.authorization === `Bearer ${token}`;
          const shouldReadBody = authorized && request.method === 'POST' && request.url === '/call';
          const body = shouldReadBody
            ? await readJson(request)
            : null;
          if (!shouldReadBody) request.resume();
          const result = await dispatchBridgeRequest(service, token, {
            authorization: request.headers.authorization,
            method: request.method,
            url: request.url,
            body,
          });
          jsonResponse(response, result.status, result.payload);
        } catch (error) {
          jsonResponse(response, 400, { ok: false, error: error.message });
        }
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
      });
      const address = server.address();
      url = `http://127.0.0.1:${address.port}`;
      return { url, token };
    },

    async stop() {
      if (!server) return;
      const current = server;
      server = null;
      url = '';
      await new Promise((resolve) => current.close(resolve));
    },
  };
}

module.exports = { createBrowserBridgeServer, dispatchBridgeRequest };
