'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  collectAttachedSessionKeys,
  findExternalSession,
  listExternalSessions,
  parseResumeInput,
} = require('../lib/external-sessions');

test('收集产品绑定的顶层、项目和导入 Session', () => {
  const keys = collectAttachedSessionKeys([
    { sessionId: 'self-claude', sessionEngine: 'claude' },
    { sessionId: 'legacy-codex', engine: 'codex' },
    { projectSessions: { project: { sessionId: 'project-codex', engine: 'codex' } } },
    { importedSession: { sessionId: 'imported-claude', engine: 'claude' } },
  ]);

  assert.deepEqual([...keys], [
    'claude:self-claude',
    'codex:legacy-codex',
    'codex:project-codex',
    'claude:imported-claude',
  ]);
});

test('外部会话导入仅保留在新任务的右键菜单', () => {
  const chatSource = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const sidebarSource = fs.readFileSync('app/renderer/src/components/Sidebar.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.doesNotMatch(chatSource, />续接外部会话<\/Button>/);
  assert.match(sidebarSource, /label: '续接外部会话'/);
  assert.match(sidebarSource, /trigger=\{\['contextMenu'\]\}/);
  assert.doesNotMatch(sidebarSource, /<Dropdown\.Button/);
  assert.match(styles, /\.new-message-button \{[\s\S]*background: linear-gradient/);
});

function writeJsonl(filePath, rows) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
}

test('扫描 Claude / Codex / JoyCode 最近会话并忽略 Claude subagent', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-external-sessions-'));
  const claudeRoot = path.join(root, 'claude');
  const codexRoot = path.join(root, 'codex');
  const joycodeRoot = path.join(root, 'joycode');
  const claudeWorkdir = path.join(root, 'claude-project');
  const codexWorkdir = path.join(root, 'codex-project');
  fs.mkdirSync(claudeWorkdir);
  fs.mkdirSync(codexWorkdir);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const roots = { claudeRoots: [claudeRoot], codexRoots: [codexRoot], joycodeRoots: [joycodeRoot] };

  writeJsonl(path.join(claudeRoot, 'project', 'claude-session.jsonl'), [
    { type: 'user', sessionId: 'claude-session', cwd: claudeWorkdir, timestamp: '2026-01-01T00:00:00.000Z', message: { role: 'user', content: '实现登录功能' } },
    { type: 'ai-title', sessionId: 'claude-session', aiTitle: '登录功能' },
  ]);
  writeJsonl(path.join(claudeRoot, 'project', 'subagents', 'agent-child.jsonl'), [
    { type: 'user', sessionId: 'child-session', cwd: claudeWorkdir, message: { role: 'user', content: '子任务' } },
  ]);
  writeJsonl(path.join(codexRoot, 'rollout-codex-session.jsonl'), [
    { timestamp: '2026-01-02T00:00:00.000Z', type: 'session_meta', payload: { id: 'codex-session', cwd: codexWorkdir, source: 'cli' } },
    { timestamp: '2026-01-02T00:00:01.000Z', type: 'turn_context', payload: { cwd: codexWorkdir, model: 'gpt-test', effort: 'high', sandbox_policy: { type: 'danger-full-access' } } },
    { timestamp: '2026-01-02T00:00:02.000Z', type: 'event_msg', payload: { type: 'user_message', message: '修复订单页面' } },
  ]);
  writeJsonl(path.join(codexRoot, 'rollout-product-session.jsonl'), [
    { timestamp: '2026-01-03T00:00:00.000Z', type: 'session_meta', payload: { id: 'product-session', cwd: codexWorkdir, source: 'vscode', originator: 'msg-agent' } },
    { timestamp: '2026-01-03T00:00:01.000Z', type: 'event_msg', payload: { type: 'user_message', message: '产品内部任务' } },
  ]);
  writeJsonl(path.join(codexRoot, 'rollout-exec-session.jsonl'), [
    { timestamp: '2026-01-04T00:00:00.000Z', type: 'session_meta', payload: { id: 'exec-session', cwd: codexWorkdir, source: 'exec', originator: 'codex_exec' } },
    { timestamp: '2026-01-04T00:00:01.000Z', type: 'event_msg', payload: { type: 'user_message', message: '非交互执行任务' } },
  ]);
  writeJsonl(path.join(joycodeRoot, '2026', 'rollout-joycode-session.jsonl'), [
    { timestamp: '2026-01-05T00:00:00.000Z', type: 'session_meta', payload: { id: 'joycode-session', cwd: codexWorkdir, source: 'cli' } },
    { timestamp: '2026-01-05T00:00:01.000Z', type: 'turn_context', payload: { cwd: codexWorkdir, model: 'Claude-Opus-5-hq', effort: 'high', sandbox_policy: { type: 'workspace-write' } } },
    { timestamp: '2026-01-05T00:00:02.000Z', type: 'event_msg', payload: { type: 'user_message', message: '接入新引擎' } },
  ]);
  writeJsonl(path.join(joycodeRoot, '2026', 'rollout-joycode-product.jsonl'), [
    { timestamp: '2026-01-06T00:00:00.000Z', type: 'session_meta', payload: { id: 'joycode-product', cwd: codexWorkdir, source: 'exec', originator: 'msg-agent' } },
    { timestamp: '2026-01-06T00:00:01.000Z', type: 'event_msg', payload: { type: 'user_message', message: '产品内部任务' } },
  ]);

  const sessions = listExternalSessions(roots);

  assert.equal(sessions.length, 3);
  assert.equal(sessions[0].engine, 'joycode');
  assert.equal(sessions[0].title, '接入新引擎');
  assert.equal(sessions[0].permissionMode, 'acceptEdits');
  assert.equal(sessions[1].engine, 'codex');
  assert.equal(sessions[1].title, '修复订单页面');
  assert.equal(sessions[1].permissionMode, 'bypassPermissions');
  assert.equal(sessions[2].title, '登录功能');
  assert.equal(findExternalSession('claude', 'child-session', roots), null);
  assert.ok(findExternalSession('codex', 'product-session', roots));
  assert.equal(findExternalSession('joycode', 'joycode-session', roots).id, 'joycode:joycode-session');

  const withoutAttached = listExternalSessions({
    ...roots,
    excludedSessionKeys: ['claude:claude-session'],
  });
  assert.deepEqual(withoutAttached.map((session) => session.id), ['joycode:joycode-session', 'codex:codex-session']);

  const limited = listExternalSessions({ ...roots, limit: 1 });
  assert.equal(limited.length, 1);
  assert.equal(limited[0].id, 'joycode:joycode-session');
});

test('导入弹窗按目录折叠分组并支持多选，页签提示相互隔离', () => {
  const source = fs.readFileSync('app/renderer/src/components/ExternalSessionImportModal.jsx', 'utf8');
  assert.match(source, /const \[selectedIds, setSelectedIds\] = useState\(\[\]\)/);
  assert.match(source, /<Collapse/);
  assert.match(source, /activeTab === 'recent' && selectedSessions\.length/);
  assert.match(source, /activeTab === 'paste' && inspectedSession/);
  assert.match(source, /for \(const session of targets\)/);
});

test('解析复制出的 Claude 和 Codex 续接命令', () => {
  assert.deepEqual(
    parseResumeInput("cd '/tmp/a project' && claude --resume claude-session --model sonnet"),
    { ok: true, engine: 'claude', sessionId: 'claude-session', cwd: path.resolve('/tmp/a project') },
  );
  assert.deepEqual(
    parseResumeInput('cd /tmp/codex && codex exec resume codex-session -m gpt-test'),
    { ok: true, engine: 'codex', sessionId: 'codex-session', cwd: path.resolve('/tmp/codex') },
  );
  assert.deepEqual(
    parseResumeInput('raw-session-id', { engine: 'codex', cwd: '/tmp/raw' }),
    { ok: true, engine: 'codex', sessionId: 'raw-session-id', cwd: path.resolve('/tmp/raw') },
  );
  assert.deepEqual(
    parseResumeInput('cd /tmp/jc && joycode-cli exec resume joycode-session -m Claude-Opus-5-hq'),
    { ok: true, engine: 'joycode', sessionId: 'joycode-session', cwd: path.resolve('/tmp/jc') },
  );
  assert.deepEqual(
    parseResumeInput('jc resume joycode-session'),
    { ok: true, engine: 'joycode', sessionId: 'joycode-session', cwd: '' },
  );
});
