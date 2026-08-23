'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { buildCodexProvider, applyClaudeProviderEnv } = require('../lib/provider-runtime');
const { adaptAnthropicThinking, startAnthropicCompatibilityProxy } = require('../lib/anthropic-compatibility-proxy');
const {
  responsesToChat,
  sanitizeResponsesRequest,
  startResponsesChatProxy,
  startResponsesCompatibilityProxy,
} = require('../lib/responses-chat-proxy');

test('Codex Provider 生成独立配置参数和密钥环境变量', () => {
  const runtime = buildCodexProvider({
    id: 'glm-coding',
    label: 'GLM Coding',
    baseUrl: 'https://example.com/v1',
  }, 'secret-key');

  assert.match(runtime.name, /^msg_agent_/);
  assert.ok(runtime.args.includes(`model_provider="${runtime.name}"`));
  assert.ok(runtime.args.includes(`model_providers.${runtime.name}.base_url="https://example.com/v1"`));
  assert.ok(runtime.args.includes(`model_providers.${runtime.name}.wire_api="responses"`));
  assert.equal(Object.values(runtime.env)[0], 'secret-key');
});

test('Codex Headroom Provider 可复用 ChatGPT 登录态', () => {
  const runtime = buildCodexProvider({
    id: 'headroom-codex',
    label: 'Headroom',
    baseUrl: 'http://127.0.0.1:8787/v1',
    requiresOpenAIAuth: true,
  }, '');

  assert.ok(runtime.args.includes(`model_providers.${runtime.name}.requires_openai_auth=true`));
  assert.deepEqual(runtime.env, {});
});

test('Claude Provider 注入 Anthropic 兼容地址和密钥', () => {
  const env = applyClaudeProviderEnv({}, {
    protocol: 'anthropic',
    baseUrl: 'https://example.com/anthropic',
  }, 'secret-key');

  assert.equal(env.ANTHROPIC_BASE_URL, 'https://example.com/anthropic');
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'secret-key');
});

test('Claude Headroom Provider 保持按需工具加载', () => {
  const env = applyClaudeProviderEnv({}, {
    protocol: 'anthropic',
    baseUrl: 'http://127.0.0.1:8787',
    enableToolSearch: true,
  }, '');

  assert.equal(env.ENABLE_TOOL_SEARCH, 'true');
});

test('Claude 兼容处理把旧式 thinking 转为 adaptive', () => {
  const request = {
    thinking: { type: 'enabled', budget_tokens: 31999 },
    output_config: { format: { type: 'json_schema' } },
  };

  assert.equal(adaptAnthropicThinking(request), true);
  assert.deepEqual(request.thinking, { type: 'adaptive' });
  assert.deepEqual(request.output_config, { format: { type: 'json_schema' }, effort: 'high' });
});

test('Claude 兼容代理转换 thinking 并透传上游事件流', async () => {
  const forwardedBodies = [];
  let forwardedAuthorization;
  const upstream = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    forwardedBodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    forwardedAuthorization = request.headers.authorization;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;
  const proxy = await startAnthropicCompatibilityProxy({
    baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
  }, 'upstream-key');

  try {
    const response = await fetch(`${proxy.baseUrl}/messages?beta=true`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${proxy.apiKey}`,
      },
      body: JSON.stringify({
        model: 'custom-opus',
        messages: [{ role: 'user', content: '你好' }],
        thinking: { type: 'enabled', budget_tokens: 31999 },
        max_tokens: 32000,
        stream: true,
      }),
    });
    const body = await response.text();

    assert.equal(response.status, 200);
    assert.equal(forwardedAuthorization, 'Bearer upstream-key');
    assert.equal(forwardedBodies.length, 1);
    assert.deepEqual(forwardedBodies[0].thinking, { type: 'adaptive' });
    assert.deepEqual(forwardedBodies[0].output_config, { effort: 'high' });
    assert.match(body, /message_stop/);
  } finally {
    await proxy.close();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test('Responses 请求可转换为 Chat Completions 请求', () => {
  const request = responsesToChat({
    model: 'glm-4.5',
    instructions: 'system prompt',
    input: [
      { role: 'user', content: [{ type: 'input_text', text: 'hello' }] },
      { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a"}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'content' },
    ],
    tools: [{ type: 'function', name: 'read_file', description: 'read', parameters: { type: 'object' } }],
  });

  assert.equal(request.model, 'glm-4.5');
  assert.deepEqual(request.messages.map((message) => message.role), ['system', 'user', 'assistant', 'tool']);
  assert.equal(request.tools[0].function.name, 'read_file');
  assert.equal(request.stream_options.include_usage, true);
});

test('内置代理把 Chat Completions 流转换为 Responses 事件', async () => {
  let forwardedBody = null;
  const upstream = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    forwardedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\ndata: [DONE]\n\n');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;
  const proxy = await startResponsesChatProxy({ baseUrl: `http://127.0.0.1:${upstreamPort}/v1` }, 'upstream-key');

  try {
    const response = await fetch(`${proxy.baseUrl}/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${proxy.apiKey}` },
      body: JSON.stringify({ model: 'glm-4.5', input: [{ role: 'user', content: [{ type: 'input_text', text: '你好' }] }], stream: true }),
    });
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.equal(forwardedBody.messages[0].content, '你好');
    assert.match(body, /response\.output_text\.delta/);
    assert.match(body, /response\.completed/);
    assert.match(body, /你好/);
  } finally {
    await proxy.close();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test('Responses 兼容处理移除 Codex 动态工具定义', () => {
  const request = {
    tools: [
      { type: 'function', name: 'exec_command' },
      { type: 'custom', name: 'apply_patch' },
      { type: 'namespace', name: 'mcp__codegraph', tools: [{ type: 'function', name: 'context' }] },
      { type: 'web_search' },
    ],
    input: [{
      type: 'tool_search_output',
      tools: [{ type: 'function', name: 'context' }],
      output: 'ok',
    }],
  };

  const result = sanitizeResponsesRequest(request);

  assert.deepEqual(request.tools.map((tool) => tool.type), ['function', 'custom']);
  assert.equal('tools' in request.input[0], false);
  assert.equal(result.removedTools, 2);
  assert.equal(result.removedNestedTools, 1);
});

test('Responses 兼容代理清洗工具并透传上游事件流', async () => {
  let forwardedBody;
  let forwardedAuthorization;
  const upstream = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    forwardedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    forwardedAuthorization = request.headers.authorization;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: {"type":"response.completed"}\n\n');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;
  const proxy = await startResponsesCompatibilityProxy({
    baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
  }, 'upstream-key');

  try {
    const response = await fetch(`${proxy.baseUrl}/responses`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${proxy.apiKey}`,
      },
      body: JSON.stringify({
        model: 'gpt-custom',
        input: [],
        tools: [
          { type: 'function', name: 'exec_command' },
          { type: 'namespace', name: 'mcp__codegraph' },
        ],
        stream: true,
      }),
    });
    const body = await response.text();

    assert.equal(response.status, 200);
    assert.equal(forwardedAuthorization, 'Bearer upstream-key');
    assert.deepEqual(forwardedBody.tools.map((tool) => tool.type), ['function']);
    assert.match(body, /response\.completed/);
  } finally {
    await proxy.close();
    await new Promise((resolve) => upstream.close(resolve));
  }
});
