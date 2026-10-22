'use strict';

const BRIDGE_URL = process.env.MSG_AGENT_COMPUTER_BRIDGE_URL || '';
const BRIDGE_TOKEN = process.env.MSG_AGENT_COMPUTER_BRIDGE_TOKEN || '';

const APP_ARG = { type: 'string', description: '应用的 bundle id、名称或运行中的 pid；先用 list_apps 查看' };
const REF_ARG = { type: 'string', description: 'get_app_state 返回的元素 ref；UI 变化后可能失效，需重新获取' };

const TOOLS = [
  {
    name: 'list_apps',
    description: '列出当前正在运行、可被操作的 macOS 应用。只读。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_app_state',
    description: '读取应用的无障碍（Accessibility）树，返回窗口和可操作元素 ref、角色、标题、位置、可用动作。操作前先调用它，优先按 ref 操作。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        windowId: { type: 'number', description: '可选，只读取指定窗口' },
        maxDepth: { type: 'number', description: '可选，遍历深度，默认 10' },
        maxElements: { type: 'number', description: '可选，最多返回元素数，默认 800' },
      },
      required: ['app'],
    },
  },
  {
    name: 'click',
    description: '点击元素（优先）或屏幕坐标。传 ref 时优先使用 AXPress 后台动作；没有 AX 动作才回退到鼠标点击。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        ref: REF_ARG,
        x: { type: 'number', description: '屏幕坐标 X（仅 ref 不可用时）' },
        y: { type: 'number', description: '屏幕坐标 Y（仅 ref 不可用时）' },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        clickCount: { type: 'number', description: '点击次数，默认 1' },
      },
      required: ['app'],
    },
  },
  {
    name: 'drag',
    description: '从一组屏幕坐标拖拽到另一组坐标；坐标使用全局屏幕点（points）。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        fromX: { type: 'number' },
        fromY: { type: 'number' },
        toX: { type: 'number' },
        toY: { type: 'number' },
      },
      required: ['app', 'fromX', 'fromY', 'toX', 'toY'],
    },
  },
  {
    name: 'type_text',
    description: '输入文本。优先给 ref：可编辑元素直接写 AXValue；否则先聚焦元素并发送键盘事件。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        ref: REF_ARG,
        text: { type: 'string' },
      },
      required: ['app', 'text'],
    },
  },
  {
    name: 'press_key',
    description: '发送按键，如 return、tab、escape、up、cmd+s、cmd+shift+p。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        key: { type: 'string' },
      },
      required: ['app', 'key'],
    },
  },
  {
    name: 'scroll',
    description: '在应用内滚动。可传 ref 指定元素位置，不传则在当前鼠标位置滚动。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        ref: REF_ARG,
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        amount: { type: 'number', description: '像素，默认 480' },
      },
      required: ['app', 'direction'],
    },
  },
  {
    name: 'set_value',
    description: '通过 AX 直接设置输入框/文本区的值，通常比模拟键盘更稳，也不会抢焦点。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        ref: REF_ARG,
        value: { type: 'string' },
      },
      required: ['app', 'ref', 'value'],
    },
  },
  {
    name: 'perform_secondary_action',
    description: '执行元素暴露的次要 AX 动作，例如 AXShowMenu、AXIncrement、AXDecrement。可用动作见 get_app_state 返回的 actions。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        ref: REF_ARG,
        action: { type: 'string', description: 'AX 动作名，如 AXShowMenu' },
      },
      required: ['app', 'ref', 'action'],
    },
  },
  {
    name: 'screenshot',
    description: '截取应用当前窗口，返回 JPEG 图片和本地缓存路径。截图会压缩到 1280 宽，不写入会话；图片可能缩放，点击坐标必须以 get_app_state 的 x/y 为准，不要按截图像素换算。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        windowId: { type: 'number', description: '可选，指定窗口' },
        maxWidth: { type: 'number', description: '可选，最大宽度，默认 1280' },
      },
      required: ['app'],
    },
  },
];

const TOOL_CALLS = {
  list_apps: () => ['list_apps', []],
  get_app_state: (args) => ['get_app_state', [args]],
  screenshot: (args) => ['screenshot', [args]],
  click: (args) => ['click', [args]],
  drag: (args) => ['drag', [args]],
  type_text: (args) => ['type_text', [args]],
  press_key: (args) => ['press_key', [args]],
  scroll: (args) => ['scroll', [args]],
  set_value: (args) => ['set_value', [args]],
  perform_secondary_action: (args) => ['perform_secondary_action', [args]],
};

async function callBridge(method, args) {
  if (!BRIDGE_URL || !BRIDGE_TOKEN) throw new Error('电脑操作桥接服务未启动');
  const response = await fetch(`${BRIDGE_URL}/call`, {
    method: 'POST',
    headers: { authorization: `Bearer ${BRIDGE_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ method, args: Array.isArray(args) ? args : [args] }),
    signal: AbortSignal.timeout(120000),
  });
  const payload = await response.json();
  if (!response.ok || !payload.ok) throw new Error(payload.error || `电脑操作失败（${response.status}）`);
  return payload.result;
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function toolContent(result) {
  return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
}

async function handle(message) {
  if (message.method === 'initialize') {
    return {
      protocolVersion: message.params?.protocolVersion || '2025-03-26',
      capabilities: { tools: {} },
      serverInfo: { name: 'msg-agent-computer', version: '1.0.0' },
    };
  }
  if (message.method === 'tools/list') return { tools: TOOLS };
  if (message.method === 'tools/call') {
    const name = message.params?.name;
    const buildCall = TOOL_CALLS[name];
    if (!buildCall) throw new Error('未知电脑操作工具');
    const [method, args] = buildCall(message.params?.arguments || {});
    const result = await callBridge(method, args);
    if (name === 'screenshot') {
      const metadata = {
        app: result.app,
        title: result.title,
        windowId: result.windowId,
        width: result.width,
        height: result.height,
        bytes: result.bytes,
        filePath: result.filePath,
      };
      return {
        content: [
          { type: 'image', data: result.data, mimeType: result.mimeType || 'image/jpeg' },
          {
            type: 'text',
            text: `${JSON.stringify(metadata, null, 2)}\n截图已保存到 ${result.filePath}。请在最终回复中原样保留 [[SCREENSHOT:${result.filePath}]] 标记，以便查看本地截图；不会自动上传 JoySpace。`,
          },
        ],
      };
    }
    return toolContent(result);
  }
  return {};
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  input += chunk;
  let newline;
  while ((newline = input.indexOf('\n')) >= 0) {
    const line = input.slice(0, newline).trim();
    input = input.slice(newline + 1);
    if (!line) continue;
    let message;
    try { message = JSON.parse(line); }
    catch (_) { continue; }
    if (message.id == null) continue;
    Promise.resolve(handle(message)).then(
      (result) => send({ jsonrpc: '2.0', id: message.id, result }),
      (error) => send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: error.message } }),
    );
  }
});
