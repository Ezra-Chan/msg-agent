'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const BRIDGE_URL = process.env.MSG_AGENT_BROWSER_BRIDGE_URL || '';
const BRIDGE_TOKEN = process.env.MSG_AGENT_BROWSER_BRIDGE_TOKEN || '';

const TOOLS = [
  ['browser_list_tabs', '读取当前浏览器标签页和页面状态', { type: 'object', properties: {} }],
  ['browser_open', '在当前标签页打开网页', { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }],
  ['browser_navigate', '导航当前网页', { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }],
  ['browser_back', '后退', { type: 'object', properties: {} }],
  ['browser_forward', '前进', { type: 'object', properties: {} }],
  ['browser_reload', '刷新当前网页', { type: 'object', properties: {} }],
  ['browser_get_page_snapshot', '获取当前页面可操作元素快照，后续操作可使用 ref', { type: 'object', properties: {} }],
  ['browser_click', '点击页面元素', { type: 'object', properties: { target: { type: 'string', description: '元素 ref 或 CSS 选择器' } }, required: ['target'] }],
  ['browser_fill', '填写输入框', { type: 'object', properties: { target: { type: 'string' }, value: { type: 'string' } }, required: ['target', 'value'] }],
  ['browser_press_key', '向当前页面发送按键', { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] }],
  ['browser_get_console_logs', '读取控制台日志', { type: 'object', properties: { query: { type: 'string' }, levels: { type: 'array', items: { type: 'string' } } } }],
  ['browser_get_requests', '读取网络请求', { type: 'object', properties: { query: { type: 'string' } } }],
  ['browser_get_response_body', '读取指定请求的响应正文，最大 2 MB', { type: 'object', properties: { requestId: { type: 'string' } }, required: ['requestId'] }],
  ['browser_take_screenshot', '截取当前网页', { type: 'object', properties: { fullPage: { type: 'boolean' } } }],
  ['browser_wait_for', '等待选择器或文字出现', { type: 'object', properties: { selector: { type: 'string' }, text: { type: 'string' }, timeout: { type: 'number' } } }],
].map(([name, description, inputSchema]) => ({ name, description, inputSchema }));

const TOOL_CALLS = {
  browser_list_tabs: () => ['getAgentState', []],
  browser_open: (args) => ['open', [args.url]],
  browser_navigate: (args) => ['navigate', [args.url]],
  browser_back: () => ['goBack', []],
  browser_forward: () => ['goForward', []],
  browser_reload: () => ['reload', []],
  browser_get_page_snapshot: () => ['getPageSnapshot', []],
  browser_click: (args) => ['click', [args.target]],
  browser_fill: (args) => ['fill', [args.target, args.value]],
  browser_press_key: (args) => ['pressKey', [args.key]],
  browser_get_console_logs: (args) => ['getConsoleLogs', [{ query: args.query, levels: args.levels }]],
  browser_get_requests: (args) => ['getRequests', [{ query: args.query }]],
  browser_get_response_body: (args) => ['getResponseBody', [args.requestId]],
  browser_take_screenshot: (args) => ['takeScreenshot', [{ fullPage: args.fullPage === true }]],
  browser_wait_for: (args) => ['waitFor', [{ selector: args.selector, text: args.text, timeout: args.timeout }]],
};

async function callBridge(method, args) {
  if (!BRIDGE_URL || !BRIDGE_TOKEN) throw new Error('内置浏览器桥接服务未启动');
  const response = await fetch(`${BRIDGE_URL}/call`, {
    method: 'POST',
    headers: { authorization: `Bearer ${BRIDGE_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ method, args }),
    signal: AbortSignal.timeout(60000),
  });
  const payload = await response.json();
  if (!response.ok || !payload.ok) throw new Error(payload.error || `浏览器调用失败（${response.status}）`);
  return payload.result;
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handle(message) {
  if (message.method === 'initialize') {
    return {
      protocolVersion: message.params?.protocolVersion || '2025-03-26',
      capabilities: { tools: {} },
      serverInfo: { name: 'msg-agent-browser', version: '1.0.0' },
    };
  }
  if (message.method === 'tools/list') return { tools: TOOLS };
  if (message.method === 'tools/call') {
    const buildCall = TOOL_CALLS[message.params?.name];
    if (!buildCall) throw new Error('未知浏览器工具');
    const [method, args] = buildCall(message.params?.arguments || {});
    const result = await callBridge(method, args);
    if (message.params.name === 'browser_take_screenshot') {
      const directory = path.join(os.tmpdir(), 'msg-agent-browser-screenshots');
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      try { fs.chmodSync(directory, 0o700); } catch (_) {}
      const filePath = path.join(directory, `screenshot-${Date.now()}-${Math.random().toString(16).slice(2)}.png`);
      fs.writeFileSync(filePath, Buffer.from(result.data, 'base64'), { mode: 0o600 });
      return { content: [
        { type: 'image', data: result.data, mimeType: result.mimeType },
        { type: 'text', text: `截图已保存到 ${filePath}。请在最终回复中原样保留 [[SCREENSHOT:${filePath}]] 标记，以便查看本地截图；不会自动上传 JoySpace。` },
      ] };
    }
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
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
