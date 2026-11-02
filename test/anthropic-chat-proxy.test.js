'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {
  anthropicToChat,
  chatToAnthropic,
  startAnthropicChatProxy,
  startChatAnthropicProxy,
} = require('../lib/anthropic-chat-proxy');

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

test('Anthropic Messages 与 Chat Completions 双向转换工具调用', () => {
  const chat = anthropicToChat({
    model: 'claude-custom',
    system: 'system prompt',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'a' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'content' }] },
    ],
    tools: [{ name: 'read_file', input_schema: { type: 'object' } }],
  });
  assert.deepEqual(chat.messages.map((message) => message.role), ['system', 'user', 'assistant', 'tool']);
  assert.equal(chat.messages[2].tool_calls[0].function.name, 'read_file');
  assert.equal(chat.tools[0].function.name, 'read_file');

  const anthropic = chatToAnthropic(chat);
  assert.equal(anthropic.system, 'system prompt');
  assert.equal(anthropic.messages[1].content[0].type, 'tool_use');
  assert.equal(anthropic.messages[2].content[0].type, 'tool_result');
  assert.equal(anthropic.tools[0].name, 'read_file');
});

test('tool_result 消息里的文本块排在 tool 消息之后', () => {
  const calls = ['Bash:24', 'Read:25', 'Read:26', 'Read:27', 'Read:28', 'Read:29', 'Bash:30'];
  const chat = anthropicToChat({
    model: 'chat-model',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'go' }] },
      {
        role: 'assistant',
        content: [
          ...calls.map((id, index) => ({
            type: 'tool_use',
            id,
            name: index === 0 || index === calls.length - 1 ? 'Bash' : 'Read',
            input: {},
          })),
        ],
      },
      {
        role: 'user',
        content: [
          ...calls.map((id) => ({ type: 'tool_result', tool_use_id: id, content: `result ${id}` })),
          { type: 'text', text: 'Tool loaded.' },
          { type: 'text', text: 'Tool loaded.' },
        ],
      },
    ],
  });

  const roles = chat.messages.map((message) => message.role);
  assert.deepEqual(roles, ['user', 'assistant', ...calls.map(() => 'tool'), 'user']);

  // assistant(tool_calls) 后必须紧跟全部 tool 消息，不能插入 user 文本
  const assistantIndex = roles.indexOf('assistant');
  assert.deepEqual(
    chat.messages.slice(assistantIndex + 1, assistantIndex + 1 + calls.length).map((message) => message.tool_call_id),
    calls,
  );
  assert.equal(chat.messages.at(-1).content, 'Tool loaded.\nTool loaded.');
});

test('Claude 可通过代理使用 OpenAI Chat 流式模型', async () => {
  let forwardedBody;
  const upstream = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    forwardedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end([
      'data: {"choices":[{"delta":{"role":"assistant","content":"你好"}}]}',
      '',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_file","arguments":"{\\"path\\":\\"a\\"}"}}]},"finish_reason":"tool_calls"}]}',
      '',
      'data: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":3}}',
      '',
      'data: [DONE]',
      '',
    ].join('\n'));
  });
  await listen(upstream);
  const proxy = await startAnthropicChatProxy({ baseUrl: `http://127.0.0.1:${upstream.address().port}/v1` }, 'upstream-key');
  try {
    const response = await fetch(`${proxy.baseUrl}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${proxy.apiKey}` },
      body: JSON.stringify({
        model: 'chat-model',
        messages: [{ role: 'user', content: 'hello' }],
        max_tokens: 1024,
        stream: true,
      }),
    });
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.equal(forwardedBody.messages[0].content, 'hello');
    assert.match(body, /message_start/);
    assert.match(body, /text_delta/);
    assert.match(body, /tool_use/);
    assert.match(body, /input_json_delta/);
    assert.match(body, /message_stop/);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});

test('Codex 与 DSH 可通过代理使用 Anthropic Messages 流式模型', async () => {
  let forwardedBody;
  const upstream = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    forwardedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end([
      'event: message_start',
      'data: {"type":"message_start","message":{"model":"claude-custom","usage":{"input_tokens":2,"output_tokens":0}}}',
      '',
      'event: content_block_start',
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"call_1","name":"read_file","input":{}}}',
      '',
      'event: content_block_delta',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a\\"}"}}',
      '',
      'event: message_delta',
      'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":3}}',
      '',
      'event: message_stop',
      'data: {"type":"message_stop"}',
      '',
    ].join('\n'));
  });
  await listen(upstream);
  const proxy = await startChatAnthropicProxy({ baseUrl: `http://127.0.0.1:${upstream.address().port}/v1` }, 'upstream-key');
  try {
    const response = await fetch(`${proxy.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${proxy.apiKey}` },
      body: JSON.stringify({
        model: 'claude-custom',
        messages: [{ role: 'user', content: 'hello' }],
        max_tokens: 1024,
        stream: true,
      }),
    });
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.equal(forwardedBody.messages[0].content[0].text, 'hello');
    assert.match(body, /chat\.completion\.chunk/);
    assert.match(body, /tool_calls/);
    assert.match(body, /read_file/);
    assert.match(body, /tool_calls/);
    assert.match(body, /\[DONE\]/);
  } finally {
    await proxy.close();
    await close(upstream);
  }
});
