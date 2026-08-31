'use strict';

const http = require('http');
const { randomUUID } = require('crypto');
const { fetchWithProviderFailover } = require('./provider-failover');

function adaptAnthropicThinking(body) {
  if (!body || body.thinking?.type !== 'enabled') return false;
  body.thinking = { type: 'adaptive' };
  body.output_config = { ...body.output_config, effort: body.output_config?.effort || 'high' };
  return true;
}

function upstreamHeaders(request, apiKey) {
  const headers = {};
  const skipped = new Set(['authorization', 'connection', 'content-length', 'host', 'transfer-encoding', 'x-api-key']);
  for (const [key, value] of Object.entries(request.headers)) {
    if (!skipped.has(key) && value != null) headers[key] = value;
  }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  return headers;
}

async function requestUpstream(request, provider, apiKey, body) {
  const messageIndex = request.url.indexOf('/messages');
  const suffix = messageIndex >= 0 ? request.url.slice(messageIndex) : '/messages';
  return fetchWithProviderFailover(provider, apiKey, (candidate, candidateApiKey) => (
    fetch(`${candidate.baseUrl.replace(/\/$/, '')}${suffix}`, {
      method: 'POST',
      headers: upstreamHeaders(request, candidateApiKey),
      body: JSON.stringify(body),
    })
  ));
}

async function pipeResponse(upstream, response) {
  const headers = {};
  for (const [key, value] of upstream.headers) {
    if (!['content-encoding', 'content-length', 'transfer-encoding'].includes(key)) headers[key] = value;
  }
  response.writeHead(upstream.status, headers);
  if (upstream.body) for await (const chunk of upstream.body) response.write(chunk);
  response.end();
}

async function handleRequest(request, response, provider, apiKey, localToken) {
  if (request.method !== 'POST' || !request.url?.includes('/messages')) {
    response.writeHead(404).end();
    return;
  }
  if (request.headers.authorization !== `Bearer ${localToken}`) {
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'Unauthorized' } }));
    return;
  }

  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (_) {
    response.writeHead(400).end('Invalid JSON');
    return;
  }

  adaptAnthropicThinking(body);
  const upstream = await requestUpstream(request, provider, apiKey, body);
  await pipeResponse(upstream, response);
}

function startAnthropicCompatibilityProxy(provider, apiKey) {
  return new Promise((resolve, reject) => {
    const localToken = randomUUID();
    const server = http.createServer((request, response) => {
      handleRequest(request, response, provider, apiKey, localToken).catch((error) => {
        if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ type: 'error', error: { type: 'proxy_error', message: error.message } }));
      });
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        apiKey: localToken,
        close: () => new Promise((done) => {
          server.close(done);
          if (server.closeAllConnections) server.closeAllConnections();
        }),
      });
    });
  });
}

module.exports = { adaptAnthropicThinking, startAnthropicCompatibilityProxy };
