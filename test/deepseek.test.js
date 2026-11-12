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
const { PERMISSION_MODE } = require('../lib/permissions');

test('DeepSeek 是可归一化的第三引擎', () => {
  assert.equal(ENGINE.DEEPSEEK, 'deepseek');
  assert.equal(normalizeEngine('DeepSeek'), 'deepseek');
});

test('DeepSeek assistant 消息转换为统一事件，并保留思考过程', () => {
  const event = deepseekToClaudeEvent({
    type: 'notification',
    method: 'session.event',
    params: {
      sessionId: 'session-1',
      event: {
        seq: 7,
        type: 'assistant/message',
        data: {
          message: { id: 'message-1', content: [{ type: 'reasoning', text: '先确认配置' }, { type: 'text', text: '完成' }] },
          usage: { inputTokens: 12, outputTokens: 3, cacheReadTokens: 2 },
        },
      },
    },
  }, 'session-1');

  assert.equal(event.type, 'assistant');
  assert.deepEqual(event.message.content, [
    { type: 'thinking', thinking: '先确认配置' },
    { type: 'text', text: '完成' },
  ]);
  assert.deepEqual(event.message.usage, {
    input_tokens: 12,
    output_tokens: 3,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 2,
  });
});

test('DeepSeek 只有思考没有正文时也要产出事件', () => {
  const event = deepseekToClaudeEvent({
    type: 'notification',
    method: 'session.event',
    params: {
      sessionId: 'session-1',
      event: {
        seq: 8,
        type: 'assistant/message',
        data: { message: { id: 'message-2', content: [{ type: 'reasoning', text: '先读文件' }] } },
      },
    },
  }, 'session-1');

  assert.deepEqual(event.message.content, [{ type: 'thinking', thinking: '先读文件' }]);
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

test('DSH 上下文占用取最后一次模型请求，整轮累加只用于 tokensUsed', async (t) => {
  const sessionRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-dsh-usage-'));
  t.after(() => fs.rmSync(sessionRoot, { recursive: true, force: true }));
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  let sessionId;
  const resultPromise = callDeepSeek('测试任务', {
    cwd: sessionRoot,
    sessionRoot,
    spawn: () => child,
    onEvent: (event) => { if (event.subtype === 'init') sessionId = event.session_id; },
  });
  const writeUsage = (inputTokens, cacheReadTokens, outputTokens) => {
    child.stdout.write(`${JSON.stringify({ type: 'notification', method: 'session.event', params: {
      sessionId,
      event: { type: 'assistant/message', data: {
        message: { id: `m-${inputTokens}`, content: [{ type: 'text', text: '继续' }] },
        usage: { inputTokens, cacheReadTokens, outputTokens },
      } },
    } })}\n`);
  };
  writeUsage(100, 50, 1);
  writeUsage(10, 200, 2);
  child.stdout.write(`${JSON.stringify({ type: 'result', sessionId, result: '完成', finishReason: 'completed' })}\n`);
  child.emit('close', 0);

  const result = await resultPromise;
  assert.equal(result.contextUsage.input_tokens, 10);
  assert.equal(result.contextUsage.cache_read_input_tokens, 200);
  assert.equal(result.usage.input_tokens, 110);
  assert.equal(result.usage.cache_read_input_tokens, 250);
});

test('DeepSeek 下载阶段不再使用模拟百分比', () => {
  assert.equal(pipProgress('Collecting deepseek-harness-sdk', 35), 40);
  assert.equal(pipProgress('Downloading runtime wheel', 40), 40);
  assert.equal(pipProgress('Installing collected packages', 40), 85);
  assert.equal(pipProgress('Successfully installed', 85), 95);
});

test('DeepSeek 续接把原会话 ID 传给 SDK 恢复接口', async (t) => {
  const sessionRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-dsh-resume-'));
  t.after(() => fs.rmSync(sessionRoot, { recursive: true, force: true }));
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const pending = callDeepSeek('继续', {
    cwd: sessionRoot, sessionRoot, resumeSessionId: 'old-session',
    spawn: (python, args, options) => {
      const config = JSON.parse(options.env.MSG_AGENT_DEEPSEEK_CONFIG);
      assert.equal(config.sessionId, 'old-session');
      assert.equal(config.resumeSessionId, 'old-session');
      return child;
    },
  });
  child.stdout.write('{"type":"result","sessionId":"old-session","result":"完成","finishReason":"completed"}\n');
  child.emit('close', 0);
  assert.equal((await pending).sessionId, 'old-session');
});

for (const partialText of ['', '已经完成第一步']) {
  test(`DeepSeek turn/end 失败保留错误详情，不被${partialText ? '部分输出' : '空结果'}掩盖`, async (t) => {
    const sessionRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-dsh-error-'));
    t.after(() => fs.rmSync(sessionRoot, { recursive: true, force: true }));
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    let sessionId;
    const resultPromise = callDeepSeek('测试任务', {
      cwd: sessionRoot,
      sessionRoot,
      spawn: () => child,
      onEvent: (event) => { if (event.subtype === 'init') sessionId = event.session_id; },
    });
    const details = { message: '模型服务调用失败', code: 'INVALID_REQUEST', status: 400, requestId: 'request-test' };
    child.stdout.write(`${JSON.stringify({ type: 'notification', method: 'session.event', params: {
      sessionId, event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: partialText }] } } },
    } })}\n`);
    child.stdout.write(`${JSON.stringify({
      type: 'notification', method: 'session.event', params: {
        sessionId: 'other-session', event: { type: 'turn/end', data: { reason: { kind: 'error', error: { message: '子 Agent 错误' } } } },
      },
    })}\n`);
    child.stdout.write(`${JSON.stringify({ type: 'notification', method: 'session.event', params: {
      sessionId, event: { type: 'turn/end', data: { reason: { kind: 'error', error: details } } },
    } })}\n`);
    child.stdout.write(`${JSON.stringify({ type: 'result', sessionId, result: partialText, finishReason: 'error' })}\n`);
    child.emit('close', 0);
    await assert.rejects(resultPromise, (error) => {
      assert.match(error.message, /模型服务调用失败/);
      assert.match(error.message, /400/);
      assert.match(error.message, /request-test/);
      assert.deepEqual(error.details, details);
      assert.equal(error.sessionId, sessionId);
      assert.equal(error.partialResult, partialText);
      return true;
    });
  });
}

// 停止任务只靠 close 事件收尾会卡住：harness 的工具子进程可能继续持有继承来的 stdio 管道，
// close 永不触发，任务就一直停在「停止中」直到 60 分钟无输出看门狗。
for (const abortedUpfront of [false, true]) {
  test(`DeepSeek ${abortedUpfront ? '入参 signal 已打断' : '执行中打断'}时立即结束，不等 close 事件`, async (t) => {
    const sessionRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-dsh-abort-'));
    t.after(() => fs.rmSync(sessionRoot, { recursive: true, force: true }));
    const child = new EventEmitter();
    child.pid = 999999;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new Writable({ write(chunk, encoding, callback) { callback(); } });
    let killed = false;
    child.kill = () => { killed = true; return true; };   // 刻意不发 close
    const controller = new AbortController();
    if (abortedUpfront) controller.abort();
    const resultPromise = callDeepSeek('测试任务', {
      cwd: sessionRoot,
      sessionRoot,
      spawn: () => child,
      signal: controller.signal,
    });
    if (!abortedUpfront) controller.abort();
    await assert.rejects(resultPromise, /^Error: aborted$/);
    assert.equal(killed, true);
  });
}

test('DeepSeek 缺少主会话错误详情时不使用子 Agent 错误或返回成功', async (t) => {
  const sessionRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-dsh-no-error-'));
  t.after(() => fs.rmSync(sessionRoot, { recursive: true, force: true }));
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const resultPromise = callDeepSeek('测试任务', { cwd: sessionRoot, sessionRoot, spawn: () => child });
  child.stdout.write(`${JSON.stringify({ type: 'notification', method: 'session.event', params: {
    sessionId: 'other-session', event: { type: 'turn/end', data: { reason: { kind: 'error', error: { message: '子 Agent 错误' } } } },
  } })}\n`);
  child.stdout.write('{"type":"result","finishReason":"error"}\n');
  child.emit('close', 0);
  await assert.rejects(resultPromise, /模型服务未返回错误详情/);
});

for (const [sdkVersion, modernSdk, customProvider] of [
  ['0.1.1rc1', false, false], ['0.1.1rc1', false, true],
  ['0.1.2rc1', true, false], ['0.1.2rc1', true, true],
  ['0.1.5rc1', true, false], ['0.1.5rc1', true, true],
  ['0.2.1rc2', true, false], ['0.2.1rc2', true, true],
]) {
  test(`DeepSeek bridge 兼容 ${sdkVersion} 的${customProvider ? '自定义网关' : '官方服务'}并保持会话日志目录`, async (t) => {
    const sessionRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-dsh-sdk-'));
    t.after(() => fs.rmSync(sessionRoot, { recursive: true, force: true }));
    const usesChatAdapter = sdkVersion === '0.2.1rc2' && customProvider;
    const metadataDir = path.join(sessionRoot, `deepseek_harness_sdk-${sdkVersion}.dist-info`);
    fs.mkdirSync(metadataDir);
    fs.writeFileSync(path.join(metadataDir, 'METADATA'), `Metadata-Version: 2.1\nName: deepseek-harness-sdk\nVersion: ${sdkVersion}\n`);
    fs.writeFileSync(path.join(sessionRoot, 'deepseek_harness.py'), `
from __future__ import annotations
import json
from dataclasses import dataclass

@dataclass
class DeepSeekHarnessConfig:
    provider: str
    model: str
    cwd: str
    runtime_cwd: str
    base_url: str | None
    api_key: str | None
    ${modernSdk ? 'dsh_home: str\n    patches: tuple' : 'session_root: str'}

class Result:
    final_response = "完成"
    finish_reason = "completed"

class DeepSeekHarness:
    def __init__(self, config):
        self.config = config

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def run(self, prompt, session_id, on_notification):
        ${customProvider ? `assert self.config.model == "DeepSeek-V4.1-Flash-A-joybuilder"
        assert self.config.base_url == "http://127.0.0.1:12345/v1"
        assert self.config.api_key == "test-provider-secret"` : `assert self.config.base_url is None
        assert self.config.api_key is None`}
        ${modernSdk ? `assert self.config.dsh_home == self.config.cwd
        with open(self.config.patches[0], encoding="utf-8") as patch:
            rows = json.load(patch)
        assert rows[0] == {"id": "session-persistence-jsonl", "config": {"root": self.config.cwd}}
        ${usesChatAdapter ? `assert self.config.provider == "msg-agent-chat"
        assert rows[1] == {"id": "llm-pi-ai", "config": {"providers": {"msg-agent-chat": {
            "api": "openai-completions",
            "baseURL": self.config.base_url,
            "apiKeyEnv": "DEEPSEEK_API_KEY",
            "models": [{"id": self.config.model}],
            "compat": {"supportsStore": False, "supportsDeveloperRole": False, "maxTokensField": "max_tokens"},
            "retryPolicy": {"mode": "normal", "maxRetries": 3},
        }}}}
        assert self.config.api_key not in json.dumps(rows)
        assert len(rows) == 2` : `assert self.config.provider == "deepseek-official"
        assert len(rows) == 1`}` : `assert self.config.session_root == self.config.cwd
        assert self.config.provider == "deepseek-official"`}
        result = Result()
        result.session_id = session_id
        return result
`);
    const result = await callDeepSeek('测试任务', {
      cwd: sessionRoot,
      sessionRoot,
      harnessHome: sessionRoot,
      ...(customProvider ? { model: 'DeepSeek-V4.1-Flash-A-joybuilder', provider: {
        protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:12345/v1', apiKey: 'test-provider-secret',
      } } : {}),
      python: 'python3',
      spawn: (command, args, options) => spawn(command, args, {
        ...options,
        env: { ...options.env, PYTHONPATH: sessionRoot },
      }),
    });
    assert.equal(result.result, '完成');
    assert.equal(result.isError, false);
  });
}

test('DSH 摘要请求通过 patch 禁用工具插件', async (t) => {
  const sessionRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-dsh-no-tools-'));
  t.after(() => fs.rmSync(sessionRoot, { recursive: true, force: true }));
  const metadataDir = path.join(sessionRoot, 'deepseek_harness_sdk-0.2.1rc2.dist-info');
  fs.mkdirSync(metadataDir);
  fs.writeFileSync(path.join(metadataDir, 'METADATA'), 'Metadata-Version: 2.1\nName: deepseek-harness-sdk\nVersion: 0.2.1rc2\n');
  fs.writeFileSync(path.join(sessionRoot, 'deepseek_harness.py'), `
from __future__ import annotations
from dataclasses import dataclass
import json

@dataclass
class DeepSeekHarnessConfig:
    provider: str
    model: str
    cwd: str
    runtime_cwd: str
    base_url: str | None
    api_key: str | None
    dsh_home: str
    patches: tuple

class Result:
    final_response = "摘要完成"
    finish_reason = "completed"

class DeepSeekHarness:
    def __init__(self, config):
        self.config = config

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def run(self, prompt, session_id, on_notification):
        with open(self.config.patches[0], encoding="utf-8") as patch:
            rows = json.load(patch)
        disabled = {row["id"] for row in rows if row.get("disabled")}
        for tool_id in (
            "tool-working-directory", "tool-bash", "tool-fs", "tool-fs-search",
            "tool-web", "tool-skill", "tool-subagent", "tool-workflow",
        ):
            assert tool_id in disabled, tool_id
        assert "tool-result-pruner" not in disabled
        result = Result()
        result.session_id = session_id
        return result
`);
  const result = await callDeepSeek('测试任务', {
    cwd: sessionRoot,
    sessionRoot,
    harnessHome: sessionRoot,
    disableTools: true,
    python: 'python3',
    spawn: (command, args, options) => spawn(command, args, {
      ...options,
      env: { ...options.env, PYTHONPATH: sessionRoot },
    }),
  });
  assert.equal(result.result, '摘要完成');
});

for (const [permissionMode, expectedSandbox] of [
  [undefined, 'workspace-write'],
  [PERMISSION_MODE.READ_ONLY, 'read-only'],
  [PERMISSION_MODE.WORKSPACE_WRITE, 'workspace-write'],
  [PERMISSION_MODE.FULL_ACCESS, 'danger-full-access'],
]) {
  test(`DSH 通过 DSH_PERMISSION_MODE 把${expectedSandbox}沙箱透传给 harness`, async (t) => {
    const sessionRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-dsh-sandbox-'));
    t.after(() => fs.rmSync(sessionRoot, { recursive: true, force: true }));
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    let spawnEnv;
    const resultPromise = callDeepSeek('测试任务', {
      cwd: sessionRoot,
      sessionRoot,
      python: 'python-test',
      ...(permissionMode ? { permissionMode } : {}),
      spawn: (_command, _args, options) => {
        spawnEnv = options.env;
        return child;
      },
    });
    child.stdout.write('{"type":"result","sessionId":"s","result":"完成","finishReason":"completed"}\n');
    child.emit('close', 0);
    const result = await resultPromise;
    assert.equal(result.result, '完成');
    // SDK 会把父进程环境透传给 dsh 运行时，harness 据此决定 sandbox-policy 与审批策略。
    assert.equal(spawnEnv.DSH_PERMISSION_MODE, expectedSandbox);
  });
}

test('DSH 终端续接入口不生成错误的 Claude 命令', () => {
  const source = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8');
  const handler = source.slice(source.indexOf("ipcMain.handle('conv:resumeCmd'"), source.indexOf("ipcMain.handle('conv:markDone'"));
  assert.match(handler, /if \(sessEngine === ENGINE\.DEEPSEEK\)\s*\{\s*return \{ ok: false, error: 'DSH 会话暂不支持终端续接，请在应用内发送消息继续任务' \}/);
  assert.ok(handler.indexOf('sessEngine === ENGINE.DEEPSEEK') < handler.indexOf('claude --resume'));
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
