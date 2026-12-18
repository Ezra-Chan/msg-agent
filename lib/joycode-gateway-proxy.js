'use strict';

/**
 * JoyCode 网关本地代理
 *
 * 在本地启动一个 HTTP 代理，将 OpenAI/Anthropic 请求转发给 JoyCode Color Gateway，
 * 并对网关的 Responses/Anthropic 流做 SSE 拆包。
 *
 * 复用 responses-chat-proxy.js 的 startLocalProxy 框架，
 * 对外暴露相同的 { baseUrl, apiKey, close } 接口。
 */

const http = require('http');
const { randomUUID } = require('crypto');
const {
  createJoyCodeDesktopRequest,
  JoyCodeResponsesSseUnwrapper,
  truncateForLog,
  GatewayError,
  JOYCODE_PROTOCOL,
  JOYCODE_AUTH_ERROR,
  createJoyCodeAuthError,
  clearJoyCodeLoginCache,
  readJoyCodeState,
  extractLogin,
} = require('./joycode-gateway');

function openAiError(message, type, code = null) {
  return { error: { message, type, param: null, code } };
}

function jsonReply(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 10 * 1024 * 1024) request.destroy(new GatewayError(413, '请求体过大'));
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new GatewayError(400, '无效的 JSON 请求体'));
      }
    });
    request.on('error', reject);
  });
}

/**
 * 根据请求路径识别 Chat Completions、Responses 或 Anthropic Messages 协议。
 */
function detectProtocol(url) {
  if (url.includes('/responses')) return JOYCODE_PROTOCOL.RESPONSES;
  if (url.includes('/chat/completions')) return JOYCODE_PROTOCOL.CHAT;
  if (url.includes('/messages')) return JOYCODE_PROTOCOL.ANTHROPIC;
  return null;
}

function throwOnGatewayStreamError(text) {
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    let event;
    try { event = JSON.parse(line.slice(5).trim()); } catch { continue; }
    throwOnGatewayError(event);
  }
}

function throwOnGatewayError(event) {
  const error = createGatewayError(event);
  if (error) throw error;
}

function createGatewayError(event, statusCode = 502, prefix = 'JoyCode 网关') {
  const detail = event?.error || (event?.type === 'response.failed' ? event.response?.error : null);
  if (!detail && event?.type === 'error') {
    return createGatewayError({ error: event }, statusCode ?? 502, prefix);
  }
  let cause = detail?.cause;
  if (typeof cause === 'string') {
    try { cause = JSON.parse(cause); } catch (_) {}
  }
  const authFailure = statusCode === JOYCODE_AUTH_ERROR.STATUS
    || [event, detail, cause, cause?.error].some(value => value && (
      Number(value.code) === JOYCODE_AUTH_ERROR.STATUS
      || Number(value.status) === JOYCODE_AUTH_ERROR.STATUS
      || value.type === JOYCODE_AUTH_ERROR.TYPE
    ));
  if (authFailure) {
    const error = createJoyCodeAuthError();
    error.gatewayResponse = event;
    return error;
  }
  if (!detail) return null;
  const causeText = typeof cause === 'string' ? cause : cause?.error?.message || cause?.message || (cause ? JSON.stringify(cause) : '');
  const error = new GatewayError(statusCode || 502,
    `${prefix}${detail.code ? ` ${detail.code}` : ''}：${detail.message || '请求失败'}`
    + (causeText ? `；${truncateForLog(causeText).text}` : '')
    + (event.requestId ? `（requestId: ${event.requestId}）` : ''));
  error.gatewayResponse = event;
  return error;
}

async function handleGatewayRequest(request, response, gatewayOptions, localToken) {
  const protocol = detectProtocol(request.url || '');

  // GET /healthz
  if (request.method === 'GET' && request.url === '/healthz') {
    return jsonReply(response, 200, { status: 'ok', source: 'joycode-gateway' });
  }

  // GET /v1/models — 返回配置的模型列表
  if (request.method === 'GET' && request.url === '/v1/models') {
    const models = (gatewayOptions.models || []).map((id) => ({
      id,
      object: 'model',
      created: 0,
      owned_by: 'joycode',
    }));
    return jsonReply(response, 200, { object: 'list', data: models });
  }

  if (request.method !== 'POST' || !protocol) {
    return jsonReply(response, 404, openAiError('Not found', 'invalid_request_error'));
  }

  // 本地鉴权
  const auth = request.headers.authorization || '';
  if (localToken && auth !== `Bearer ${localToken}` &&
      !(protocol === JOYCODE_PROTOCOL.ANTHROPIC && request.headers['x-api-key'] === localToken)) {
    return jsonReply(response, 401, openAiError('Unauthorized', 'authentication_error'));
  }

  const requestId = randomUUID();
  const startedAt = Date.now();

  try {
    const payload = await readJson(request);
    if (!payload.model || (protocol !== JOYCODE_PROTOCOL.RESPONSES && !Array.isArray(payload.messages)) ||
        (protocol === JOYCODE_PROTOCOL.RESPONSES && payload.input === undefined)) {
      const required = protocol === JOYCODE_PROTOCOL.RESPONSES ? 'model and input' : 'model and messages';
      return jsonReply(response, 400, openAiError(`${required} are required`, 'invalid_request_error'));
    }

    // 构造 JoyCode 网关请求
    const upstream = createJoyCodeDesktopRequest(payload, requestId, protocol, {
      ...gatewayOptions,
      anthropicVersion: request.headers['anthropic-version'],
      anthropicBeta: request.headers['anthropic-beta'],
    });

    const upstreamResponse = await fetch(upstream.url, {
      method: 'POST',
      headers: upstream.headers,
      body: JSON.stringify(upstream.body),
      signal: AbortSignal.timeout(10 * 60 * 1000),
    });

    response.statusCode = upstreamResponse.status;
    response.setHeader('content-type', upstreamResponse.headers.get('content-type') ?? 'application/json; charset=utf-8');
    const cacheControl = upstreamResponse.headers.get('cache-control');
    if (cacheControl) response.setHeader('cache-control', cacheControl);
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('x-request-id', requestId);

    if (!upstreamResponse.ok) {
      const body = await upstreamResponse.text();
      let parsed;
      try { parsed = JSON.parse(body); } catch (_) {}
      const prefix = `JoyCode 网关 HTTP ${upstreamResponse.status}`;
      const error = createGatewayError(parsed, upstreamResponse.status, prefix)
        || new GatewayError(upstreamResponse.status, prefix);
      if (error.code === JOYCODE_AUTH_ERROR.CODE) throw error;
      gatewayOptions.onError?.(error);
      response.end(body);
      return;
    }

    if (!upstreamResponse.body) return response.end();

    // 非流式：直接透传
    if (!payload.stream || /\bjson\b/i.test(upstreamResponse.headers.get('content-type') || '')) {
      const body = await upstreamResponse.text();
      if (upstreamResponse.ok) {
        let parsed;
        try { parsed = JSON.parse(body); } catch (_) {}
        if (parsed) throwOnGatewayError(parsed);
      }
      if (payload.stream) throw new GatewayError(502, 'JoyCode 网关未返回预期的流式响应，请稍后重试。');
      response.end(body);
      return;
    }

    // 流式：Chat 协议检查错误后透传，Responses/Anthropic 协议需拆 SSE 外层包装
    if (protocol === JOYCODE_PROTOCOL.CHAT) {
      const decoder = new TextDecoder();
      let pending = '';
      for await (const chunk of upstreamResponse.body) {
        pending += decoder.decode(chunk, { stream: true });
        const lastNewline = pending.lastIndexOf('\n');
        if (lastNewline >= 0) {
          const ready = pending.slice(0, lastNewline + 1);
          throwOnGatewayStreamError(ready);
          response.write(ready);
          pending = pending.slice(lastNewline + 1);
        }
      }
      pending += decoder.decode();
      if (pending) {
        throwOnGatewayStreamError(pending);
        response.write(pending);
      }
      response.end();
      return;
    }

    // Responses 流式：拆掉 JoyCode 多包的 data: 层
    const unwrapper = new JoyCodeResponsesSseUnwrapper();
    const encoder = new TextEncoder();
    for await (const chunk of upstreamResponse.body) {
      const unwrapped = unwrapper.add(chunk);
      if (unwrapped) {
        throwOnGatewayStreamError(unwrapped);
        response.write(encoder.encode(unwrapped));
      }
    }
    const tail = unwrapper.finish();
    if (tail) {
      throwOnGatewayStreamError(tail);
      response.write(encoder.encode(tail));
    }
    response.end();
  } catch (error) {
    const authFailure = error.code === JOYCODE_AUTH_ERROR.CODE;
    if (authFailure) clearJoyCodeLoginCache();
    gatewayOptions.onError?.(error);
    const status = error.statusCode ?? 502;
    if (!response.headersSent) {
      jsonReply(response, status, openAiError(
        error.publicMessage ?? 'JoyCode 网关请求失败',
        authFailure ? JOYCODE_AUTH_ERROR.TYPE : 'api_error',
        authFailure ? JOYCODE_AUTH_ERROR.CODE : null,
      ));
    } else {
      response.destroy(error);
    }
  }
}

/**
 * 启动本地 JoyCode 网关代理。
 *
 * @param {Object} options - 网关选项（models, joyCodeStateDb 等）
 * @param {number} [options.port] - 固定监听端口（默认 0 = 随机）
 * @param {string} [options.token] - 固定本地鉴权 token（默认随机生成）
 * @returns {Promise<{baseUrl, apiKey, close}>}
 */
function startJoyCodeGatewayProxy(options = {}) {
  return new Promise((resolve, reject) => {
    extractLogin(readJoyCodeState({ ...options, force: true }));
    const localToken = options.token || randomUUID();
    const server = http.createServer((request, response) => {
      handleGatewayRequest(request, response, options, localToken).catch((error) => {
        if (!response.headersSent) {
          jsonReply(response, 502, openAiError(error.message || '代理错误', 'proxy_error'));
        } else {
          response.end();
        }
      });
    });
    server.once('error', reject);
    server.listen(options.port || 0, '127.0.0.1', () => {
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

module.exports = { startJoyCodeGatewayProxy, createGatewayError };
