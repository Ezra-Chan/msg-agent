'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { responsesToChat, chatToResponses, startResponsesChatProxy, startChatCompatibilityProxy } = require('../lib/responses-chat-proxy');

const REASONING = '先检查目录，再汇总结果。🧪';

async function startUpstream(t, handler) {
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    await handler(JSON.parse(Buffer.concat(chunks)), response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return { baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
}

function sendChunks(response, deltas) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const delta of deltas) response.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  response.end('data: [DONE]\n\n');
}

test('思考、正文和并行工具保持同一 assistant 消息，跨回合不串思考内容', () => {
  const chat = {
    messages: [
      { role: 'user', content: '第一步' },
      { role: 'assistant', content: '开始检查', reasoning_content: REASONING, tool_calls: [
        { id: 'call_1', type: 'function', function: { name: 'read', arguments: '{}' } },
        { id: 'call_2', type: 'function', function: { name: 'read', arguments: '{}' } },
      ] },
      { role: 'tool', tool_call_id: 'call_1', content: 'one' },
      { role: 'tool', tool_call_id: 'call_2', content: 'two' },
      { role: 'assistant', content: '已汇总', reasoning_content: '确认结果' },
      { role: 'user', content: '第二步' },
      { role: 'assistant', content: '无需工具' },
    ],
  };
  assert.deepEqual(responsesToChat(chatToResponses(chat)).messages, chat.messages);
});

test('reasoning 优先使用完整 content，不把 summary 与原文重复拼接', () => {
  const converted = responsesToChat({ input: [
    { type: 'reasoning', content: [{ type: 'reasoning_text', text: REASONING }], summary: [{ type: 'summary_text', text: '摘要' }] },
    { role: 'assistant', content: '完成' },
  ] });
  assert.equal(converted.messages[0].reasoning_content, REASONING);
});

for (const [name, startProxy, endpoint] of [
  ['Codex', startResponsesChatProxy, 'responses'],
  ['DSH', startChatCompatibilityProxy, 'chat/completions'],
]) {
  for (const failure of ['transient', 'persistent', 'invalid']) {
    test(`${name} 网关请求 ${failure} 只针对 4014 有限重试`, async (t) => {
      const requests = [];
      const provider = await startUpstream(t, (body, response) => {
        requests.push(body);
        if (failure !== 'transient' || requests.length === 1) {
          response.writeHead(400, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ code: failure === 'invalid' ? 4001 : 4014, message: 'request rejected' }));
        } else sendChunks(response, [{ content: '完成' }]);
      });
      const proxy = await startProxy(provider, 'test-key');
      t.after(proxy.close);
      const response = await fetch(`${proxy.baseUrl}/${endpoint}`, {
        method: 'POST', headers: { authorization: `Bearer ${proxy.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'deepseek-test', input: [{ role: 'user', content: 'hello' }], messages: [{ role: 'user', content: 'hello' }], stream: true }),
      });
      assert.equal(response.status, failure === 'transient' ? 200 : 400);
      await response.text();
      assert.equal(requests.length, { transient: 2, persistent: 3, invalid: 1 }[failure]);
      for (const request of requests) assert.deepEqual(request, requests[0]);
    });
  }
}

test('思考流和并行工具经代理重启后仍可完整回传', async (t) => {
  const requests = [];
  const provider = await startUpstream(t, (body, response) => {
    requests.push(body);
    if (requests.length > 1) {
      const assistant = body.messages.find((message) => message.tool_calls);
      assert.equal(assistant.reasoning_content, REASONING);
      assert.equal(assistant.content, '检查中');
      assert.equal(assistant.tool_calls.length, 2);
      sendChunks(response, [{ content: '完成' }]);
      return;
    }
    sendChunks(response, [
      { reasoning_content: REASONING.slice(0, 5) },
      { reasoning_content: REASONING.slice(5) },
      { content: '检查中' },
      { tool_calls: [
        { index: 0, id: 'call_1', function: { name: 'read', arguments: '{}' } },
        { index: 1, id: 'call_2', function: { name: 'read', arguments: '{}' } },
      ] },
    ]);
  });
  const send = (proxy, input) => fetch(`${proxy.baseUrl}/responses`, {
    method: 'POST', headers: { authorization: `Bearer ${proxy.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek-test', input, stream: true }),
  });
  const first = await startResponsesChatProxy(provider, 'test-key');
  t.after(first.close);
  const input = [{ role: 'user', content: '检查目录' }];
  const events = (await (await send(first, input)).text()).split('\n')
    .filter((line) => line.startsWith('data: {')).map((line) => JSON.parse(line.slice(6)));
  const output = events.find((event) => event.type === 'response.completed').response.output;
  assert.deepEqual(output.map((item) => item.type), ['reasoning', 'message', 'function_call', 'function_call']);
  assert.equal(output[0].summary[0].text, REASONING);
  assert.deepEqual(events.filter((event) => event.type === 'response.output_item.added').map((event) => event.output_index), [0, 1, 2, 3]);
  await first.close();
  const second = await startResponsesChatProxy(provider, 'test-key');
  t.after(second.close);
  const response = await send(second, [...input, ...output,
    { type: 'function_call_output', call_id: 'call_1', output: 'one' },
    { type: 'function_call_output', call_id: 'call_2', output: 'two' },
  ]);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /完成/);
});

test('上游中途断流不能伪装成 response.completed', async (t) => {
  const provider = await startUpstream(t, (body, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: {"choices":[{"delta":{"reasoning_content":"尚未完成"}}]}\n\n');
  });
  const proxy = await startResponsesChatProxy(provider, 'test-key');
  t.after(proxy.close);
  const response = await fetch(`${proxy.baseUrl}/responses`, {
    method: 'POST', headers: { authorization: `Bearer ${proxy.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ input: [{ role: 'user', content: 'hello' }] }),
  });
  const stream = await response.text();
  assert.doesNotMatch(stream, /"type":"response.completed"/);
  assert.match(stream, /stream closed before response.completed/);
});

test('思考内容跨 UTF-8 网络分块时不损坏中文字符', async (t) => {
  const provider = await startUpstream(t, async (body, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const bytes = Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: REASONING } }] })}\n\ndata: [DONE]\n\n`);
    const split = bytes.indexOf(Buffer.from('先')) + 1;
    response.write(bytes.subarray(0, split));
    await new Promise((resolve) => setTimeout(resolve, 10));
    response.end(bytes.subarray(split));
  });
  const proxy = await startResponsesChatProxy(provider, 'test-key');
  t.after(proxy.close);
  const response = await fetch(`${proxy.baseUrl}/responses`, {
    method: 'POST', headers: { authorization: `Bearer ${proxy.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ input: [{ role: 'user', content: 'hello' }] }),
  });
  const stream = await response.text();
  assert.ok(stream.includes(REASONING));
  assert.ok(!stream.includes('\uFFFD'));
});

test('停止任务会中断网关退避，不再发送下一次请求', async (t) => {
  let calls = 0;
  let received;
  const requested = new Promise((resolve) => { received = resolve; });
  const provider = await startUpstream(t, (body, response) => {
    calls += 1;
    response.writeHead(400, { 'content-type': 'application/json' });
    response.end('{"code":4014,"message":"request rejected"}');
    received();
  });
  const proxy = await startChatCompatibilityProxy(provider, 'test-key');
  t.after(proxy.close);
  const controller = new AbortController();
  const pending = fetch(`${proxy.baseUrl}/chat/completions`, {
    method: 'POST', signal: controller.signal,
    headers: { authorization: `Bearer ${proxy.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }] }),
  });
  await requested;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(calls, 1);
});

test('真实 Codex CLI 保留 reasoning 后完成工具回合', { skip: !process.env.MSG_AGENT_CODEX_INTEGRATION }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-codex-reasoning-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let verified = false;
  const provider = await startUpstream(t, (body, response) => {
    if (body.messages.some((message) => message.role === 'tool')) {
      verified = body.messages.find((message) => message.tool_calls)?.reasoning_content === REASONING;
      sendChunks(response, [{ content: verified ? '验证完成' : '思考丢失' }]);
    } else {
      sendChunks(response, [{ reasoning_content: REASONING }, { tool_calls: [
        { index: 0, id: 'call_probe', function: { name: 'exec_command', arguments: '{"cmd":"printf verified"}' } },
      ] }]);
    }
  });
  const proxy = await startResponsesChatProxy(provider, 'test-key');
  t.after(proxy.close);
  const args = ['exec', '--json', '--skip-git-repo-check', '--sandbox', 'read-only', '-C', directory, '-m', 'DeepSeek-V4.1-Flash-A-joybuilder'];
  for (const config of [
    'model_provider="probe"', 'model_providers.probe.name="probe"',
    `model_providers.probe.base_url="${proxy.baseUrl}"`, 'model_providers.probe.wire_api="responses"',
    'model_providers.probe.env_key="PROBE_API_KEY"', 'model_supports_reasoning_summaries=true', 'notify=[]',
  ]) args.push('-c', config);
  args.push('Run printf verified using exec_command, then report the result.');
  const child = spawn(process.env.MSG_AGENT_CODEX_INTEGRATION, args, {
    env: { ...process.env, CODEX_HOME: directory, PROBE_API_KEY: proxy.apiKey }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const timeout = setTimeout(() => child.kill(), 45000);
  t.after(() => { clearTimeout(timeout); child.kill(); });
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  assert.equal(code, 0, output);
  assert.equal(verified, true, output);
});
