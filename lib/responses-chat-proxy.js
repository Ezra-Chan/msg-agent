'use strict';

const http = require('http');
const { randomUUID } = require('crypto');

function textFromContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part && ['input_text', 'output_text', 'text'].includes(part.type))
    .map((part) => part.text || '')
    .join('\n');
}

function responsesToChat(body) {
  const messages = [];
  if (body.instructions) messages.push({ role: 'system', content: body.instructions });
  for (const item of Array.isArray(body.input) ? body.input : []) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'message' || item.role) {
      messages.push({ role: item.role || 'user', content: textFromContent(item.content) });
    } else if (item.type === 'function_call') {
      messages.push({
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: item.call_id || item.id,
          type: 'function',
          function: { name: item.name, arguments: item.arguments || '{}' },
        }],
      });
    } else if (item.type === 'function_call_output') {
      messages.push({ role: 'tool', tool_call_id: item.call_id, content: textFromContent(item.output) || String(item.output || '') });
    }
  }
  return {
    model: body.model,
    messages,
    stream: body.stream !== false,
    stream_options: { include_usage: true },
    ...(body.max_output_tokens ? { max_tokens: body.max_output_tokens } : {}),
    ...(body.temperature != null ? { temperature: body.temperature } : {}),
    ...(body.top_p != null ? { top_p: body.top_p } : {}),
    ...(Array.isArray(body.tools) && body.tools.length ? {
      tools: body.tools.filter((tool) => tool.type === 'function').map((tool) => ({
        type: 'function',
        function: { name: tool.name, description: tool.description, parameters: tool.parameters || {} },
      })),
      tool_choice: body.tool_choice || 'auto',
    } : {}),
  };
}

function responseEnvelope(id, model, output, usage, status = 'completed') {
  return {
    id,
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    status,
    error: null,
    incomplete_details: null,
    instructions: null,
    max_output_tokens: null,
    model,
    output,
    parallel_tool_calls: true,
    previous_response_id: null,
    reasoning: { effort: null, summary: null },
    store: false,
    temperature: null,
    text: { format: { type: 'text' } },
    tool_choice: 'auto',
    tools: [],
    top_p: null,
    truncation: 'disabled',
    usage: usage || null,
    user: null,
    metadata: {},
  };
}

function normalizeUsage(usage) {
  if (!usage) return null;
  const inputTokens = Number(usage.prompt_tokens || 0);
  const outputTokens = Number(usage.completion_tokens || 0);
  return {
    input_tokens: inputTokens,
    input_tokens_details: { cached_tokens: Number(usage.prompt_tokens_details?.cached_tokens || 0) },
    output_tokens: outputTokens,
    output_tokens_details: { reasoning_tokens: Number(usage.completion_tokens_details?.reasoning_tokens || 0) },
    total_tokens: Number(usage.total_tokens || inputTokens + outputTokens),
  };
}

function writeEvent(response, event) {
  response.write(`data: ${JSON.stringify(event)}\n\n`);
}

async function proxyStreamingResponse(upstream, response, model) {
  const responseId = `resp_${randomUUID().replace(/-/g, '')}`;
  const messageId = `msg_${randomUUID().replace(/-/g, '')}`;
  const output = [];
  const toolCalls = new Map();
  let text = '';
  let usage = null;
  let buffer = '';
  let textStarted = false;

  writeEvent(response, { type: 'response.created', response: responseEnvelope(responseId, model, [], null, 'in_progress') });

  function ensureTextStarted() {
    if (textStarted) return;
    textStarted = true;
    writeEvent(response, {
      type: 'response.output_item.added', response_id: responseId, output_index: 0,
      item: { id: messageId, type: 'message', status: 'in_progress', role: 'assistant', content: [] },
    });
    writeEvent(response, {
      type: 'response.content_part.added', response_id: responseId, item_id: messageId,
      output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] },
    });
  }

  function handleChunk(chunk) {
    usage = normalizeUsage(chunk.usage) || usage;
    const delta = chunk.choices?.[0]?.delta || {};
    if (delta.content) {
      ensureTextStarted();
      text += delta.content;
      writeEvent(response, {
        type: 'response.output_text.delta', response_id: responseId, item_id: messageId,
        output_index: 0, content_index: 0, delta: delta.content,
      });
    }
    for (const call of delta.tool_calls || []) {
      const index = Number(call.index || 0);
      let current = toolCalls.get(index);
      if (!current) {
        current = {
          id: `fc_${randomUUID().replace(/-/g, '')}`,
          call_id: call.id || `call_${randomUUID().replace(/-/g, '')}`,
          name: call.function?.name || '',
          arguments: '',
          output_index: textStarted ? index + 1 : index,
        };
        toolCalls.set(index, current);
        writeEvent(response, {
          type: 'response.output_item.added', response_id: responseId, output_index: current.output_index,
          item: { id: current.id, type: 'function_call', status: 'in_progress', arguments: '', call_id: current.call_id, name: current.name },
        });
      }
      if (call.function?.name) current.name = call.function.name;
      if (call.function?.arguments) {
        current.arguments += call.function.arguments;
        writeEvent(response, {
          type: 'response.function_call_arguments.delta', response_id: responseId,
          item_id: current.id, output_index: current.output_index, delta: call.function.arguments,
        });
      }
    }
  }

  for await (const chunk of upstream.body) {
    buffer += Buffer.from(chunk).toString('utf8');
    let boundary;
    while ((boundary = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, boundary).trim();
      buffer = buffer.slice(boundary + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try { handleChunk(JSON.parse(data)); } catch (_) {}
    }
  }

  if (textStarted) {
    const item = { id: messageId, type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] };
    output.push(item);
    writeEvent(response, { type: 'response.output_text.done', response_id: responseId, item_id: messageId, output_index: 0, content_index: 0, text });
    writeEvent(response, { type: 'response.content_part.done', response_id: responseId, item_id: messageId, output_index: 0, content_index: 0, part: item.content[0] });
    writeEvent(response, { type: 'response.output_item.done', response_id: responseId, output_index: 0, item });
  }
  for (const call of toolCalls.values()) {
    const item = { id: call.id, type: 'function_call', status: 'completed', arguments: call.arguments, call_id: call.call_id, name: call.name };
    output.push(item);
    writeEvent(response, { type: 'response.function_call_arguments.done', response_id: responseId, item_id: call.id, output_index: call.output_index, arguments: call.arguments });
    writeEvent(response, { type: 'response.output_item.done', response_id: responseId, output_index: call.output_index, item });
  }
  writeEvent(response, { type: 'response.completed', response: responseEnvelope(responseId, model, output, usage) });
  response.end('data: [DONE]\n\n');
}

async function handleRequest(request, response, provider, apiKey, localToken) {
  if (request.method !== 'POST' || !request.url?.endsWith('/responses')) {
    response.writeHead(404).end();
    return;
  }
  if (request.headers.authorization !== `Bearer ${localToken}`) {
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'Unauthorized', type: 'authentication_error' } }));
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch (_) { response.writeHead(400).end('Invalid JSON'); return; }

  const upstream = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify(responsesToChat(body)),
  });
  if (!upstream.ok) {
    const errorBody = await upstream.text();
    response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json' });
    response.end(errorBody);
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  await proxyStreamingResponse(upstream, response, body.model);
}

function sanitizeResponsesRequest(body) {
  let removedTools = 0;
  let removedNestedTools = 0;

  if (Array.isArray(body.tools)) {
    const tools = body.tools.filter((tool) => tool && ['function', 'custom'].includes(tool.type));
    removedTools = body.tools.length - tools.length;
    body.tools = tools;
  }

  const stripNestedTools = (value) => {
    if (!value || typeof value !== 'object') return;
    if (['tool_search_output', 'tool_search_call_output'].includes(value.type) && Array.isArray(value.tools)) {
      removedNestedTools += value.tools.length;
      delete value.tools;
    }
    for (const child of Array.isArray(value) ? value : Object.values(value)) stripNestedTools(child);
  };
  stripNestedTools(body.input);

  return { body, removedTools, removedNestedTools };
}

async function handleResponsesPassthrough(request, response, provider, apiKey, localToken) {
  if (request.method !== 'POST' || !request.url?.includes('/responses')) {
    response.writeHead(404).end();
    return;
  }
  if (request.headers.authorization !== `Bearer ${localToken}`) {
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'Unauthorized', type: 'authentication_error' } }));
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
  sanitizeResponsesRequest(body);

  const suffix = request.url.slice(request.url.indexOf('/responses'));
  const upstream = await fetch(`${provider.baseUrl}${suffix}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const headers = {};
  for (const [key, value] of upstream.headers) {
    if (!['content-encoding', 'content-length', 'transfer-encoding'].includes(key)) headers[key] = value;
  }
  response.writeHead(upstream.status, headers);
  if (!upstream.body) {
    response.end();
    return;
  }
  for await (const chunk of upstream.body) response.write(chunk);
  response.end();
}

function startLocalProxy(handler, provider, apiKey) {
  return new Promise((resolve, reject) => {
    const localToken = randomUUID();
    const server = http.createServer((request, response) => {
      handler(request, response, provider, apiKey, localToken).catch((error) => {
        if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: error.message, type: 'proxy_error' } }));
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

function startResponsesChatProxy(provider, apiKey) {
  return startLocalProxy(handleRequest, provider, apiKey);
}

function startResponsesCompatibilityProxy(provider, apiKey) {
  return startLocalProxy(handleResponsesPassthrough, provider, apiKey);
}

module.exports = {
  responsesToChat,
  sanitizeResponsesRequest,
  startResponsesChatProxy,
  startResponsesCompatibilityProxy,
};
