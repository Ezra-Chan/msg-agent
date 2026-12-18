'use strict';

const { test } = require('node:test');
const { mock } = require('node:test');
const assert = require('node:assert');

const savedJoyCodeAuthEnv = process.env.MSG_AGENT_JOYCODE_AUTH_JSON;
delete process.env.MSG_AGENT_JOYCODE_AUTH_JSON;
test.after(() => {
  if (savedJoyCodeAuthEnv === undefined) delete process.env.MSG_AGENT_JOYCODE_AUTH_JSON;
  else process.env.MSG_AGENT_JOYCODE_AUTH_JSON = savedJoyCodeAuthEnv;
});

const {
  resolveJoyCodeModel,
  createColorGatewayUrl,
  createJoyCodeDesktopRequest,
  JOYCODE_PROTOCOL,
  JoyCodeResponsesSseUnwrapper,
  truncateForLog,
  extractCompletionText,
  GatewayError,
  JOYCODE_AUTH_JSON,
  JOYCODE_AUTH_ERROR,
  readJoyCodeState,
  clearJoyCodeLoginCache,
  setJoyCodeAuthPath,
  resolveJoyCodeAuthPath,
  joyCodeAuthPathInfo,
} = require('../lib/joycode-gateway');

test('resolveJoyCodeModel 原样返回模型名（不再做别名转换）', () => {
  assert.strictEqual(resolveJoyCodeModel('GPT-6 Sol'), 'GPT-6 Sol');
  assert.strictEqual(resolveJoyCodeModel('GPT-6 Astra'), 'GPT-6 Astra');
  assert.strictEqual(resolveJoyCodeModel('GPT-5.6 Sol'), 'GPT-5.6 Sol');
  assert.strictEqual(resolveJoyCodeModel('Kimi-K3-jcloud'), 'Kimi-K3-jcloud');
  assert.strictEqual(resolveJoyCodeModel('Claude-Opus-5-hq'), 'Claude-Opus-5-hq');
});

test('createColorGatewayUrl 生成带签名的网关 URL', () => {
  const url = createColorGatewayUrl('https://api-ai.jd.com', 'chat_completions');
  const parsed = new URL(url);
  assert.strictEqual(parsed.pathname, '/api');
  assert.strictEqual(parsed.searchParams.get('appid'), 'joycode_ide');
  assert.strictEqual(parsed.searchParams.get('functionId'), 'chat_completions');
  assert.ok(parsed.searchParams.get('t'), '应有 t 时间戳参数');
  assert.ok(parsed.searchParams.get('sign'), '应有 sign 签名参数');
});

test('JoyCode Claude 请求使用 Anthropic 原生网关而非 Responses 接口', () => {
  const fs = require('fs');
  const originalRead = fs.readFileSync;
  mock.method(fs, 'readFileSync', (file, ...args) => file === JOYCODE_AUTH_JSON
    ? JSON.stringify({ tokens: { access_token: 'test-token' }, login_type: 'ERP', color_base_url: 'https://api-ai.example.com' })
    : originalRead(file, ...args));
  try {
    const request = createJoyCodeDesktopRequest({
      model: 'Claude-Opus-5-hq', messages: [{ role: 'user', content: 'hello' }], stream: true,
    }, 'request-id', JOYCODE_PROTOCOL.ANTHROPIC, { force: true, anthropicBeta: 'test-beta' });
    assert.strictEqual(new URL(request.url).searchParams.get('functionId'), 'anthropic_completions');
    assert.strictEqual(request.headers['anthropic-version'], '2023-06-01');
    assert.strictEqual(request.headers['anthropic-beta'], 'test-beta');
    assert.strictEqual(request.body.model, 'Claude-Opus-5-hq');
    assert.strictEqual(request.body.messages[0].content, 'hello');
  } finally {
    mock.restoreAll();
  }
});

test('JoyCode Claude 请求将对话中的 system 消息移到顶层以兼容 Bedrock', () => {
  const fs = require('fs');
  const originalRead = fs.readFileSync;
  mock.method(fs, 'readFileSync', (file, ...args) => file === JOYCODE_AUTH_JSON
    ? JSON.stringify({ tokens: { access_token: 'test-token' }, login_type: 'ERP', color_base_url: 'https://api-ai.example.com' })
    : originalRead(file, ...args));
  try {
    const messages = [
      { role: 'user', content: 'hello' },
      { role: 'system', content: [{ type: 'text', text: 'latest reminder' }] },
    ];
    const request = createJoyCodeDesktopRequest({
      model: 'Claude-Opus-5-hq', system: [{ type: 'text', text: 'original system' }], messages,
      thinking: { type: 'adaptive' }, output_config: { effort: 'high' },
    }, 'request-id', JOYCODE_PROTOCOL.ANTHROPIC, { force: true });
    assert.deepStrictEqual(request.body.messages, [messages[0]]);
    assert.deepStrictEqual(request.body.system, [
      { type: 'text', text: 'original system' },
      { type: 'text', text: 'latest reminder' },
    ]);
    assert.strictEqual(request.body.thinking.type, 'adaptive');
    assert.strictEqual(request.body.output_config.effort, 'high');
    assert.strictEqual(messages[1].role, 'system');
  } finally {
    mock.restoreAll();
  }
});

test('JoyCode Claude 请求兼容字符串形式的 system', () => {
  const fs = require('fs');
  const originalRead = fs.readFileSync;
  mock.method(fs, 'readFileSync', (file, ...args) => file === JOYCODE_AUTH_JSON
    ? JSON.stringify({ tokens: { access_token: 'test-token' }, login_type: 'ERP', color_base_url: 'https://api-ai.example.com' })
    : originalRead(file, ...args));
  try {
    const request = createJoyCodeDesktopRequest({
      model: 'Claude-Opus-5-hq', system: 'original system', messages: [
        { role: 'user', content: 'hello' }, { role: 'system', content: 'latest reminder' },
      ],
    }, 'request-id', JOYCODE_PROTOCOL.ANTHROPIC, { force: true });
    assert.deepStrictEqual(request.body.system, [
      { type: 'text', text: 'original system' }, { type: 'text', text: 'latest reminder' },
    ]);
    assert.deepStrictEqual(request.body.messages, [{ role: 'user', content: 'hello' }]);
  } finally {
    mock.restoreAll();
  }
});

test('JoyCode Anthropic 请求移除 Bedrock 不支持的 context_management，保留工具和思考参数', () => {
  const fs = require('fs');
  const originalRead = fs.readFileSync;
  mock.method(fs, 'readFileSync', (file, ...args) => file === JOYCODE_AUTH_JSON
    ? JSON.stringify({ tokens: { access_token: 'test-token' }, login_type: 'ERP', color_base_url: 'https://api-ai.example.com' })
    : originalRead(file, ...args));
  const payload = {
    model: 'Claude-Opus-5-hq',
    messages: [
      { role: 'user', content: '读取版本号' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'cat package.json' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: '{"version":"1.0.0"}' }] },
    ],
    context_management: { edits: [{ type: 'clear_thinking_20251015', keep: 'all' }] },
    thinking: { type: 'adaptive', display: 'updates' },
    output_config: { effort: 'high' },
  };
  const original = structuredClone(payload);
  try {
    const request = createJoyCodeDesktopRequest(payload, 'request-id', JOYCODE_PROTOCOL.ANTHROPIC, { force: true });
    assert.strictEqual(Object.hasOwn(request.body, 'context_management'), false);
    assert.deepStrictEqual(request.body.messages, payload.messages);
    assert.deepStrictEqual(request.body.thinking, payload.thinking);
    assert.deepStrictEqual(request.body.output_config, payload.output_config);
    assert.deepStrictEqual(payload, original);
    const chat = createJoyCodeDesktopRequest(payload, 'request-id', JOYCODE_PROTOCOL.CHAT, { force: true });
    assert.deepStrictEqual(chat.body.context_management, payload.context_management);
  } finally {
    mock.restoreAll();
  }
});

test('JoyCode Anthropic 缓存断点按 tools、system、messages 合计，为网关预留一个并保留最后三个且不修改输入', () => {
  const fs = require('fs');
  const originalRead = fs.readFileSync;
  mock.method(fs, 'readFileSync', (file, ...args) => file === JOYCODE_AUTH_JSON
    ? JSON.stringify({ tokens: { access_token: 'test-token' }, login_type: 'ERP', color_base_url: 'https://api-ai.example.com' })
    : originalRead(file, ...args));
  const cache = { type: 'ephemeral', ttl: '5m' };
  const text = (value) => ({ type: 'text', text: value, cache_control: cache });
  const payload = {
    model: 'Claude-Opus-5-hq',
    tools: [{ name: 'Bash', input_schema: { type: 'object', properties: { cache_control: { type: 'string' } } }, cache_control: cache }],
    system: [text('instructions'), text('environment'), text('project rules')],
    messages: [
      { role: 'user', content: '读取版本号' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'cat package.json', cache_control: '业务数据' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: '{"version":"1.0.0"}', cache_control: cache }] },
    ],
  };
  const original = structuredClone(payload);
  try {
    const request = createJoyCodeDesktopRequest(payload, 'request-id', JOYCODE_PROTOCOL.ANTHROPIC, { force: true });
    assert.strictEqual(Object.hasOwn(request.body.tools[0], 'cache_control'), false);
    assert.deepStrictEqual(request.body.tools[0].input_schema, payload.tools[0].input_schema);
    assert.deepStrictEqual(request.body.system, [
      { type: 'text', text: 'instructions' }, text('environment'), text('project rules'),
    ]);
    assert.deepStrictEqual(request.body.messages, payload.messages);
    assert.deepStrictEqual(payload, original);
    for (const protocol of [JOYCODE_PROTOCOL.CHAT, JOYCODE_PROTOCOL.RESPONSES]) {
      const unchanged = createJoyCodeDesktopRequest(payload, 'request-id', protocol, { force: true });
      assert.deepStrictEqual(unchanged.body.tools, payload.tools);
      assert.deepStrictEqual(unchanged.body.system, payload.system);
      assert.deepStrictEqual(unchanged.body.messages, payload.messages);
    }
    const continued = { ...payload, messages: [
      ...payload.messages,
      { role: 'system', content: [text('latest reminder')] },
      { role: 'user', content: [text('next turn'), text('latest cache')] },
    ] };
    const beforeContinue = structuredClone(continued);
    const next = createJoyCodeDesktopRequest(continued, 'request-id', JOYCODE_PROTOCOL.ANTHROPIC, { force: true });
    assert.deepStrictEqual(next.body.system, [
      { type: 'text', text: 'instructions' }, { type: 'text', text: 'environment' },
      { type: 'text', text: 'project rules' }, { type: 'text', text: 'latest reminder' },
    ]);
    assert.strictEqual(Object.hasOwn(next.body.tools[0], 'cache_control'), false);
    assert.deepStrictEqual(next.body.messages, continued.messages.filter(message => message.role !== 'system'));
    assert.deepStrictEqual(continued, beforeContinue);
    const history = {
      model: payload.model, system: 'instructions',
      messages: [{ role: 'user', content: [text('oldest'), text('older'), text('recent'), text('newer'), text('latest')] }],
    };
    const originalHistory = structuredClone(history);
    const trimmed = createJoyCodeDesktopRequest(history, 'request-id', JOYCODE_PROTOCOL.ANTHROPIC, { force: true });
    assert.deepStrictEqual(trimmed.body.messages[0].content, [
      { type: 'text', text: 'oldest' }, { type: 'text', text: 'older' }, text('recent'), text('newer'), text('latest'),
    ]);
    assert.deepStrictEqual(history, originalHistory);
  } finally {
    mock.restoreAll();
  }
});

test('JoyCode Anthropic 缓存断点未超限时保持原样，兼容字符串 system 和 content', () => {
  const fs = require('fs');
  const originalRead = fs.readFileSync;
  mock.method(fs, 'readFileSync', (file, ...args) => file === JOYCODE_AUTH_JSON
    ? JSON.stringify({ tokens: { access_token: 'test-token' }, login_type: 'ERP', color_base_url: 'https://api-ai.example.com' })
    : originalRead(file, ...args));
  try {
    for (const count of [0, 1, 3]) {
      const payload = {
        model: 'Claude-Opus-5-hq', system: 'instructions',
        messages: [
          { role: 'user', content: 'hello' },
          { role: 'user', content: Array.from({ length: count }, () => ({ type: 'text', text: 'cached', cache_control: { type: 'ephemeral' } })) },
        ],
      };
      const request = createJoyCodeDesktopRequest(payload, 'request-id', JOYCODE_PROTOCOL.ANTHROPIC, { force: true });
      assert.strictEqual(request.body.system, payload.system);
      assert.deepStrictEqual(request.body.messages, payload.messages);
    }
  } finally {
    mock.restoreAll();
  }
});

test('JoyCode Anthropic 四个客户端缓存断点裁剪为三个，保留读图工具结果及业务字段', () => {
  const fs = require('fs');
  const originalRead = fs.readFileSync;
  mock.method(fs, 'readFileSync', (file, ...args) => file === JOYCODE_AUTH_JSON
    ? JSON.stringify({ tokens: { access_token: 'test-token' }, login_type: 'ERP', color_base_url: 'https://api-ai.example.com' })
    : originalRead(file, ...args));
  const cache = { type: 'ephemeral' };
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'mock-image' } };
  const payload = {
    model: 'Claude-Opus-5-hq',
    tools: [{ name: 'Read', input_schema: { type: 'object', properties: { cache_control: { type: 'string' } } }, cache_control: cache }],
    system: [
      { type: 'text', text: 'instructions', cache_control: cache },
      { type: 'text', text: 'project rules', cache_control: cache },
    ],
    messages: [
      { role: 'user', content: '读取三张图片' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: 'image.png', cache_control: '业务数据' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read-1', content: [image, image, image], cache_control: cache }] },
    ],
  };
  const original = structuredClone(payload);
  try {
    const request = createJoyCodeDesktopRequest(payload, 'request-id', JOYCODE_PROTOCOL.ANTHROPIC, { force: true });
    assert.strictEqual(Object.hasOwn(request.body.tools[0], 'cache_control'), false);
    assert.deepStrictEqual(request.body.tools[0].input_schema, payload.tools[0].input_schema);
    assert.deepStrictEqual(request.body.system, payload.system);
    assert.deepStrictEqual(request.body.messages, payload.messages);
    assert.deepStrictEqual(payload, original);
    const systemOnly = createJoyCodeDesktopRequest({
      model: payload.model, messages: [{ role: 'user', content: 'OK' }],
      system: Array.from({ length: 4 }, (_, index) => ({ type: 'text', text: `instructions ${index}`, cache_control: cache })),
    }, 'request-id', JOYCODE_PROTOCOL.ANTHROPIC, { force: true });
    assert.strictEqual(Object.hasOwn(systemOnly.body.system[0], 'cache_control'), false);
    assert.strictEqual(systemOnly.body.system.filter(block => block.cache_control).length, 3);
    for (const protocol of [JOYCODE_PROTOCOL.CHAT, JOYCODE_PROTOCOL.RESPONSES]) {
      const unchanged = createJoyCodeDesktopRequest(payload, 'request-id', protocol, { force: true });
      assert.deepStrictEqual(unchanged.body.tools, payload.tools);
      assert.deepStrictEqual(unchanged.body.system, payload.system);
      assert.deepStrictEqual(unchanged.body.messages, payload.messages);
    }
  } finally {
    mock.restoreAll();
  }
});

test('JoyCodeResponsesSseUnwrapper 拆掉 JoyCode 多包的 data: 层', () => {
  const unwrapper = new JoyCodeResponsesSseUnwrapper();
  const encoder = new TextEncoder();

  const input = encoder.encode('data: data: {"type":"response.output_text.delta","delta":"Hello"}\n\n');
  const output = unwrapper.add(input);
  assert.ok(output.includes('data: {"type":"response.output_text.delta"'), '应拆掉外层 data: ');
  assert.ok(!output.includes('data: data:'), '不应保留双层 data:');
});

test('JoyCodeResponsesSseUnwrapper 处理 data: event: 格式', () => {
  const unwrapper = new JoyCodeResponsesSseUnwrapper();
  const encoder = new TextEncoder();
  const input = encoder.encode('data: event: response.completed\ndata: data: {"done":true}\n\n');
  const output = unwrapper.add(input);
  assert.ok(output.includes('event: response.completed'), '应拆掉 event 行的外层 data:');
  assert.ok(output.includes('{"done":true}'), '应拆掉 data 行的外层 data:');
});

test('JoyCodeResponsesSseUnwrapper 标准 SSE 格式原样返回', () => {
  const unwrapper = new JoyCodeResponsesSseUnwrapper();
  const encoder = new TextEncoder();
  const standardInput = encoder.encode('data: {"type":"response.completed"}\n\n');
  const standardOutput = unwrapper.add(standardInput);
  assert.ok(standardOutput.includes('data: {"type":"response.completed"}'), '标准 SSE 应原样返回');
});

test('JoyCodeResponsesSseUnwrapper 合并网关分开的 event 和 data 帧，兼容任意分块', () => {
  const input = 'data: event: message_start\r\n\r\ndata: data: {"type":"message_start","text":"你好"}\r\n\r\n'
    + 'data: event: message_stop\r\n\r\ndata: data: {"type":"message_stop"}';
  const expected = 'event: message_start\ndata: {"type":"message_start","text":"你好"}\n\n'
    + 'event: message_stop\ndata: {"type":"message_stop"}';
  const bytes = new TextEncoder().encode(input);
  for (const chunkSize of [1, 7, bytes.length]) {
    const unwrapper = new JoyCodeResponsesSseUnwrapper();
    let output = '';
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      output += unwrapper.add(bytes.slice(offset, offset + chunkSize));
    }
    output += unwrapper.finish();
    assert.strictEqual(output, expected);
  }
});

test('truncateForLog 截断超长日志', () => {
  const short = truncateForLog('hello');
  assert.strictEqual(short.text, 'hello');
  assert.strictEqual(short.truncated, false);

  const long = truncateForLog('x'.repeat(1001));
  assert.strictEqual(long.text.length, 1000);
  assert.strictEqual(long.truncated, true);
});

test('extractCompletionText 从 Chat Completions 响应中提取文本', () => {
  assert.strictEqual(extractCompletionText({
    choices: [{ message: { content: 'Hello world' } }],
  }), 'Hello world');

  assert.strictEqual(extractCompletionText({
    choices: [{ delta: { content: 'Streaming' } }],
  }), 'Streaming');
});

test('GatewayError 包含 statusCode 和 publicMessage', () => {
  const error = new GatewayError(401, '未登录');
  assert.strictEqual(error.statusCode, 401);
  assert.strictEqual(error.publicMessage, '未登录');
  assert.ok(error instanceof Error);
});

test('JOYCODE_AUTH_JSON 指向 ~/.joycode/auth.json', () => {
  const path = require('path');
  const os = require('os');
  assert.strictEqual(JOYCODE_AUTH_JSON, path.join(os.homedir(), '.joycode', 'auth.json'));
});

test('resolveJoyCodeAuthPath 支持环境变量覆盖与 ~ 展开', () => {
  const path = require('path');
  const os = require('os');
  assert.strictEqual(resolveJoyCodeAuthPath({}), JOYCODE_AUTH_JSON);
  assert.strictEqual(resolveJoyCodeAuthPath({ MSG_AGENT_JOYCODE_AUTH_JSON: '   ' }), JOYCODE_AUTH_JSON);
  assert.strictEqual(resolveJoyCodeAuthPath({ MSG_AGENT_JOYCODE_AUTH_JSON: '/tmp/shared/auth.json' }), '/tmp/shared/auth.json');
  assert.strictEqual(resolveJoyCodeAuthPath({ MSG_AGENT_JOYCODE_AUTH_JSON: '~/shared/auth.json' }), path.join(os.homedir(), 'shared', 'auth.json'));
});

test('应用设置可指定登录态文件，清空后恢复默认登录态', () => {
  const path = require('path');
  const os = require('os');
  setJoyCodeAuthPath('~/shared/setting-auth.json');
  assert.strictEqual(resolveJoyCodeAuthPath({}), path.join(os.homedir(), 'shared', 'setting-auth.json'));
  assert.deepStrictEqual(joyCodeAuthPathInfo({}), {
    path: path.join(os.homedir(), 'shared', 'setting-auth.json'),
    source: 'setting',
    exists: false,
    defaultPath: JOYCODE_AUTH_JSON,
    envOverridden: false,
  });

  // 应用设置优先于环境变量，避免“恢复我的登录态”被遗留环境变量覆盖
  assert.strictEqual(resolveJoyCodeAuthPath({ MSG_AGENT_JOYCODE_AUTH_JSON: '/tmp/env-auth.json' }), path.join(os.homedir(), 'shared', 'setting-auth.json'));
  assert.strictEqual(joyCodeAuthPathInfo({ MSG_AGENT_JOYCODE_AUTH_JSON: '/tmp/env-auth.json' }).source, 'setting');
  assert.strictEqual(joyCodeAuthPathInfo({ MSG_AGENT_JOYCODE_AUTH_JSON: '/tmp/env-auth.json' }).envOverridden, true);

  setJoyCodeAuthPath('');
  assert.strictEqual(resolveJoyCodeAuthPath({ MSG_AGENT_JOYCODE_AUTH_JSON: '/tmp/env-auth.json' }), '/tmp/env-auth.json');
  assert.strictEqual(joyCodeAuthPathInfo({ MSG_AGENT_JOYCODE_AUTH_JSON: '/tmp/env-auth.json' }).source, 'env');
  assert.strictEqual(resolveJoyCodeAuthPath({}), JOYCODE_AUTH_JSON);
  assert.strictEqual(joyCodeAuthPathInfo({}).source, 'default');
});

test('MSG_AGENT_JOYCODE_AUTH_JSON 指定后从自定义文件读取登录态', () => {
  const fs = require('fs');
  const customPath = '/tmp/msg-agent-joycode-custom-auth.json';
  const originalRead = fs.readFileSync;
  process.env.MSG_AGENT_JOYCODE_AUTH_JSON = customPath;
  clearJoyCodeLoginCache();
  mock.method(fs, 'readFileSync', (file, ...args) => file === customPath
    ? JSON.stringify({ tokens: { access_token: 'custom-token' }, login_type: 'ERP', base_url: 'https://custom.example.com' })
    : originalRead(file, ...args));
  try {
    const request = createJoyCodeDesktopRequest({
      model: 'GPT-6 Sol', input: 'hello', stream: true,
    }, 'request-id', JOYCODE_PROTOCOL.RESPONSES, { force: true });
    assert.strictEqual(request.headers.ptKey, 'custom-token');
    assert.ok(request.url.startsWith('https://custom.example.com/'));
  } finally {
    delete process.env.MSG_AGENT_JOYCODE_AUTH_JSON;
    clearJoyCodeLoginCache();
    mock.restoreAll();
  }
});

test('自定义登录态文件不可用时不再回退 JoyCode 桌面端登录态', () => {
  const fs = require('fs');
  const customPath = '/tmp/msg-agent-joycode-missing-auth.json';
  const originalRead = fs.readFileSync;
  let fallbackCalled = false;
  process.env.MSG_AGENT_JOYCODE_AUTH_JSON = customPath;
  clearJoyCodeLoginCache();
  mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === customPath) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return originalRead(file, ...args);
  });
  try {
    assert.throws(() => readJoyCodeState({
      force: true,
      readStateVscDb: () => {
        fallbackCalled = true;
        return { jdhLoginInfo: { ptKey: 'desktop-token', loginType: 'ERP', baseUrl: 'https://desktop.example.com' } };
      },
    }), (error) => error.code === JOYCODE_AUTH_ERROR.CODE);
    assert.strictEqual(fallbackCalled, false);
  } finally {
    delete process.env.MSG_AGENT_JOYCODE_AUTH_JSON;
    clearJoyCodeLoginCache();
    mock.restoreAll();
  }
});

test('inferProtocol GPT 系列走 Responses 协议', () => {
  const { inferProtocol } = require('../lib/joycode-gateway-config');
  assert.strictEqual(inferProtocol('GPT-6 Sol'), 'openai-responses');
  assert.strictEqual(inferProtocol('GPT-6 Astra'), 'openai-responses');
  assert.strictEqual(inferProtocol('GPT-5.6 Sol'), 'openai-responses');
  assert.strictEqual(inferProtocol('Claude-Opus-5-hq'), 'openai-responses');
});

test('inferProtocol Kimi/DeepSeek/GLM 等走 Chat Completions 协议', () => {
  const { inferProtocol } = require('../lib/joycode-gateway-config');
  assert.strictEqual(inferProtocol('Kimi-K3-jcloud'), 'openai-chat');
  assert.strictEqual(inferProtocol('DeepSeek-V4.1-Flash'), 'openai-chat');
  assert.strictEqual(inferProtocol('JD-DeepSeek-V4.1-Flash-1214'), 'openai-chat');
  assert.strictEqual(inferProtocol('JD-DeepSeek-V4.1-Flash-1017'), 'openai-chat');
  assert.strictEqual(inferProtocol('DeepSeek-V4-Pro'), 'openai-chat');
  assert.strictEqual(inferProtocol('GLM-5.2-jcloud'), 'openai-chat');
  assert.strictEqual(inferProtocol('MiniMax-M3'), 'openai-chat');
  assert.strictEqual(inferProtocol('Doubao-Seed-2.0-pro'), 'openai-chat');
  assert.strictEqual(inferProtocol('JoyAI-Code-1.5'), 'openai-chat');
});

test('createGatewayError 保留上游业务错误码和状态码', () => {
  const { createGatewayError } = require('../lib/joycode-gateway-proxy');
  const error = createGatewayError({ error: { code: '1032', message: 'HTTP调用异常' } }, 200, 'JoyCode 网关 HTTP 200');
  assert.strictEqual(error.statusCode, 502);
  assert.match(error.publicMessage, /JoyCode 网关 HTTP 200 1032：HTTP调用异常/);
});

test('fetchJoyCodeCliModels 异步执行候选 CLI，不阻塞当前事件循环', async () => {
  const { fetchJoyCodeCliModels } = require('../lib/joycode-gateway-config');
  let finish;
  const pending = fetchJoyCodeCliModels({
    candidates: ['fake-joycode'],
    execFile: (file, args, options, callback) => {
      assert.strictEqual(file, 'fake-joycode');
      assert.deepStrictEqual(args, ['models', '--json']);
      assert.strictEqual(options.timeout, 10000);
      finish = () => callback(null, JSON.stringify({ official: [{ model: 'GPT-6 Sol' }] }), '');
    },
  });
  assert.strictEqual(typeof pending?.then, 'function');
  assert.strictEqual(typeof finish, 'function');
  finish();
  assert.deepStrictEqual(await pending, [{ model: 'GPT-6 Sol', label: 'GPT-6 Sol' }]);
});

test('buildJoyCodeGatewayCatalog 候选 CLI 失败后使用下一个结果', async () => {
  const { buildJoyCodeGatewayCatalog } = require('../lib/joycode-gateway-config');
  const calls = [];
  const catalog = await buildJoyCodeGatewayCatalog({
    candidates: ['bad-cli', 'good-cli'],
    execFile: (file, _args, _options, callback) => {
      calls.push(file);
      setImmediate(() => file === 'bad-cli'
        ? callback(new Error('unavailable'))
        : callback(null, JSON.stringify({ official: [{ model: 'Kimi-K3-jcloud' }] }), ''));
    },
  });
  assert.deepStrictEqual(calls, ['bad-cli', 'good-cli']);
  assert.strictEqual(catalog.models[0].target, 'Kimi-K3-jcloud');
});

test('buildJoyCodeGatewayCatalog 所有 CLI 失败时使用 fallbackModels', async () => {
  const { buildJoyCodeGatewayCatalog } = require('../lib/joycode-gateway-config');
  const catalog = await buildJoyCodeGatewayCatalog({
    candidates: ['bad-cli'], fallbackModels: [{ model: 'GPT-6 Sol' }],
    execFile: (_file, _args, _options, callback) => setImmediate(() => callback(new Error('unavailable'))),
  });
  assert.strictEqual(catalog.models[0].target, 'GPT-6 Sol');
});

test('buildJoyCodeGatewayCatalog 构建带 -joycode 后缀的模型 catalog', async () => {
  const { buildJoyCodeGatewayCatalog, MODEL_SUFFIX } = require('../lib/joycode-gateway-config');
  // 使用 fallbackModels 模拟（当 joycode-cli 不可用时）
  const catalog = await buildJoyCodeGatewayCatalog({
    models: [
      { model: 'GPT-6 Sol', label: 'GPT-6 Sol' },
      { model: 'Kimi-K3-jcloud', label: 'Kimi-K3-jcloud' },
    ],
  });
  assert.ok(catalog.available, '应标记为可用');
  assert.strictEqual(catalog.models.length, 2);
  assert.ok(catalog.models[0].value.endsWith(MODEL_SUFFIX), '模型 value 应以 -joycode 结尾');
  assert.strictEqual(catalog.models[0].target, 'GPT-6 Sol');
  assert.strictEqual(catalog.models[0].source, 'joycode-gateway');
  // GPT-6 Sol → Responses
  const gptModel = catalog.models.find((m) => m.target === 'GPT-6 Sol');
  assert.strictEqual(gptModel.protocol, 'openai-responses');
  // Kimi → Chat
  const kimiModel = catalog.models.find((m) => m.target === 'Kimi-K3-jcloud');
  assert.strictEqual(kimiModel.protocol, 'openai-chat');
});

test('buildJoyCodeGatewayCatalog 无模型时返回 available=false', async () => {
  const { buildJoyCodeGatewayCatalog } = require('../lib/joycode-gateway-config');
  const catalog = await buildJoyCodeGatewayCatalog({ models: [], fallbackModels: [], skipCliFetch: true });
  assert.strictEqual(catalog.available, false);
  assert.strictEqual(catalog.models.length, 0);
});

test('mergeJoyCodeGatewayCatalog 将网关模型合并到配置中', async () => {
  const { buildJoyCodeGatewayCatalog, mergeJoyCodeGatewayCatalog } = require('../lib/joycode-gateway-config');
  const catalog = await buildJoyCodeGatewayCatalog({
    models: [{ model: 'GPT-6 Sol', label: 'GPT-6 Sol' }],
  });
  const merged = mergeJoyCodeGatewayCatalog({ defaultEngine: 'codex' }, catalog);
  assert.ok(merged.joycodeGateway, '应包含 joycodeGateway 配置段');
  const gwModels = merged.jdGateway.authorizedModels.filter((m) => m.source === 'joycode-gateway');
  assert.strictEqual(gwModels.length, 1, 'authorizedModels 应包含 joycode-gateway 模型');
  assert.ok(gwModels[0].value.endsWith('-joycode'));
});
