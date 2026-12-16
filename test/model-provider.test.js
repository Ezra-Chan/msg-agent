'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { buildCodexProvider, applyClaudeProviderEnv } = require('../lib/provider-runtime');
const { adaptAnthropicThinking, startAnthropicCompatibilityProxy } = require('../lib/anthropic-compatibility-proxy');
const {
  chatToResponses,
  responsesToChat,
  sanitizeResponsesRequest,
  startChatResponsesProxy,
  startResponsesChatProxy,
  startResponsesCompatibilityProxy,
  trimHistoryImages,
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
      { role: 'developer', content: [{ type: 'input_text', text: 'developer prompt' }] },
      { role: 'user', content: [{ type: 'input_text', text: 'hello' }] },
      { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a"}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'content' },
    ],
    tools: [{ type: 'function', name: 'read_file', description: 'read', parameters: { type: 'object' } }],
  });

  assert.equal(request.model, 'glm-4.5');
  assert.deepEqual(request.messages.map((message) => message.role), ['system', 'system', 'user', 'assistant', 'tool']);
  assert.equal(request.messages[1].content, 'developer prompt');
  assert.equal(request.tools[0].function.name, 'read_file');
  assert.equal(request.stream_options.include_usage, true);
});

test('Responses 图片输入转换为 Chat image_url，工具读图结果补成用户消息', () => {
  const request = responsesToChat({
    model: 'vision-model',
    input: [
      { role: 'user', content: [
        { type: 'input_text', text: '看图' },
        { type: 'input_image', image_url: 'data:image/png;base64,AAA' },
      ] },
      { type: 'function_call', call_id: 'call_1', name: 'view_image', arguments: '{"path":"a.png"}' },
      { type: 'function_call_output', call_id: 'call_1', output: [
        { type: 'input_text', text: '图片已读取' },
        { type: 'input_image', image_url: 'data:image/png;base64,BBB' },
      ] },
    ],
  });

  assert.deepEqual(request.messages.map((message) => message.role), ['user', 'assistant', 'tool', 'user']);
  assert.deepEqual(request.messages[0].content, [
    { type: 'text', text: '看图' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
  ]);
  assert.equal(request.messages[2].content, '图片已读取');
  assert.deepEqual(request.messages[3].content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,BBB' } });
});

test('Responses 图片 original detail 转换为 Chat 支持的 high', () => {
  const request = responsesToChat({
    model: 'DeepSeek-V4.1-Flash-1214-Local-joybuilder',
    input: [
      { role: 'user', content: [
        { type: 'input_text', text: '看图' },
        { type: 'input_image', image_url: 'data:image/png;base64,AAA', detail: 'original' },
      ] },
      { type: 'function_call', call_id: 'call_1', name: 'view_image', arguments: '{"path":"a.png"}' },
      { type: 'function_call_output', call_id: 'call_1', output: [
        { type: 'input_text', text: '图片已读取' },
        { type: 'input_image', image_url: 'data:image/png;base64,BBB', detail: 'original' },
      ] },
    ],
  });

  assert.deepEqual(request.messages[0].content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA', detail: 'high' } });
  assert.deepEqual(request.messages[3].content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,BBB', detail: 'high' } });
});

test('Responses 兼容代理遇到图片请求改走 Chat Completions', async () => {
  let upstreamUrl = '';
  let forwardedBody = null;
  const upstream = http.createServer(async (request, response) => {
    upstreamUrl = request.url;
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    forwardedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: {"choices":[{"delta":{"content":"看到了"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\ndata: [DONE]\n\n');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const proxy = await startResponsesCompatibilityProxy({ baseUrl: `http://127.0.0.1:${upstream.address().port}/v1` }, 'upstream-key');

  try {
    const response = await fetch(`${proxy.baseUrl}/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${proxy.apiKey}` },
      body: JSON.stringify({
        model: 'vision-model',
        stream: true,
        input: [{ role: 'user', content: [
          { type: 'input_text', text: '看图' },
          { type: 'input_image', image_url: 'data:image/png;base64,AAA' },
        ] }],
      }),
    });
    const body = await response.text();

    assert.equal(response.status, 200);
    assert.equal(upstreamUrl, '/v1/chat/completions');
    assert.deepEqual(forwardedBody.messages[0].content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } });
    assert.match(body, /response\.completed/);
    assert.match(body, /看到了/);
  } finally {
    await proxy.close();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test('历史截图只保留最近四张，超出部分替换为占位文本', () => {
  const image = (size) => ({ type: 'input_image', image_url: `data:image/png;base64,${'A'.repeat(size)}` });
  const body = {
    input: Array.from({ length: 6 }, (_, index) => ({
      type: 'function_call_output',
      call_id: `call_${index}`,
      output: index === 0 ? [image(10)] : [{ type: 'input_text', text: '截图' }, image(10)],
    })),
  };

  const result = trimHistoryImages(body);

  assert.deepEqual(result, { kept: 4, dropped: 2 });
  assert.equal(body.input[0].output, '[历史图片已省略]');
  assert.deepEqual(body.input.slice(1).map((item) => item.output.filter((part) => part.type === 'input_image').length), [0, 1, 1, 1, 1]);
  assert.deepEqual(body.input[1].output, [{ type: 'input_text', text: '截图' }]);

  const budgeted = { input: Array.from({ length: 6 }, (_, index) => ({ type: 'function_call_output', call_id: `c${index}`, output: [image(10)] })) };
  assert.deepEqual(trimHistoryImages(budgeted, { count: 10, bytes: 70 }), { kept: 2, dropped: 4 });
});

test('历史截图超出上限时只把最近的图片发给上游', async () => {
  let forwardedBody = null;
  const upstream = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    forwardedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\ndata: [DONE]\n\n');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const proxy = await startResponsesCompatibilityProxy({ baseUrl: `http://127.0.0.1:${upstream.address().port}/v1` }, 'upstream-key');

  try {
    const response = await fetch(`${proxy.baseUrl}/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${proxy.apiKey}` },
      body: JSON.stringify({
        model: 'vision-model',
        stream: true,
        input: Array.from({ length: 6 }, (_, index) => ({
          type: 'function_call_output',
          call_id: `call_${index}`,
          output: [{ type: 'input_text', text: `第 ${index} 张` }, { type: 'input_image', image_url: `data:image/png;base64,${String(index).repeat(8)}` }],
        })),
      }),
    });
    const body = await response.text();
    const sentImages = forwardedBody.messages
      .flatMap((message) => Array.isArray(message.content) ? message.content : [])
      .filter((part) => part.type === 'image_url');

    assert.equal(response.status, 200);
    assert.match(body, /response\.completed/);
    assert.equal(sentImages.length, 4);
  } finally {
    await proxy.close();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test('Responses 并行工具调用按序列完整转换为 Chat 消息', () => {
  const request = responsesToChat({
    input: [
      { role: 'user', content: 'hello' },
      { type: 'function_call', call_id: 'call_0', name: 'read_file', arguments: '{"path":"a"}' },
      { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"b"}' },
      { type: 'function_call_output', call_id: 'call_0', output: 'content 0' },
      { type: 'function_call_output', call_id: 'call_1', output: 'content 1' },
      { role: 'user', content: 'next' },
    ],
  });

  assert.deepEqual(request.messages.map((message) => message.role), [
    'user',
    'assistant',
    'tool',
    'tool',
    'user',
  ]);
  assert.deepEqual(request.messages[1].tool_calls.map((call) => call.id), [
    'call_0',
    'call_1',
  ]);
});

test('Responses 并行工具结果中的图片统一排在全部 tool 消息之后', () => {
  const imageOutput = (url) => [
    { type: 'input_text', text: '图片已读取' },
    { type: 'input_image', image_url: url },
  ];
  const request = responsesToChat({
    input: [
      { role: 'user', content: 'hello' },
      { type: 'function_call', call_id: 'call_0', name: 'view_image', arguments: '{"path":"a.png"}' },
      { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"b"}' },
      { type: 'function_call', call_id: 'call_2', name: 'view_image', arguments: '{"path":"c.png"}' },
      { type: 'function_call_output', call_id: 'call_0', output: imageOutput('data:image/png;base64,AAA') },
      { type: 'function_call_output', call_id: 'call_1', output: 'content 1' },
      { type: 'function_call_output', call_id: 'call_2', output: imageOutput('data:image/png;base64,BBB') },
    ],
  });

  assert.deepEqual(request.messages.map((message) => message.role), [
    'user',
    'assistant',
    'tool',
    'tool',
    'tool',
    'user',
  ]);
  assert.deepEqual(request.messages.slice(2, 5).map((message) => message.tool_call_id), [
    'call_0',
    'call_1',
    'call_2',
  ]);
  assert.deepEqual(request.messages[5].content.slice(1), [
    { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,BBB' } },
  ]);
});

test('Responses 缺失工具输出时补齐对应 Chat tool 消息', () => {
  const request = responsesToChat({
    input: [
      { role: 'user', content: 'hello' },
      { type: 'function_call', call_id: 'call_0', name: 'read_file', arguments: '{"path":"a"}' },
      { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"b"}' },
    ],
  });

  assert.deepEqual(request.messages.map((message) => message.role), [
    'user',
    'assistant',
    'tool',
    'tool',
  ]);
  assert.deepEqual(request.messages.slice(2).map((message) => message.tool_call_id), [
    'call_0',
    'call_1',
  ]);
  assert.deepEqual(request.messages.slice(2).map((message) => message.content), ['', '']);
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

test('Chat Completions 请求可转换为 Responses 请求', () => {
  const request = chatToResponses({
    model: 'gpt-custom',
    messages: [
      { role: 'system', content: 'system prompt' },
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' } }] },
      { role: 'tool', tool_call_id: 'call_1', content: 'content' },
    ],
    tools: [{ type: 'function', function: { name: 'read_file', description: 'read', parameters: { type: 'object' } } }],
    max_completion_tokens: 4096,
  });

  assert.equal(request.model, 'gpt-custom');
  assert.equal(request.instructions, 'system prompt');
  assert.deepEqual(request.input.map((item) => item.type || item.role), ['user', 'function_call', 'function_call_output']);
  assert.equal(request.tools[0].name, 'read_file');
  assert.equal(request.max_output_tokens, 4096);
});

test('Chat 并行工具调用按序列完整转换为 Responses 输入', () => {
  const request = chatToResponses({
    messages: [
      { role: 'system', content: 'system prompt' },
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: null, tool_calls: [
        { id: 'call_0', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' } },
        { id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"b"}' } },
      ] },
      { role: 'user', content: 'next' },
      { role: 'tool', tool_call_id: 'call_0', content: 'content 0' },
      { role: 'tool', tool_call_id: 'call_1', content: 'content 1' },
    ],
  });

  assert.deepEqual(request.input.map((item) => item.type || item.role), [
    'user',
    'function_call',
    'function_call',
    'user',
    'function_call_output',
    'function_call_output',
  ]);
  assert.deepEqual(request.input.filter((item) => item.type === 'function_call').map((item) => item.call_id), [
    'call_0',
    'call_1',
  ]);
});

test('内置代理把 Responses 流转换为 Chat Completions 事件', async () => {
  let forwardedBody = null;
  let forwardedAuthorization = null;
  const upstream = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    forwardedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    forwardedAuthorization = request.headers.authorization;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end([
      'data: {"type":"response.created","response":{"id":"resp_1","model":"gpt-custom","created_at":123}}',
      '',
      'data: {"type":"response.output_text.delta","item_id":"msg_1","delta":"你好"}',
      '',
      'data: {"type":"response.output_item.added","output_index":1,"item":{"id":"fc_1","type":"function_call","call_id":"call_1","name":"read_file","arguments":""}}',
      '',
      'data: {"type":"response.function_call_arguments.delta","item_id":"fc_1","output_index":1,"delta":"{\\"path\\":\\"a\\"}"}',
      '',
      'data: {"type":"response.completed","response":{"id":"resp_1","model":"gpt-custom","usage":{"input_tokens":2,"output_tokens":3,"total_tokens":5}}}',
      '',
      'data: [DONE]',
      '',
    ].join('\n'));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;
  const proxy = await startChatResponsesProxy({ baseUrl: `http://127.0.0.1:${upstreamPort}/v1` }, 'upstream-key');

  try {
    const response = await fetch(`${proxy.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${proxy.apiKey}` },
      body: JSON.stringify({ model: 'gpt-custom', messages: [{ role: 'user', content: '你好' }], stream: true }),
    });
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.equal(forwardedAuthorization, 'Bearer upstream-key');
    assert.equal(forwardedBody.input[0].content, '你好');
    assert.match(body, /chat\.completion\.chunk/);
    assert.match(body, /tool_calls/);
    assert.match(body, /你好/);
    assert.match(body, /"finish_reason":"tool_calls"/);
    assert.match(body, /\[DONE\]/);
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

test('Responses 代理接受真网关 key 作为客户端凭证（Codex 走钥匙串场景）', async () => {
  let forwardedAuthorization;
  const upstream = http.createServer(async (request, response) => {
    forwardedAuthorization = request.headers.authorization;
    for await (const _ of request) { /* drain */ }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: {"type":"response.completed"}\n\ndata: [DONE]\n\n');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;
  const provider = {
    baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
    failoverCandidates: [{ baseUrl: `http://127.0.0.1:${upstreamPort}/v1`, apiKey: 'upstream-key' }],
  };
  const proxy = await startResponsesCompatibilityProxy(provider, 'upstream-key');

  try {
    // Codex 持久化用钥匙串里的真 key（upstream-key）认证，而非代理的 localToken，
    // 代理必须接受它、返回 200，而不是 401 Unauthorized。
    const response = await fetch(`${proxy.baseUrl}/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer upstream-key' },
      body: JSON.stringify({ model: 'gpt-custom', input: [], stream: true }),
    });
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.equal(forwardedAuthorization, 'Bearer upstream-key');
    assert.match(body, /response\.completed/);
  } finally {
    await proxy.close();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test('Responses 代理拒绝既非 localToken 也非真 key 的凭证', async () => {
  const upstream = http.createServer((_request, response) => {
    response.writeHead(200).end('data: [DONE]\n\n');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;
  const proxy = await startResponsesCompatibilityProxy(
    { baseUrl: `http://127.0.0.1:${upstreamPort}/v1` },
    'upstream-key',
  );

  try {
    const response = await fetch(`${proxy.baseUrl}/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-token' },
      body: JSON.stringify({ model: 'gpt-custom', input: [] }),
    });
    assert.equal(response.status, 401);
  } finally {
    await proxy.close();
    await new Promise((resolve) => upstream.close(resolve));
  }
});
