'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const [directory, tool = 'browser_get_page_snapshot', input = '{}'] = process.argv.slice(2);
if (!directory) throw new Error('用法：node scripts/preview-workspace-tool.js <预览目录> <browser 工具名> [JSON 参数]');
const connection = JSON.parse(fs.readFileSync(path.join(directory, 'inspector.json'), 'utf8'));
const result = spawnSync(process.execPath, [path.join(__dirname, '../app/browser/browser-mcp-server.js')], {
  env: { ...process.env, MSG_AGENT_BROWSER_BRIDGE_URL: connection.url, MSG_AGENT_BROWSER_BRIDGE_TOKEN: connection.token },
  input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: JSON.parse(input) } })}\n`,
  encoding: 'utf8',
  maxBuffer: 30 * 1024 * 1024,
});
if (result.status !== 0) throw new Error(result.stderr || '预览工具执行失败');
for (const line of result.stdout.trim().split('\n')) {
  const response = JSON.parse(line);
  if (response.error) throw new Error(response.error.message);
  for (const content of response.result?.content || []) {
    if (content.type !== 'text') continue;
    if (tool === 'browser_get_page_snapshot') {
      const snapshot = JSON.parse(content.text);
      console.log(JSON.stringify({ ...snapshot, nodes: snapshot.nodes.map(({ ref, tag, name, value }) => ({ ref, tag, name, value })) }, null, 2));
    } else console.log(content.text);
  }
}
