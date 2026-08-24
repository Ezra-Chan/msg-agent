'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough, Writable } = require('node:stream');
const { BRIDGE_SCRIPT, callDeepSeek, deepseekToClaudeEvent, mapUsage } = require('../lib/deepseek');
const { pipProgress } = require('../lib/deepseek-runtime');
const { ENGINE, normalizeEngine } = require('../lib/engines');

test('DeepSeek 是可归一化的第三引擎', () => {
  assert.equal(ENGINE.DEEPSEEK, 'deepseek');
  assert.equal(normalizeEngine('DeepSeek'), 'deepseek');
});

test('DeepSeek assistant 消息转换为统一事件', () => {
  const event = deepseekToClaudeEvent({
    type: 'notification',
    method: 'session.event',
    params: {
      sessionId: 'session-1',
      event: {
        seq: 7,
        type: 'assistant/message',
        data: {
          message: { id: 'message-1', content: [{ type: 'text', text: '完成' }, { type: 'reasoning', text: 'hidden' }] },
          usage: { inputTokens: 12, outputTokens: 3, cacheReadTokens: 2 },
        },
      },
    },
  }, 'session-1');

  assert.equal(event.type, 'assistant');
  assert.deepEqual(event.message.content, [{ type: 'text', text: '完成' }]);
  assert.deepEqual(event.message.usage, {
    input_tokens: 12,
    output_tokens: 3,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 2,
  });
});

test('DeepSeek 工具调用转换为统一 tool_use', () => {
  const event = deepseekToClaudeEvent({
    type: 'notification',
    method: 'session.event',
    params: {
      sessionId: 'session-1',
      event: {
        type: 'tool/call',
        data: { callId: 'call-1', name: 'bash', arguments: '{"command":"npm test"}' },
      },
    },
  }, 'session-1');

  assert.deepEqual(event.message.content[0], {
    type: 'tool_use',
    id: 'call-1',
    name: 'Bash',
    input: { command: 'npm test' },
  });
});

test('DeepSeek usage 使用现有 token 字段', () => {
  assert.deepEqual(mapUsage({ inputTokens: 10, outputTokens: 5, cacheWriteTokens: 4, cacheReadTokens: 3 }), {
    input_tokens: 10,
    output_tokens: 5,
    cache_creation_input_tokens: 4,
    cache_read_input_tokens: 3,
  });
});

test('DeepSeek pip 安装输出转换为递增进度', () => {
  assert.equal(pipProgress('Collecting deepseek-harness-sdk', 35), 40);
  assert.equal(pipProgress('Downloading runtime wheel', 40), 55);
  assert.equal(pipProgress('Installing collected packages', 55), 85);
  assert.equal(pipProgress('Successfully installed', 85), 95);
});

test('DeepSeek bridge 就绪后可追加消息并等待接收确认', async (t) => {
  const commands = [];
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.pid = 12345;
  child.kill = () => { child.killed = true; };
  child.stdin = new Writable({
    write(chunk, encoding, callback) {
      commands.push(JSON.parse(chunk.toString()));
      callback();
    },
  });
  const sessionRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-dsh-'));
  t.after(() => fs.rmSync(sessionRoot, { recursive: true, force: true }));

  const steerStates = [];
  let spawnOptions;
  const resultPromise = callDeepSeek('初始任务', {
    cwd: sessionRoot,
    sessionRoot,
    python: 'python-test',
    spawn: (command, args, options) => {
      spawnOptions = { command, args, options };
      return child;
    },
    onSteerReady: (steer) => steerStates.push(steer),
  });

  assert.deepEqual(spawnOptions.options.stdio, ['pipe', 'pipe', 'pipe']);
  assert.equal(steerStates.length, 0);
  child.stdout.write('{"type":"ready"}\n');
  assert.equal(typeof steerStates[0], 'function');

  const steerPromise = steerStates[0]('补充要求');
  assert.equal(commands.length, 1);
  assert.equal(commands[0].type, 'steer');
  assert.equal(commands[0].prompt, '补充要求');
  child.stdout.write(`${JSON.stringify({ type: 'steer_result', id: commands[0].id })}\n`);
  await steerPromise;

  child.stdout.write('{"type":"result","sessionId":"session-1","result":"完成","finishReason":"stop"}\n');
  child.emit('close', 0);
  const result = await resultPromise;
  assert.equal(result.result, '完成');
  assert.equal(steerStates.at(-1), null);
});

test('DeepSeek bridge 仅在对应消息实际入箱后确认追加成功', async (t) => {
  const sessionRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-dsh-receipt-'));
  const promptReturnedPath = path.join(sessionRoot, 'prompt-returned');
  const receiptPath = path.join(sessionRoot, 'receipt');
  const donePath = path.join(sessionRoot, 'done');
  fs.writeFileSync(path.join(sessionRoot, 'deepseek_harness.py'), `
import os
import time

class DeepSeekHarnessConfig:
    def __init__(self, **kwargs):
        self.kwargs = kwargs

class Notification:
    def __init__(self, method, payload):
        self.method = method
        self.payload = payload

class Subscription:
    def __init__(self, client, session_id):
        self.client = client
        self.session_id = session_id
        self.sent_unmatched = False

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        return None

    def next(self):
        if not self.sent_unmatched:
            self.sent_unmatched = True
            return Notification("session.event", {
                "sessionId": self.session_id,
                "event": {"type": "agent/inbox/spliced", "data": {"inserted": [{"id": "other-message"}]}},
            })
        while not os.path.exists(os.environ["FAKE_DSH_RECEIPT"]):
            time.sleep(0.01)
        return Notification("session.event", {
            "sessionId": self.session_id,
            "event": {"type": "agent/inbox/spliced", "data": {"inserted": [{"id": self.client.message_id}]}},
        })

class Client:
    def __init__(self):
        self.message_id = None

    def subscribe_session_notifications(self, session_id):
        return Subscription(self, session_id)

    def session_prompt(self, session_id, content_blocks, notification_subscription=None):
        self.message_id = "message-1"
        with open(os.environ["FAKE_DSH_PROMPT_RETURNED"], "w", encoding="utf-8") as marker:
            marker.write(self.message_id)
        return self.message_id

class Result:
    session_id = "session-1"
    final_response = "完成"
    finish_reason = "stop"

class DeepSeekHarness:
    def __init__(self, config):
        self.client = Client()

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        return None

    def run(self, prompt, session_id, on_notification):
        on_notification(Notification("session.status", {"sessionId": session_id, "status": "running"}))
        while not os.path.exists(os.environ["FAKE_DSH_DONE"]):
            time.sleep(0.01)
        return Result()
`);

  let stdout = '';
  let stderr = '';
  const child = spawn('python3', ['-u', '-c', BRIDGE_SCRIPT], {
    cwd: sessionRoot,
    env: {
      ...process.env,
      PYTHONPATH: [sessionRoot, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
      FAKE_DSH_PROMPT_RETURNED: promptReturnedPath,
      FAKE_DSH_RECEIPT: receiptPath,
      FAKE_DSH_DONE: donePath,
      MSG_AGENT_DEEPSEEK_CONFIG: JSON.stringify({
        cwd: sessionRoot,
        sessionRoot,
        sessionId: 'session-1',
        prompt: '初始任务',
        model: 'deepseek-test',
      }),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  t.after(() => {
    if (child.exitCode === null) child.kill('SIGKILL');
    fs.rmSync(sessionRoot, { recursive: true, force: true });
  });

  const messages = () => stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const waitFor = async (predicate) => {
    const deadline = Date.now() + 3000;
    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error(`等待桥接事件超时: ${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  await waitFor(() => messages().some((message) => message.type === 'ready'));
  child.stdin.write(`${JSON.stringify({ type: 'steer', id: 'command-1', prompt: '补充要求' })}\n`);
  await waitFor(() => fs.existsSync(promptReturnedPath));
  assert.equal(messages().some((message) => message.type === 'steer_result'), false);

  fs.writeFileSync(receiptPath, 'received');
  await waitFor(() => messages().some((message) => message.type === 'steer_result' && message.id === 'command-1'));

  fs.writeFileSync(donePath, 'done');
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error(`bridge exited ${code}: ${stderr}`)));
  });
});
