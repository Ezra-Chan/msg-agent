'use strict';

const BRIDGE_URL = process.env.MSG_AGENT_COMPUTER_BRIDGE_URL || '';
const BRIDGE_TOKEN = process.env.MSG_AGENT_COMPUTER_BRIDGE_TOKEN || '';

const APP_ARG = { type: 'string', description: '应用的 bundle id、名称或运行中的 pid；先用 list_apps 查看' };
const REF_ARG = { type: 'string', description: 'get_app_state / find_elements 返回的 ref（带快照前缀）。界面变化后动作会返回 STALE_REF 或 AMBIGUOUS_TARGET，此时重新读取界面，不要猜坐标' };
const FOREGROUND_ARG = { type: 'boolean', description: '默认 false（后台/headless）：不激活应用、不移动真实鼠标。只有元素没有 AX 动作、必须模拟全局鼠标时才传 true；传之前必须先征得用户同意，它会短暂把目标应用切到前台并移动真实指针' };

const TOOLS = [
  {
    name: 'list_apps',
    description: '列出当前正在运行、可被操作的 macOS 应用。只读。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_app_state',
    description: '读取应用的无障碍（Accessibility）树，返回窗口和元素 ref、角色、标题、位置、可用动作。浏览器（Chrome/Safari/Edge 等）的网页元素也能读到。ref 绑定本次快照；界面变化后动作会明确返回 STALE_REF。返回体积有上限，结果为压缩后的紧凑字段。大界面先 skeleton:true 看结构，再用 interactive:true（只看可操作元素，最省）或 find_elements 定位，或用 root 钻取子树。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        windowId: { type: 'number', description: '可选，只读取指定窗口' },
        maxDepth: { type: 'number', description: '可选，遍历深度，默认 20，最大 40（浏览器网页元素通常在第 12~16 层，调太浅会看不到页面内容）' },
        maxElements: { type: 'number', description: '可选，最多遍历元素数，默认 800' },
        maxBytes: { type: 'number', description: '可选，返回内容字节预算，默认 64000；超预算会截断并返回 hint。想一次看完整大页面时可调大，但会显著变慢' },
        skeleton: { type: 'boolean', description: '可选，只返回浅层结构（深度 2），适合第一次了解界面' },
        interactive: { type: 'boolean', description: '可选，只返回可操作/可聚焦元素，过滤静态文本，显著减少 token。浏览器页面建议先用它' },
        root: { type: 'string', description: '可选，元素 ref；只读取这棵子树，用于从 skeleton 逐层钻取' },
      },
      required: ['app'],
    },
  },
  {
    name: 'find_elements',
    description: '按 role / name / value 过滤无障碍树，只返回匹配元素。适合在大界面里快速定位按钮、输入框，比拉整棵树省 token。role、name、value 至少给一个；name 是包含匹配。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        role: { type: 'string', description: '角色，包含匹配，如 button、textfield、menuitem' },
        name: { type: 'string', description: '名称/标题/描述/占位符，包含匹配' },
        value: { type: 'string', description: '当前值，包含匹配' },
        windowId: { type: 'number', description: '可选，只搜索指定窗口' },
        root: { type: 'string', description: '可选，只搜索这个 ref 的子树' },
        maxResults: { type: 'number', description: '可选，最多返回条数，默认 30' },
      },
      required: ['app'],
    },
  },
  {
    name: 'wait_for',
    description: '等待界面达到预期条件，替代固定 sleep，用于确认动作结果。condition：exists（默认）/gone/value/title/focused/enabled。等待本身不发输入，超时会返回 WAIT_TIMEOUT 和最后状态。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        ref: REF_ARG,
        role: { type: 'string', description: '未传 ref 时按角色查找' },
        name: { type: 'string', description: '未传 ref 时按名称查找，包含匹配' },
        condition: { type: 'string', enum: ['exists', 'gone', 'value', 'title', 'focused', 'enabled'], description: '默认 exists' },
        value: { type: 'string', description: 'condition 为 value/title 时的目标值' },
        timeoutMs: { type: 'number', description: '可选，默认 5000，最大 30000' },
        intervalMs: { type: 'number', description: '可选，轮询间隔，默认 250' },
      },
      required: ['app'],
    },
  },
  {
    name: 'click',
    description: '点击元素（优先）或屏幕坐标。传 ref 时走 AXPress，在后台完成，不抢焦点、不动鼠标；元素没有 AX 动作时返回 NEEDS_FOREGROUND，本次不会产生任何点击，不要自行改用 foreground:true，先征得用户同意。返回的 focus.requested/changed/unexpected 表示这一步有没有把前台应用换掉；disposition.verified 表示元素状态是否可观测到变化，需要确认结果时接着用 wait_for，不要重复点击。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        ref: REF_ARG,
        x: { type: 'number', description: '屏幕坐标 X（仅 ref 不可用时）' },
        y: { type: 'number', description: '屏幕坐标 Y（仅 ref 不可用时）' },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        clickCount: { type: 'number', description: '点击次数，默认 1' },
        foreground: FOREGROUND_ARG,
      },
      required: ['app'],
    },
  },
  {
    name: 'drag',
    description: '从一组屏幕坐标拖拽到另一组坐标；坐标使用全局屏幕点（points）。拖拽必须模拟真实鼠标，默认后台模式会返回 NEEDS_FOREGROUND，确认可抢焦点后带 foreground:true 重试。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        fromX: { type: 'number' },
        fromY: { type: 'number' },
        toX: { type: 'number' },
        toY: { type: 'number' },
        foreground: FOREGROUND_ARG,
      },
      required: ['app', 'fromX', 'fromY', 'toX', 'toY'],
    },
  },
  {
    name: 'type_text',
    description: '输入文本。优先给 ref：可编辑元素直接写 AXValue；否则用 AX 把焦点放到元素上，再把键盘事件直接投递给目标进程，默认不激活应用。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        ref: REF_ARG,
        text: { type: 'string' },
        foreground: FOREGROUND_ARG,
      },
      required: ['app', 'text'],
    },
  },
  {
    name: 'press_key',
    description: '发送按键，如 return、tab、escape、up、cmd+s、cmd+shift+p。默认把按键直接投递给目标进程，不抢焦点；个别应用只接受全局按键时带 foreground:true。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        key: { type: 'string' },
        foreground: FOREGROUND_ARG,
      },
      required: ['app', 'key'],
    },
  },
  {
    name: 'scroll',
    description: '在应用内滚动。可传 ref 指定元素位置，不传则在当前鼠标位置滚动。默认把滚轮事件直接投递给目标进程，不抢焦点。',
    inputSchema: {
      type: 'object',
      properties: {
        app: APP_ARG,
        ref: REF_ARG,
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        amount: { type: 'number', description: '像素，默认 480' },
        foreground: FOREGROUND_ARG,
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
  find_elements: (args) => ['find_elements', [args]],
  wait_for: (args) => ['wait_for', [args]],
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

// 工具结果直接给模型读，紧凑 JSON 比缩进格式省 10%~20% token。
function toolContent(result) {
  return { content: [{ type: 'text', text: JSON.stringify(result) }] };
}

async function handle(message) {
  if (message.method === 'initialize') {
    return {
      protocolVersion: message.params?.protocolVersion || '2025-03-26',
      capabilities: { tools: {} },
      serverInfo: { name: 'msg-agent-computer', version: '1.3.0' },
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
            text: `${JSON.stringify(metadata)}\n截图已保存到 ${result.filePath}。请在最终回复中原样保留 [[SCREENSHOT:${result.filePath}]] 标记，以便查看本地截图；不会自动上传 JoySpace。`,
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
