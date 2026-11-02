'use strict';

const http = require('http');
const { randomUUID } = require('crypto');
const { fetchWithProviderFailover } = require('./provider-failover');

function textContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block?.type === 'text' || typeof block === 'string')
    .map((block) => typeof block === 'string' ? block : block.text || '')
    .join('\n');
}

function anthropicToChat(body) {
  const messages = [];
  const system = textContent(body.system);
  if (system) messages.push({ role: 'system', content: system });

  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    const blocks = Array.isArray(message.content) ? message.content : null;
    if (!blocks) {
      messages.push({ role: message.role || 'user', content: String(message.content || '') });
      continue;
    }

    const text = textContent(blocks);
    const toolCalls = blocks
      .filter((block) => block?.type === 'tool_use' && block.name)
      .map((block) => ({
        id: block.id || `call_${randomUUID().replace(/-/g, '')}`,
        type: 'function',
        function: { name: block.name, arguments: JSON.stringify(block.input || {}) },
      }));
    const toolResults = blocks.filter((block) => block?.type === 'tool_result');

    if (!toolResults.length) {
      messages.push({
        role: message.role || 'user',
        content: text || (toolCalls.length ? null : ''),
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      });
      continue;
    }
    // OpenAI 兼容接口要求 assistant(tool_calls) 后紧跟 tool 消息；Claude Code 的
    // ToolSearch 会往 tool_result 消息里追加文本块（如 "Tool loaded."），这类文本
    // 必须放到所有 tool 消息之后，否则中间插入 user 文本会让网关报 tool_calls 缺响应。
    if (toolCalls.length) {
      messages.push({ role: message.role || 'assistant', content: null, tool_calls: toolCalls });
    }
    for (const result of toolResults) {
      messages.push({
        role: 'tool',
        tool_call_id: result.tool_use_id,
        content: textContent(result.content) || String(result.content || ''),
      });
    }
    if (text.trim()) messages.push({ role: message.role || 'user', content: text });
  }

  let toolChoice = body.tool_choice;
  if (toolChoice?.type === 'tool' && toolChoice.name) {
    toolChoice = { type: 'function', function: { name: toolChoice.name } };
  } else if (toolChoice?.type === 'any') {
    toolChoice = 'required';
  } else if (toolChoice?.type === 'auto') {
    toolChoice = 'auto';
  }

  return {
    model: body.model,
    messages,
    stream: body.stream !== false,
    stream_options: { include_usage: true },
    max_tokens: body.max_tokens,
    ...(body.temperature != null ? { temperature: body.temperature } : {}),
    ...(body.top_p != null ? { top_p: body.top_p } : {}),
    ...(Array.isArray(body.stop_sequences) ? { stop: body.stop_sequences } : {}),
    ...(Array.isArray(body.tools) && body.tools.length ? {
      tools: body.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.input_schema || { type: 'object', properties: {} },
        },
      })),
      tool_choice: toolChoice || 'auto',
    } : {}),
  };
}

function chatToAnthropic(body) {
  const system = [];
  const messages = [];
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    if (message.role === 'system' || message.role === 'developer') {
      const text = textContent(message.content);
      if (text) system.push(text);
      continue;
    }
    if (message.role === 'tool') {
      messages.push({
        role: 'user',
        content: [{
          type: 'tool_result',
          tool_use_id: message.tool_call_id,
          content: textContent(message.content) || String(message.content || ''),
        }],
      });
      continue;
    }

    const content = [];
    const text = textContent(message.content);
    if (text) content.push({ type: 'text', text });
    for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
      if (call?.type !== 'function' || !call.function?.name) continue;
      let input = {};
      try { input = JSON.parse(call.function.arguments || '{}'); } catch (_) {}
      content.push({
        type: 'tool_use',
        id: call.id || `call_${randomUUID().replace(/-/g, '')}`,
        name: call.function.name,
        input,
      });
    }
    messages.push({ role: message.role === 'assistant' ? 'assistant' : 'user', content: content.length ? content : '' });
  }

  let toolChoice = body.tool_choice;
  if (toolChoice?.type === 'function' && toolChoice.function?.name) {
    toolChoice = { type: 'tool', name: toolChoice.function.name };
  } else if (toolChoice === 'required') {
    toolChoice = { type: 'any' };
  } else if (toolChoice === 'auto') {
    toolChoice = { type: 'auto' };
  } else {
    toolChoice = undefined;
  }

  return {
    model: body.model,
    messages,
    max_tokens: body.max_completion_tokens || body.max_tokens || 4096,
    stream: body.stream !== false,
    ...(system.length ? { system: system.join('\n\n') } : {}),
    ...(body.temperature != null ? { temperature: body.temperature } : {}),
    ...(body.top_p != null ? { top_p: body.top_p } : {}),
    ...(body.stop ? { stop_sequences: Array.isArray(body.stop) ? body.stop : [body.stop] } : {}),
    ...(Array.isArray(body.tools) && body.tools.length ? {
      tools: body.tools
        .filter((tool) => tool?.type === 'function' && tool.function?.name)
        .map((tool) => ({
          name: tool.function.name,
          description: tool.function.description,
          input_schema: tool.function.parameters || { type: 'object', properties: {} },
        })),
      ...(toolChoice ? { tool_choice: toolChoice } : {}),
    } : {}),
  };
}

function anthropicMessageFromChat(body, fallbackModel) {
  const choice = body.choices?.[0] || {};
  const message = choice.message || {};
  const content = [];
  if (message.content) content.push({ type: 'text', text: message.content });
  for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
    let input = {};
    try { input = JSON.parse(call.function?.arguments || '{}'); } catch (_) {}
    content.push({
      type: 'tool_use',
      id: call.id || `call_${randomUUID().replace(/-/g, '')}`,
      name: call.function?.name || '',
      input,
    });
  }
  return {
    id: body.id || `msg_${randomUUID().replace(/-/g, '')}`,
    type: 'message',
    role: 'assistant',
    model: body.model || fallbackModel,
    content,
    stop_reason: message.tool_calls?.length ? 'tool_use' : 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: Number(body.usage?.prompt_tokens || 0),
      output_tokens: Number(body.usage?.completion_tokens || 0),
    },
  };
}

function chatCompletionFromAnthropic(body, fallbackModel) {
  const text = [];
  const toolCalls = [];
  for (const block of Array.isArray(body.content) ? body.content : []) {
    if (block?.type === 'text') text.push(block.text || '');
    if (block?.type === 'tool_use') {
      toolCalls.push({
        id: block.id,
        type: 'function',
        function: { name: block.name, arguments: JSON.stringify(block.input || {}) },
      });
    }
  }
  return {
    id: `chatcmpl_${randomUUID().replace(/-/g, '')}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: body.model || fallbackModel,
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: text.join('') || null,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      },
      finish_reason: toolCalls.length ? 'tool_calls' : 'stop',
    }],
    usage: {
      prompt_tokens: Number(body.usage?.input_tokens || 0),
      completion_tokens: Number(body.usage?.output_tokens || 0),
      total_tokens: Number(body.usage?.input_tokens || 0) + Number(body.usage?.output_tokens || 0),
    },
  };
}

function writeAnthropicEvent(response, type, data) {
  response.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
}

function writeChatEvent(response, data) {
  response.write(`data: ${JSON.stringify(data)}\n\n`);
}

async function readSse(stream, onEvent) {
  let buffer = '';
  const consume = (block) => {
    const lines = block.split(/\r?\n/);
    const event = lines.find((line) => line.startsWith('event:'))?.slice(6).trim() || '';
    const data = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n');
    if (!data || data === '[DONE]') return;
    try { onEvent(JSON.parse(data), event); } catch (_) {}
  };
  for await (const chunk of stream || []) {
    buffer += Buffer.from(chunk).toString('utf8');
    let boundary;
    while ((boundary = buffer.search(/\r?\n\r?\n/)) >= 0) {
      const separator = buffer.slice(boundary).match(/^\r?\n\r?\n/)?.[0] || '\n\n';
      consume(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + separator.length);
    }
  }
  if (buffer.trim()) consume(buffer);
}

async function chatStreamToAnthropic(upstream, response, model) {
  const messageId = `msg_${randomUUID().replace(/-/g, '')}`;
  let textIndex = null;
  let nextIndex = 0;
  let stopReason = 'end_turn';
  let usage = { input_tokens: 0, output_tokens: 0 };
  const toolCalls = new Map();
  writeAnthropicEvent(response, 'message_start', {
    type: 'message_start',
    message: { id: messageId, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage },
  });
  await readSse(upstream.body, (chunk) => {
    if (chunk.usage) {
      usage = {
        input_tokens: Number(chunk.usage.prompt_tokens || 0),
        output_tokens: Number(chunk.usage.completion_tokens || 0),
      };
    }
    const choice = chunk.choices?.[0];
    if (!choice) return;
    const delta = choice.delta || {};
    if (delta.content) {
      if (textIndex == null) {
        textIndex = nextIndex++;
        writeAnthropicEvent(response, 'content_block_start', {
          type: 'content_block_start', index: textIndex, content_block: { type: 'text', text: '' },
        });
      }
      writeAnthropicEvent(response, 'content_block_delta', {
        type: 'content_block_delta', index: textIndex, delta: { type: 'text_delta', text: delta.content },
      });
    }
    for (const call of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      const key = Number(call.index || 0);
      let current = toolCalls.get(key);
      if (!current) {
        current = { index: nextIndex++, id: call.id || `call_${randomUUID().replace(/-/g, '')}`, name: call.function?.name || '' };
        toolCalls.set(key, current);
        writeAnthropicEvent(response, 'content_block_start', {
          type: 'content_block_start', index: current.index,
          content_block: { type: 'tool_use', id: current.id, name: current.name, input: {} },
        });
      }
      if (call.function?.arguments) {
        writeAnthropicEvent(response, 'content_block_delta', {
          type: 'content_block_delta', index: current.index,
          delta: { type: 'input_json_delta', partial_json: call.function.arguments },
        });
      }
    }
    if (choice.finish_reason === 'tool_calls') stopReason = 'tool_use';
    else if (choice.finish_reason === 'length') stopReason = 'max_tokens';
  });
  if (textIndex != null) writeAnthropicEvent(response, 'content_block_stop', { type: 'content_block_stop', index: textIndex });
  for (const call of toolCalls.values()) {
    writeAnthropicEvent(response, 'content_block_stop', { type: 'content_block_stop', index: call.index });
  }
  writeAnthropicEvent(response, 'message_delta', {
    type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: usage.output_tokens },
  });
  writeAnthropicEvent(response, 'message_stop', { type: 'message_stop' });
  response.end();
}

async function anthropicStreamToChat(upstream, response, fallbackModel) {
  const id = `chatcmpl_${randomUUID().replace(/-/g, '')}`;
  let model = fallbackModel;
  let finishReason = 'stop';
  let usage = null;
  const toolIndexes = new Map();
  const writeChunk = (delta, final = null, chunkUsage = null) => writeChatEvent(response, {
    id,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: final }],
    ...(chunkUsage ? { usage: chunkUsage } : {}),
  });
  writeChunk({ role: 'assistant', content: '' });
  await readSse(upstream.body, (event) => {
    if (event.type === 'message_start') {
      model = event.message?.model || model;
      usage = event.message?.usage || usage;
    } else if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
      const index = toolIndexes.size;
      toolIndexes.set(event.index, index);
      finishReason = 'tool_calls';
      writeChunk({ tool_calls: [{
        index,
        id: event.content_block.id,
        type: 'function',
        function: { name: event.content_block.name, arguments: '' },
      }] });
    } else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
      writeChunk({ content: event.delta.text || '' });
    } else if (event.type === 'content_block_delta' && event.delta?.type === 'input_json_delta') {
      const index = toolIndexes.get(event.index) || 0;
      writeChunk({ tool_calls: [{ index, function: { arguments: event.delta.partial_json || '' } }] });
    } else if (event.type === 'message_delta') {
      if (event.delta?.stop_reason === 'max_tokens') finishReason = 'length';
      if (event.delta?.stop_reason === 'tool_use') finishReason = 'tool_calls';
      usage = { ...(usage || {}), ...(event.usage || {}) };
    }
  });
  const chatUsage = usage ? {
    prompt_tokens: Number(usage.input_tokens || 0),
    completion_tokens: Number(usage.output_tokens || 0),
    total_tokens: Number(usage.input_tokens || 0) + Number(usage.output_tokens || 0),
  } : null;
  writeChunk({}, finishReason, chatUsage);
  response.end('data: [DONE]\n\n');
}

function upstreamHeaders(apiKey, protocol) {
  return {
    'content-type': 'application/json',
    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    ...(protocol === 'anthropic' && apiKey ? { 'x-api-key': apiKey } : {}),
    ...(protocol === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {}),
  };
}

function authorized(request, localToken) {
  return request.headers.authorization === `Bearer ${localToken}` || request.headers['x-api-key'] === localToken;
}

async function requestBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function handleAnthropicRequest(request, response, provider, apiKey, localToken) {
  if (request.method !== 'POST' || !request.url?.includes('/messages')) return response.writeHead(404).end();
  if (!authorized(request, localToken)) return response.writeHead(401).end('Unauthorized');
  let body;
  try { body = await requestBody(request); } catch (_) { return response.writeHead(400).end('Invalid JSON'); }
  const upstream = await fetchWithProviderFailover(provider, apiKey, (candidate, candidateApiKey) => fetch(
    `${candidate.baseUrl.replace(/\/+$/, '')}/chat/completions`,
    { method: 'POST', headers: upstreamHeaders(candidateApiKey, 'openai'), body: JSON.stringify(anthropicToChat(body)) },
  ));
  if (!upstream.ok) return response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json' }).end(await upstream.text());
  if (body.stream === false) {
    response.writeHead(200, { 'content-type': 'application/json' });
    return response.end(JSON.stringify(anthropicMessageFromChat(await upstream.json(), body.model)));
  }
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  return chatStreamToAnthropic(upstream, response, body.model);
}

async function handleChatRequest(request, response, provider, apiKey, localToken) {
  if (request.method !== 'POST' || !request.url?.includes('/chat/completions')) return response.writeHead(404).end();
  if (!authorized(request, localToken)) return response.writeHead(401).end('Unauthorized');
  let body;
  try { body = await requestBody(request); } catch (_) { return response.writeHead(400).end('Invalid JSON'); }
  const upstream = await fetchWithProviderFailover(provider, apiKey, (candidate, candidateApiKey) => fetch(
    `${candidate.baseUrl.replace(/\/+$/, '')}/messages`,
    { method: 'POST', headers: upstreamHeaders(candidateApiKey, 'anthropic'), body: JSON.stringify(chatToAnthropic(body)) },
  ));
  if (!upstream.ok) return response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json' }).end(await upstream.text());
  if (body.stream === false) {
    response.writeHead(200, { 'content-type': 'application/json' });
    return response.end(JSON.stringify(chatCompletionFromAnthropic(await upstream.json(), body.model)));
  }
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  return anthropicStreamToChat(upstream, response, body.model);
}

function startProxy(handler, provider, apiKey) {
  const localToken = randomUUID();
  const server = http.createServer((request, response) => {
    handler(request, response, provider, apiKey, localToken).catch((error) => {
      if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: error.message } }));
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        apiKey: localToken,
        close: () => new Promise((done) => {
          server.close(done);
          server.closeAllConnections?.();
        }),
      });
    });
  });
}

function startAnthropicChatProxy(provider, apiKey) {
  return startProxy(handleAnthropicRequest, provider, apiKey);
}

function startChatAnthropicProxy(provider, apiKey) {
  return startProxy(handleChatRequest, provider, apiKey);
}

module.exports = {
  anthropicToChat,
  chatToAnthropic,
  startAnthropicChatProxy,
  startChatAnthropicProxy,
};
