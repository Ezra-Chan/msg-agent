'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { callDeepSeek } = require('../lib/deepseek');
const { PERMISSION_MODE } = require('../lib/permissions');
const { startChatCompatibilityProxy } = require('../lib/responses-chat-proxy');

async function verifyRequestRetryAndResume(t, failureStatus) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-dsh-integration-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let requestCount = 0;
  let resumed = false;
  let restoredToolResults = 0;
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requestCount += 1;
    const toolResults = body.messages.filter((message) => message.role === 'tool');
    if (requestCount === 2) {
      response.writeHead(failureStatus, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'temporary upstream failure', type: 'server_error' } }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const deltas = toolResults.length ? [{ content: resumed ? '恢复完成' : '执行完成' }] : [
      { reasoning_content: '先记录一次工具执行' },
      { tool_calls: [{ index: 0, id: 'call_once', type: 'function', function: {
        name: 'bash', arguments: JSON.stringify({ description: 'Record one test execution', command: 'printf once >> marker.txt' }),
      } }] },
    ];
    if (resumed) restoredToolResults = toolResults.length;
    for (const delta of deltas) response.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: toolResults.length ? 'stop' : 'tool_calls' }] })}\n\n`);
    response.end('data: [DONE]\n\n');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const proxy = await startChatCompatibilityProxy({ baseUrl: `http://127.0.0.1:${server.address().port}/v1` }, 'test-key');
  t.after(proxy.close);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);
  t.after(() => clearTimeout(timeout));
  const options = {
    cwd: directory, harnessHome: directory, sessionRoot: path.join(directory, 'sessions'),
    python: process.env.MSG_AGENT_DSH_INTEGRATION, model: 'DeepSeek-V4.1-Flash-A-joybuilder',
    permissionMode: PERMISSION_MODE.WORKSPACE_WRITE, signal: controller.signal,
    provider: { protocol: 'openai-chat', baseUrl: proxy.baseUrl, apiKey: proxy.apiKey },
  };
  const first = await callDeepSeek('Run the test tool once, then finish.', options);
  assert.equal(first.result, '执行完成');
  assert.equal(requestCount, 3);
  assert.equal(fs.readFileSync(path.join(directory, 'marker.txt'), 'utf8'), 'once');
  resumed = true;
  const second = await callDeepSeek('Continue with the saved results, do not execute again.', { ...options, resumeSessionId: first.sessionId });
  assert.equal(second.sessionId, first.sessionId);
  assert.equal(second.result, '恢复完成');
  assert.equal(restoredToolResults, 1);
  assert.equal(requestCount, 4);
  assert.equal(fs.readFileSync(path.join(directory, 'marker.txt'), 'utf8'), 'once');
}

for (const failureStatus of [408, 500]) {
  test(`真实 DSH 在工具完成后仅重试 ${failureStatus} 模型请求，并可跨进程恢复历史`, {
    skip: !process.env.MSG_AGENT_DSH_INTEGRATION,
  }, (t) => verifyRequestRetryAndResume(t, failureStatus));
}
