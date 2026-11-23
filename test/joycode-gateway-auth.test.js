'use strict';

const test = require('node:test');
const { mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const gateway = require('../lib/joycode-gateway');
const { JOYCODE_AUTH_ERROR, JOYCODE_AUTH_JSON } = gateway;
const originalFetch = globalThis.fetch;
let authToken;

const savedJoyCodeAuthEnv = process.env.MSG_AGENT_JOYCODE_AUTH_JSON;
delete process.env.MSG_AGENT_JOYCODE_AUTH_JSON;
test.after(() => {
  if (savedJoyCodeAuthEnv === undefined) delete process.env.MSG_AGENT_JOYCODE_AUTH_JSON;
  else process.env.MSG_AGENT_JOYCODE_AUTH_JSON = savedJoyCodeAuthEnv;
});

test.beforeEach(() => {
  authToken = 'test-token';
  gateway.clearJoyCodeLoginCache();
  const originalRead = fs.readFileSync;
  mock.method(fs, 'readFileSync', (file, ...args) => file === JOYCODE_AUTH_JSON
    ? JSON.stringify({ tokens: { access_token: authToken }, login_type: 'ERP', base_url: 'https://fake-gateway.invalid' })
    : originalRead(file, ...args));
});

test.afterEach(() => {
  gateway.clearJoyCodeLoginCache();
  mock.restoreAll();
  delete require.cache[require.resolve('../lib/joycode-gateway-proxy')];
});

const loginEnvelope = { code: 401, msg: '账号未登录', data: { loginUrl: 'http://ssa.jd.com/sso/login?ReturnUrl=' } };
const protocols = [
  { path: '/messages', body: { messages: [{ role: 'user', content: 'hello' }] } },
  { path: '/responses', body: { input: 'hello' } },
  { path: '/chat/completions', body: { messages: [{ role: 'user', content: 'hello' }] } },
];

for (const protocol of protocols) {
  for (const scenario of [
    { name: '流式请求收到 HTTP 200 登录 JSON', stream: true, status: 200, body: loginEnvelope },
    { name: '非流式请求收到 HTTP 200 登录 JSON', stream: false, status: 200, body: loginEnvelope },
    { name: 'HTTP 401 非 JSON 响应', stream: true, status: 401, body: 'Unauthorized' },
    { name: 'SSE 中的登录错误', stream: true, status: 200, body: loginEnvelope, sse: true },
    { name: '嵌套上游鉴权错误', stream: true, status: 200, body: { error: { message: '调用失败', cause: JSON.stringify({ error: { type: 'authentication_error', message: 'Invalid token' } }) } } },
  ]) {
    test(`${protocol.path} ${scenario.name} 首次就返回登录提示`, async () => {
      const rawBody = typeof scenario.body === 'string' ? scenario.body : JSON.stringify(scenario.body);
      const content = scenario.sse ? `data: ${rawBody}\n\n` : rawBody;
      let requests = 0;
      mock.method(globalThis, 'fetch', (url, options) => {
        if (!String(url).includes('fake-gateway.invalid')) return originalFetch(url, options);
        requests += 1;
        const stream = new ReadableStream({
          start(controller) {
            const bytes = new TextEncoder().encode(content);
            controller.enqueue(bytes.slice(0, 19));
            controller.enqueue(bytes.slice(19));
            controller.close();
          },
        });
        return Promise.resolve(new Response(stream, {
          status: scenario.status,
          headers: { 'content-type': scenario.sse ? 'text/event-stream' : 'application/json' },
        }));
      });
      const failures = [];
      const { startJoyCodeGatewayProxy } = require('../lib/joycode-gateway-proxy');
      const proxy = await startJoyCodeGatewayProxy({ onError: error => failures.push(error) });
      try {
        const response = await originalFetch(`${proxy.baseUrl}${protocol.path}`, {
          method: 'POST', headers: { authorization: `Bearer ${proxy.apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'test-model', ...protocol.body, stream: scenario.stream }),
        });
        assert.equal(response.status, JOYCODE_AUTH_ERROR.STATUS);
        assert.match(response.headers.get('content-type'), /application\/json/);
        const result = await response.json();
        assert.equal(result.error.type, JOYCODE_AUTH_ERROR.TYPE);
        assert.equal(result.error.code, JOYCODE_AUTH_ERROR.CODE);
        assert.equal(result.error.message, JOYCODE_AUTH_ERROR.MESSAGE);
        assert.equal(requests, 1);
        assert.equal(failures.length, 1);
        assert.equal(failures[0].code, JOYCODE_AUTH_ERROR.CODE);
        assert.doesNotMatch(JSON.stringify(result), /test-token|loginUrl|Invalid token/);
        authToken = 'new-login-token';
        assert.equal(gateway.readJoyCodeState().jdhLoginInfo.ptKey, authToken);
      } finally {
        await proxy.close();
      }
    });
  }
}

test('模型回复、403 权限错误和限流不误报登录过期', () => {
  const { createGatewayError } = require('../lib/joycode-gateway-proxy');
  assert.equal(createGatewayError({ type: 'message', content: [{ type: 'text', text: '账号未登录，401' }] }), null);
  const forbidden = createGatewayError({ error: { code: 403, message: '没有模型权限' } }, 403);
  assert.equal(forbidden.statusCode, 403);
  assert.notEqual(forbidden.code, JOYCODE_AUTH_ERROR.CODE);
  const throttled = createGatewayError({ error: { code: 429, message: '请求过多' } }, 429);
  assert.equal(throttled.statusCode, 429);
  assert.notEqual(throttled.code, JOYCODE_AUTH_ERROR.CODE);
  assert.equal(createGatewayError({ code: '401', msg: '账号未登录' }).code, JOYCODE_AUTH_ERROR.CODE);
});

test('本地无登录态时启动代理前就提示登录，不访问上游', async () => {
  mock.method(gateway, 'readJoyCodeState', options => {
    assert.equal(options.force, true);
    throw gateway.createJoyCodeAuthError();
  });
  mock.method(globalThis, 'fetch', () => assert.fail('不应请求上游'));
  const { startJoyCodeGatewayProxy } = require('../lib/joycode-gateway-proxy');
  await assert.rejects(startJoyCodeGatewayProxy(), { code: JOYCODE_AUTH_ERROR.CODE });
});

test('新任务开始前刷新登录缓存，读取外部重新登录后的凭据', async () => {
  assert.equal(gateway.readJoyCodeState().jdhLoginInfo.ptKey, authToken);
  authToken = 'externally-renewed-token';
  const { startJoyCodeGatewayProxy } = require('../lib/joycode-gateway-proxy');
  const proxy = await startJoyCodeGatewayProxy();
  try {
    assert.equal(gateway.readJoyCodeState().jdhLoginInfo.ptKey, authToken);
  } finally {
    await proxy.close();
  }
});

test('应用内登录完成后立即清除旧凭据缓存', async () => {
  assert.equal(gateway.readJoyCodeState().jdhLoginInfo.ptKey, authToken);
  const { loginJoyCodeGateway } = require('../lib/joycode-gateway-config');
  await loginJoyCodeGateway({
    candidates: ['fake-joycode'],
    execFile: (_file, _args, _options, callback) => {
      authToken = 'renewed-login-token';
      callback(null);
    },
  });
  assert.equal(gateway.readJoyCodeState().jdhLoginInfo.ptKey, authToken);
});
