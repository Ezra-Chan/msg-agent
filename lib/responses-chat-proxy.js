'use strict';

const http = require('http');
const { randomUUID } = require('crypto');
const { StringDecoder } = require('string_decoder');
const { setTimeout: delay } = require('timers/promises');
const { fetchWithProviderFailover } = require('./provider-failover');

const GATEWAY_DESERIALIZATION_ERROR_CODE = 4014;
const REQUEST_TIMEOUT_STATUS = 408;
const MAX_CHAT_REQUEST_RETRIES = 2;
const GATEWAY_RETRY_DELAY_MS = 250;
// Codex 只按 token 估算上下文，base64 图片不计入它的窗口判断；
// 会话里累积的旧截图会让单次请求膨胀到数 MB，网关直接掐断流。
const HISTORY_IMAGE_LIMIT = { count: 4, bytes: 4 * 1024 * 1024 };

async function fetchChatCompletion(provider, apiKey, body, signal) {
  return fetchWithProviderFailover(provider, apiKey, async (candidate, candidateApiKey) => {
    for (let attempt = 0; ; attempt += 1) {
      const upstream = await fetch(`${candidate.baseUrl}/chat/completions`, {
        method: 'POST', signal,
        headers: { 'content-type': 'application/json', ...(candidateApiKey ? { authorization: `Bearer ${candidateApiKey}` } : {}) },
        body: JSON.stringify(body),
      });
      if (attempt >= MAX_CHAT_REQUEST_RETRIES) return upstream;
      if (upstream.status !== REQUEST_TIMEOUT_STATUS) {
        if (upstream.status !== 400) return upstream;
        let error;
        try { error = await upstream.clone().json(); } catch (_) { return upstream; }
        if (Number(error?.code ?? error?.error?.code) !== GATEWAY_DESERIALIZATION_ERROR_CODE) return upstream;
      }
      await upstream.body?.cancel();
      await delay(GATEWAY_RETRY_DELAY_MS * (attempt + 1), undefined, { signal });
    }
  });
}

function textFromContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part && ['input_text', 'output_text', 'text'].includes(part.type))
    .map((part) => part.text || '')
    .join('\n');
}

function imageUrlOf(part) {
  const value = part?.image_url ?? part?.url;
  if (!value) return '';
  return typeof value === 'string' ? value : String(value.url || '');
}

function isImagePart(part) {
  return !!part && ['input_image', 'image_url'].includes(part.type) && !!imageUrlOf(part);
}

function hasImageContent(content) {
  if (Array.isArray(content)) return content.some(isImagePart);
  return isImagePart(content);
}

const CHAT_IMAGE_DETAILS = new Set(['auto', 'low', 'high']);

function chatImageDetail(detail) {
  const value = String(detail || '').toLowerCase();
  if (value === 'original') return 'high';
  return CHAT_IMAGE_DETAILS.has(value) ? value : '';
}

// OpenAI Chat 的图片消息只有 image_url 一种写法；Responses 的 input_image 需要转换。
function chatPartsFromContent(content) {
  const list = Array.isArray(content) ? content : (content && typeof content === 'object' && content.type ? [content] : null);
  if (!list) return null;
  const parts = [];
  for (const part of list) {
    if (!part) continue;
    if (['input_text', 'output_text', 'text'].includes(part.type) && part.text) {
      parts.push({ type: 'text', text: part.text });
    } else if (isImagePart(part)) {
      const detail = chatImageDetail(part.detail);
      parts.push({ type: 'image_url', image_url: { url: imageUrlOf(part), ...(detail ? { detail } : {}) } });
    }
  }
  return parts.length ? parts : null;
}

function outputText(output) {
  const text = textFromContent(output);
  if (text) return text;
  if (typeof output === 'string') return output;
  try { return JSON.stringify(output ?? ''); } catch (_) { return String(output ?? ''); }
}

// 部分网关（如 JoyCode）的 Responses 接口不支持图片，带图时必须回退到 Chat 协议。
function requestHasImages(body) {
  for (const item of Array.isArray(body?.input) ? body.input : []) {
    if (!item || typeof item !== 'object') continue;
    if (hasImageContent(item.content)) return true;
    if (item.type === 'function_call_output' && hasImageContent(item.output)) return true;
  }
  return false;
}

// 从最新往回保留少量历史图片，其余替换成占位文本，避免整段历史把请求撑爆。
function trimHistoryImages(body, limit = HISTORY_IMAGE_LIMIT) {
  const input = Array.isArray(body?.input) ? body.input : [];
  let kept = 0;
  let bytes = 0;
  let dropped = 0;
  for (let index = input.length - 1; index >= 0; index -= 1) {
    const item = input[index];
    if (!item || typeof item !== 'object') continue;
    for (const key of ['output', 'content']) {
      const parts = item[key];
      if (!Array.isArray(parts) || !parts.some(isImagePart)) continue;
      item[key] = parts.filter((part) => {
        if (!isImagePart(part)) return true;
        const size = imageUrlOf(part).length;
        if (kept < limit.count && bytes + size <= limit.bytes) { kept += 1; bytes += size; return true; }
        dropped += 1;
        return false;
      });
      if (!item[key].length) item[key] = key === 'output'
        ? '[历史图片已省略]'
        : [{ type: 'input_text', text: '[历史图片已省略]' }];
    }
  }
  return { kept, dropped };
}

function responsesToChat(body) {
  const messages = [];
  if (body.instructions) messages.push({ role: 'system', content: body.instructions });
  const inputItems = Array.isArray(body.input) ? body.input : [];
  let assistant = null;
  const toolOutputs = new Set();
  const pendingCallIds = [];
  const pendingImageParts = [];
  const flushToolCalls = () => {
    if (!assistant) return;
    messages.push(assistant);
    assistant = null;
  };
  // 并行工具调用的图片结果必须排在全部 tool 消息之后，否则网关会判定
  // “tool call result does not follow tool call”。
  const flushToolImages = () => {
    if (!pendingImageParts.length) return;
    messages.push({ role: 'user', content: [{ type: 'text', text: '以下是工具读取到的图片：' }, ...pendingImageParts.splice(0)] });
  };
  for (const item of inputItems) {
    if (!item || typeof item !== 'object') continue;
    if (item.type !== 'function_call_output') flushToolImages();
    if (item.type === 'reasoning') {
      flushToolCalls();
      assistant = { role: 'assistant', content: null, reasoning_content: reasoningFromItem(item) };
    } else if (item.type === 'message' || item.role) {
      const role = item.role === 'developer' ? 'system' : item.role || 'user';
      if (role === 'assistant') {
        assistant ||= { role, content: null };
        const text = textFromContent(item.content);
        assistant.content = assistant.content ? `${assistant.content}\n${text}` : text;
      } else {
        flushToolCalls();
        const parts = chatPartsFromContent(item.content);
        messages.push({ role, content: parts && parts.some((part) => part.type === 'image_url') ? parts : textFromContent(item.content) });
      }
    } else if (item.type === 'function_call') {
      const callId = item.call_id || item.id;
      pendingCallIds.push(callId);
      assistant ||= { role: 'assistant', content: null };
      assistant.tool_calls ||= [];
      assistant.tool_calls.push({
        id: callId,
        type: 'function',
        function: { name: item.name, arguments: item.arguments || '{}' },
      });
    } else if (item.type === 'function_call_output') {
      flushToolCalls();
      toolOutputs.add(item.call_id);
      if (hasImageContent(item.output)) {
        const parts = chatPartsFromContent(item.output) || [];
        const text = parts.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
        messages.push({ role: 'tool', tool_call_id: item.call_id, content: text || '图片已读取' });
        pendingImageParts.push(...parts.filter((part) => part.type === 'image_url'));
      } else {
        messages.push({ role: 'tool', tool_call_id: item.call_id, content: outputText(item.output) });
      }
    }
  }
  flushToolCalls();
  for (const callId of pendingCallIds) {
    if (!toolOutputs.has(callId)) messages.push({ role: 'tool', tool_call_id: callId, content: '' });
  }
  flushToolImages();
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

function reasoningFromItem(item) {
  const content = Array.isArray(item.content) ? item.content : [];
  const summary = Array.isArray(item.summary) ? item.summary : [];
  const parts = content.some((part) => part?.type === 'reasoning_text') ? content : summary;
  return parts.filter((part) => ['reasoning_text', 'summary_text'].includes(part?.type)).map((part) => part.text || '').join('');
}

function chatContentToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part && ['text', 'input_text', 'output_text'].includes(part.type))
    .map((part) => part.text || '')
    .join('\n');
}

function chatToResponses(body) {
  const instructions = [];
  const input = [];
  const pendingToolCalls = new Map();
  const flushToolCalls = () => {
    if (!pendingToolCalls.size) return;
    input.push(...pendingToolCalls.values());
    pendingToolCalls.clear();
  };
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    if (!message || typeof message !== 'object') continue;
    if (message.role === 'system' || message.role === 'developer') {
      const text = chatContentToText(message.content);
      if (text) instructions.push(text);
      continue;
    }
    if (message.role === 'tool') {
      flushToolCalls();
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call_id,
        output: chatContentToText(message.content),
      });
      continue;
    }
    if (message.role === 'assistant' && typeof message.reasoning_content === 'string') {
      input.push({ type: 'reasoning', summary: [{ type: 'summary_text', text: message.reasoning_content }] });
    }
    const text = chatContentToText(message.content);
    if (text) {
      flushToolCalls();
      input.push({ role: message.role || 'user', content: text });
    }
    for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
      if (call?.type !== 'function' || !call.function?.name) continue;
      input.push({
        type: 'function_call',
        call_id: call.id,
        name: call.function.name,
        arguments: call.function.arguments || '{}',
      });
    }
  }

  let toolChoice = body.tool_choice;
  if (toolChoice?.type === 'function' && toolChoice.function?.name) {
    toolChoice = { type: 'function', name: toolChoice.function.name };
  }

  return {
    model: body.model,
    input,
    stream: body.stream !== false,
    ...(instructions.length ? { instructions: instructions.join('\n\n') } : {}),
    ...(body.max_completion_tokens || body.max_tokens
      ? { max_output_tokens: body.max_completion_tokens || body.max_tokens }
      : {}),
    ...(body.temperature != null ? { temperature: body.temperature } : {}),
    ...(body.top_p != null ? { top_p: body.top_p } : {}),
    ...(body.parallel_tool_calls != null ? { parallel_tool_calls: body.parallel_tool_calls } : {}),
    ...(body.reasoning_effort ? { reasoning: { effort: body.reasoning_effort } } : {}),
    ...(Array.isArray(body.tools) && body.tools.length ? {
      tools: body.tools.filter((tool) => tool?.type === 'function' && tool.function?.name).map((tool) => ({
        type: 'function',
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters || {},
        strict: tool.function.strict,
      })),
      tool_choice: toolChoice || 'auto',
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

function normalizeChatUsage(usage) {
  if (!usage) return null;
  const promptTokens = Number(usage.input_tokens || 0);
  const completionTokens = Number(usage.output_tokens || 0);
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: Number(usage.total_tokens || promptTokens + completionTokens),
    prompt_tokens_details: { cached_tokens: Number(usage.input_tokens_details?.cached_tokens || 0) },
    completion_tokens_details: { reasoning_tokens: Number(usage.output_tokens_details?.reasoning_tokens || 0) },
  };
}

function writeEvent(response, event) {
  response.write(`data: ${JSON.stringify(event)}\n\n`);
}

async function proxyStreamingResponse(upstream, response, model) {
  const responseId = `resp_${randomUUID().replace(/-/g, '')}`;
  const messageId = `msg_${randomUUID().replace(/-/g, '')}`;
  const reasoningId = `rs_${randomUUID().replace(/-/g, '')}`;
  const output = [];
  const toolCalls = new Map();
  const decoder = new StringDecoder('utf8');
  let text = '';
  let reasoning = '';
  let usage = null;
  let buffer = '';
  let textStarted = false;
  let textIndex = null;
  let reasoningIndex = null;
  let streamFinished = false;

  writeEvent(response, { type: 'response.created', response: responseEnvelope(responseId, model, [], null, 'in_progress') });

  function ensureTextStarted() {
    if (textStarted) return;
    textStarted = true;
    textIndex = output.length;
    output.push(null);
    writeEvent(response, {
      type: 'response.output_item.added', response_id: responseId, output_index: textIndex,
      item: { id: messageId, type: 'message', status: 'in_progress', role: 'assistant', content: [] },
    });
    writeEvent(response, {
      type: 'response.content_part.added', response_id: responseId, item_id: messageId,
      output_index: textIndex, content_index: 0, part: { type: 'output_text', text: '', annotations: [] },
    });
  }

  function handleChunk(chunk) {
    if (chunk.error) {
      const error = new Error(chunk.error.message || JSON.stringify(chunk.error));
      error.statusCode = Number(chunk.error.status || chunk.error.statusCode) || 502;
      error.code = chunk.error.code;
      throw error;
    }
    if (chunk.choices?.[0]?.finish_reason) streamFinished = true;
    usage = normalizeUsage(chunk.usage) || usage;
    const delta = chunk.choices?.[0]?.delta || {};
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      if (reasoningIndex === null) {
        reasoningIndex = output.length;
        output.push(null);
        writeEvent(response, {
          type: 'response.output_item.added', response_id: responseId, output_index: reasoningIndex,
          item: { id: reasoningId, type: 'reasoning', summary: [] },
        });
        writeEvent(response, {
          type: 'response.reasoning_summary_part.added', response_id: responseId, item_id: reasoningId,
          output_index: reasoningIndex, summary_index: 0, part: { type: 'summary_text', text: '' },
        });
      }
      reasoning += delta.reasoning_content;
      writeEvent(response, {
        type: 'response.reasoning_summary_text.delta', response_id: responseId, item_id: reasoningId,
        output_index: reasoningIndex, summary_index: 0, delta: delta.reasoning_content,
      });
    }
    if (delta.content) {
      ensureTextStarted();
      text += delta.content;
      writeEvent(response, {
        type: 'response.output_text.delta', response_id: responseId, item_id: messageId,
        output_index: textIndex, content_index: 0, delta: delta.content,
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
          output_index: output.length,
        };
        output.push(null);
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

  function consume(data) {
    buffer += data;
    let boundary;
    while ((boundary = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, boundary).trim();
      buffer = buffer.slice(boundary + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') streamFinished = true;
      if (!data || data === '[DONE]') continue;
      let chunk;
      try { chunk = JSON.parse(data); } catch (_) { continue; }
      handleChunk(chunk);
    }
  }
  for await (const chunk of upstream.body) consume(decoder.write(Buffer.from(chunk)));
  consume(`${decoder.end()}\n`);
  if (!streamFinished) throw new Error('stream closed before response.completed');

  if (reasoningIndex !== null) {
    const part = { type: 'summary_text', text: reasoning };
    const item = { id: reasoningId, type: 'reasoning', summary: [part] };
    output[reasoningIndex] = item;
    writeEvent(response, { type: 'response.reasoning_summary_text.done', response_id: responseId, item_id: reasoningId, output_index: reasoningIndex, summary_index: 0, text: reasoning });
    writeEvent(response, { type: 'response.reasoning_summary_part.done', response_id: responseId, item_id: reasoningId, output_index: reasoningIndex, summary_index: 0, part });
    writeEvent(response, { type: 'response.output_item.done', response_id: responseId, output_index: reasoningIndex, item });
  }
  if (textStarted) {
    const item = { id: messageId, type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] };
    output[textIndex] = item;
    writeEvent(response, { type: 'response.output_text.done', response_id: responseId, item_id: messageId, output_index: textIndex, content_index: 0, text });
    writeEvent(response, { type: 'response.content_part.done', response_id: responseId, item_id: messageId, output_index: textIndex, content_index: 0, part: item.content[0] });
    writeEvent(response, { type: 'response.output_item.done', response_id: responseId, output_index: textIndex, item });
  }
  for (const call of toolCalls.values()) {
    const item = { id: call.id, type: 'function_call', status: 'completed', arguments: call.arguments, call_id: call.call_id, name: call.name };
    output[call.output_index] = item;
    writeEvent(response, { type: 'response.function_call_arguments.done', response_id: responseId, item_id: call.id, output_index: call.output_index, arguments: call.arguments });
    writeEvent(response, { type: 'response.output_item.done', response_id: responseId, output_index: call.output_index, item });
  }
  writeEvent(response, { type: 'response.completed', response: responseEnvelope(responseId, model, output, usage) });
  response.end('data: [DONE]\n\n');
}

function chatCompletionFromResponse(body, fallbackModel) {
  const text = [];
  const reasoning = [];
  const toolCalls = [];
  for (const item of Array.isArray(body.output) ? body.output : []) {
    if (item?.type === 'message') {
      for (const part of Array.isArray(item.content) ? item.content : []) {
        if (part?.type === 'output_text' && part.text) text.push(part.text);
        if (part?.type === 'refusal' && part.refusal) text.push(part.refusal);
      }
    } else if (item?.type === 'reasoning') {
      reasoning.push(reasoningFromItem(item));
    } else if (item?.type === 'function_call') {
      toolCalls.push({
        id: item.call_id || item.id,
        type: 'function',
        function: { name: item.name, arguments: item.arguments || '{}' },
      });
    }
  }
  return {
    id: body.id || `chatcmpl_${randomUUID().replace(/-/g, '')}`,
    object: 'chat.completion',
    created: body.created_at || Math.floor(Date.now() / 1000),
    model: body.model || fallbackModel,
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: text.join('') || null,
        ...(reasoning.length ? { reasoning_content: reasoning.join('') } : {}),
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      },
      finish_reason: toolCalls.length ? 'tool_calls' : 'stop',
    }],
    usage: normalizeChatUsage(body.usage),
  };
}

async function proxyResponsesStreamingResponse(upstream, response, fallbackModel) {
  let responseId = `chatcmpl_${randomUUID().replace(/-/g, '')}`;
  let model = fallbackModel;
  let created = Math.floor(Date.now() / 1000);
  let usage = null;
  let buffer = '';
  let roleSent = false;
  let finishReason = 'stop';
  const toolCalls = new Map();

  function writeChunk(delta, finalReason = null, chunkUsage = null) {
    writeEvent(response, {
      id: responseId,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finalReason }],
      ...(chunkUsage ? { usage: chunkUsage } : {}),
    });
  }

  function ensureRole() {
    if (roleSent) return;
    roleSent = true;
    writeChunk({ role: 'assistant', content: '' });
  }

  function ensureToolCall(item, outputIndex) {
    const key = item.id || String(outputIndex || 0);
    let call = toolCalls.get(key);
    if (call) return call;
    ensureRole();
    call = {
      index: toolCalls.size,
      id: item.call_id || item.id || `call_${randomUUID().replace(/-/g, '')}`,
      name: item.name || '',
      arguments: '',
    };
    toolCalls.set(key, call);
    finishReason = 'tool_calls';
    writeChunk({
      tool_calls: [{
        index: call.index,
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: '' },
      }],
    });
    return call;
  }

  function handleEvent(event) {
    if (event.type === 'response.created' && event.response) {
      responseId = event.response.id || responseId;
      model = event.response.model || model;
      created = event.response.created_at || created;
      ensureRole();
      return;
    }
    if (event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') {
      ensureRole();
      writeChunk({ content: event.delta || '' });
      return;
    }
    if (event.type === 'response.reasoning_summary_text.delta') {
      ensureRole();
      writeChunk({ reasoning_content: event.delta || '' });
      return;
    }
    if (event.type === 'response.output_item.added' && event.item?.type === 'function_call') {
      ensureToolCall(event.item, event.output_index);
      return;
    }
    if (event.type === 'response.function_call_arguments.delta') {
      const call = ensureToolCall({ id: event.item_id }, event.output_index);
      call.arguments += event.delta || '';
      writeChunk({ tool_calls: [{ index: call.index, function: { arguments: event.delta || '' } }] });
      return;
    }
    if (event.type === 'response.output_item.done' && event.item?.type === 'function_call') {
      const call = ensureToolCall(event.item, event.output_index);
      if (!call.name && event.item.name) call.name = event.item.name;
      if (!call.arguments && event.item.arguments) {
        call.arguments = event.item.arguments;
        writeChunk({ tool_calls: [{ index: call.index, function: { arguments: event.item.arguments } }] });
      }
      return;
    }
    if (event.type === 'response.completed' && event.response) {
      responseId = event.response.id || responseId;
      model = event.response.model || model;
      usage = normalizeChatUsage(event.response.usage) || usage;
      if (event.response.status === 'incomplete') finishReason = 'length';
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
      try { handleEvent(JSON.parse(data)); } catch (_) {}
    }
  }

  ensureRole();
  writeChunk({}, finishReason, usage);
  response.end('data: [DONE]\n\n');
}

function isLocalAuthorized(request, localToken, provider, apiKey) {
  const auth = request.headers.authorization || '';
  if (auth === `Bearer ${localToken}`) return true;
  // Codex 通过持久化的钥匙串 provider 认证，发来的是真网关 key（而非本地代理的
  // localToken）。这把 key 就是本代理转发上游时用的凭证，接受它作为客户端凭证即可，
  // 避免把 base_url 指向本代理、auth 却是真 key 时被误判为未授权（401）。
  const keys = new Set();
  if (apiKey) keys.add(apiKey);
  for (const candidate of provider?.failoverCandidates || []) {
    if (candidate?.apiKey) keys.add(candidate.apiKey);
  }
  return [...keys].some((key) => auth === `Bearer ${key}`);
}

async function handleChatRequest(request, response, provider, apiKey, localToken) {
  if (request.method !== 'POST' || !request.url?.includes('/chat/completions')) {
    response.writeHead(404).end();
    return;
  }
  if (!isLocalAuthorized(request, localToken, provider, apiKey)) {
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'Unauthorized', type: 'authentication_error' } }));
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch (_) { response.writeHead(400).end('Invalid JSON'); return; }

  const upstream = await fetchWithProviderFailover(provider, apiKey, (candidate, candidateApiKey) => (
    fetch(`${candidate.baseUrl}/responses`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(candidateApiKey ? { authorization: `Bearer ${candidateApiKey}` } : {}),
      },
      body: JSON.stringify(chatToResponses(body)),
    })
  ));
  if (!upstream.ok) {
    const errorBody = await upstream.text();
    response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json' });
    response.end(errorBody);
    return;
  }
  if (body.stream === false) {
    const result = chatCompletionFromResponse(await upstream.json(), body.model);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(result));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  await proxyResponsesStreamingResponse(upstream, response, body.model);
}

async function handleRequest(request, response, provider, apiKey, localToken) {
  if (request.method !== 'POST' || !request.url?.endsWith('/responses')) {
    response.writeHead(404).end();
    return;
  }
  if (!isLocalAuthorized(request, localToken, provider, apiKey)) {
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'Unauthorized', type: 'authentication_error' } }));
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch (_) { response.writeHead(400).end('Invalid JSON'); return; }

  const controller = new AbortController();
  response.once('close', () => controller.abort());
  trimHistoryImages(body);
  await forwardResponsesAsChat(response, provider, apiKey, body, controller.signal);
}

// Responses 输入里一旦出现图片就直接改走 Chat Completions，
// 图片以 image_url 形式下发；其余请求仍走 Responses 透传，保持原有推理/缓存行为。
async function forwardResponsesAsChat(response, provider, apiKey, body, signal) {
  const upstream = await fetchChatCompletion(provider, apiKey, responsesToChat(body), signal);
  if (!upstream.ok) {
    const errorBody = await upstream.text();
    response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json' });
    response.end(errorBody);
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  await proxyStreamingResponse(upstream, response, body.model);
}

async function handleChatPassthrough(request, response, provider, apiKey, localToken) {
  if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) {
    response.writeHead(404).end();
    return;
  }
  if (!isLocalAuthorized(request, localToken, provider, apiKey)) {
    response.writeHead(401).end();
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch (_) { response.writeHead(400).end('Invalid JSON'); return; }
  const controller = new AbortController();
  response.once('close', () => controller.abort());
  const upstream = await fetchChatCompletion(provider, apiKey, body, controller.signal);
  response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json' });
  for await (const chunk of upstream.body) response.write(Buffer.from(chunk));
  response.end();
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
  if (!isLocalAuthorized(request, localToken, provider, apiKey)) {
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
  trimHistoryImages(body);

  if (requestHasImages(body)) {
    const controller = new AbortController();
    response.once('close', () => controller.abort());
    await forwardResponsesAsChat(response, provider, apiKey, body, controller.signal);
    return;
  }

  const suffix = request.url.slice(request.url.indexOf('/responses'));
  const upstream = await fetchWithProviderFailover(provider, apiKey, (candidate, candidateApiKey) => (
    fetch(`${candidate.baseUrl}${suffix}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(candidateApiKey ? { authorization: `Bearer ${candidateApiKey}` } : {}),
      },
      body: JSON.stringify(body),
    })
  ));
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

function startChatResponsesProxy(provider, apiKey) {
  return startLocalProxy(handleChatRequest, provider, apiKey);
}

function startChatCompatibilityProxy(provider, apiKey) {
  return startLocalProxy(handleChatPassthrough, provider, apiKey);
}

module.exports = {
  chatToResponses,
  requestHasImages,
  responsesToChat,
  sanitizeResponsesRequest,
  trimHistoryImages,
  startChatResponsesProxy,
  startChatCompatibilityProxy,
  startResponsesChatProxy,
  startResponsesCompatibilityProxy,
};
