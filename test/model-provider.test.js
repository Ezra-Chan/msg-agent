'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { buildCodexProvider, applyClaudeProviderEnv } = require('../lib/provider-runtime');
const { responsesToChat, startResponsesChatProxy } = require('../lib/responses-chat-proxy');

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

test('Claude Provider 注入 Anthropic 兼容地址和密钥', () => {
  const env = applyClaudeProviderEnv({}, {
    protocol: 'anthropic',
    baseUrl: 'https://example.com/anthropic',
  }, 'secret-key');

  assert.equal(env.ANTHROPIC_BASE_URL, 'https://example.com/anthropic');
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'secret-key');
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
