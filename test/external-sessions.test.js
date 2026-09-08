'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  findExternalSession,
  listExternalSessions,
  parseResumeInput,
} = require('../lib/external-sessions');

function writeJsonl(filePath, rows) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
}

test('扫描 Claude 与 Codex 最近会话并忽略 Claude subagent', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-external-sessions-'));
  const claudeRoot = path.join(root, 'claude');
  const codexRoot = path.join(root, 'codex');
  const claudeWorkdir = path.join(root, 'claude-project');
  const codexWorkdir = path.join(root, 'codex-project');
  fs.mkdirSync(claudeWorkdir);
  fs.mkdirSync(codexWorkdir);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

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

  const sessions = listExternalSessions({ claudeRoots: [claudeRoot], codexRoots: [codexRoot] });

  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].engine, 'codex');
  assert.equal(sessions[0].title, '修复订单页面');
  assert.equal(sessions[0].permissionMode, 'bypassPermissions');
  assert.equal(sessions[1].title, '登录功能');
  assert.equal(findExternalSession('claude', 'child-session', { claudeRoots: [claudeRoot], codexRoots: [codexRoot] }), null);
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
});
