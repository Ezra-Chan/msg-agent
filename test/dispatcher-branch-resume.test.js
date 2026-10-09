'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mock } = require('node:test');
const { PERMISSION_MODE } = require('../lib/permissions');
const { isProjectTurnWrite } = require('../lib/task-types');

test('同一会话只读后追加写任务仍续接，并明确沿用当前分支与未提交改动', async (context) => {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-branch-resume-'));
  context.after(() => {
    mock.restoreAll();
    delete require.cache[require.resolve('../lib/dispatcher')];
    fs.rmSync(workdir, { recursive: true, force: true });
  });

  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: workdir, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('config', 'user.name', 'Msg Agent Test');
  git('config', 'user.email', 'test@example.com');
  const source = path.join(workdir, 'sample.txt');
  fs.writeFileSync(source, 'original\n');
  git('add', 'sample.txt');
  git('commit', '-qm', 'initial');
  fs.writeFileSync(source, 'staged\n');
  git('add', 'sample.txt');
  fs.writeFileSync(source, 'unstaged\n');
  const originalStatus = git('status', '--porcelain');

  const calls = [];
  mock.method(require('../lib/claude'), 'callClaude', async (prompt, options) => {
    calls.push({ prompt, ...options });
    return { result: '任务已完成', isError: false, sessionId: 'existing-session' };
  });
  mock.method(require('../lib/codex'), 'callCodexSteerable', async (prompt, options) => {
    calls.push({ prompt, ...options });
    return { result: '任务已完成', isError: false, sessionId: 'existing-session' };
  });
  mock.method(require('../app/config'), 'loadConfig', () => ({ headroom: { enabled: false }, builtInBrowserEnabled: false }));
  mock.method(require('../lib/memory'), 'readMemoryContextHybrid', async () => ({ global: '', project: '', hits: [] }));
  delete require.cache[require.resolve('../lib/dispatcher')];
  const { dispatch } = require('../lib/dispatcher');
  const project = { id: 'project-a', path: workdir };
  const read = await dispatch({ project, taskType: 'query', taskDescription: '检查原需求', isWrite: false }, {
    engine: 'claude', workdir, permissionMode: PERMISSION_MODE.FULL_ACCESS,
  });
  await dispatch({ project, taskType: 'query', taskDescription: '继续修改原需求', isWrite: true }, {
    engine: 'claude', workdir, resumeSessionId: read.sessionId, sessionContext: read.contextState,
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].permissionMode, PERMISSION_MODE.FULL_ACCESS);
  assert.doesNotMatch(calls[0].prompt, /【新建分支纪律】|【需求↔分支/);
  assert.ok(!calls[0].allowedTools.some((tool) => /git (?:add|commit)/.test(tool)));
  assert.equal(calls[1].resumeSessionId, 'existing-session');
  assert.match(calls[1].prompt, /同一项目会话内追加原需求的任务，默认沿用当前分支和已有改动/);
  assert.match(calls[1].prompt, /工作区不干净时不要切分支或自动暂存/);
  assert.match(calls[1].prompt, /【本轮续接】这是同一底层 Agent 会话的后续请求，不是新会话/);
  assert.match(calls[1].prompt, /不要仅因已有未提交改动再次询问是直接修改还是暂存/);

  const codexRead = await dispatch({ project, taskType: 'query', taskDescription: '检查原需求', isWrite: false }, {
    engine: 'codex', workdir, permissionMode: PERMISSION_MODE.FULL_ACCESS,
  });
  await dispatch({ project, taskType: 'query', taskDescription: '继续修改原需求', isWrite: true }, {
    engine: 'codex', workdir, resumeSessionId: codexRead.sessionId, sessionContext: codexRead.contextState,
  });
  assert.equal(calls.length, 4);
  assert.equal(calls[2].permissionMode, PERMISSION_MODE.FULL_ACCESS);
  assert.equal(calls[2].threadPermissionMode, PERMISSION_MODE.FULL_ACCESS);
  assert.doesNotMatch(calls[2].prompt, /【新建分支纪律】|【需求↔分支/);
  assert.equal(calls[3].resumeSessionId, 'existing-session');
  assert.match(calls[3].prompt, /不要仅因已有未提交改动再次询问是直接修改还是暂存/);

  const followUp = '在一个会话里追加任务，为什么又会重新核对分支，然后问我是直接修改还是暂存改动';
  const followUpDecision = { project, taskType: 'code', taskDescription: followUp, isWrite: isProjectTurnWrite(followUp) };
  assert.equal(followUpDecision.isWrite, false);
  await dispatch(followUpDecision, {
    engine: 'claude', workdir, permissionMode: PERMISSION_MODE.FULL_ACCESS,
    resumeSessionId: read.sessionId, sessionContext: read.contextState,
  });
  assert.equal(calls[4].resumeSessionId, 'existing-session');
  assert.equal(calls[4].permissionMode, PERMISSION_MODE.FULL_ACCESS);
  assert.doesNotMatch(calls[4].prompt, /【新建分支纪律】|【需求↔分支|【本轮续接】/);
  for (const engine of ['claude', 'codex']) {
    for (const permissionMode of Object.values(PERMISSION_MODE)) {
      for (const isWrite of [false, true]) {
        for (const allowMerge of [false, true]) {
          const stages = [];
          const result = await dispatch({
            project, taskType: isWrite ? 'code' : 'query',
            taskDescription: '核对会话权限', isWrite,
          }, {
            engine, workdir, permissionMode, allowMerge,
            onStage: (stage, payload) => {
              if (stage === 'subagent_start') stages.push(payload);
            },
          });
          const call = calls.at(-1);
          const readonly = permissionMode === PERMISSION_MODE.READ_ONLY;
          assert.equal(call.permissionMode, permissionMode);
          assert.equal(call.threadPermissionMode, permissionMode);
          assert.equal(result.permissionMode, permissionMode);
          assert.equal(stages[0].mode, readonly ? 'readonly' : 'write');
          if (engine === 'claude') {
            assert.equal(call.allowedTools.includes('Read'), readonly);
            if (permissionMode === PERMISSION_MODE.FULL_ACCESS) {
              assert.deepEqual(call.disallowedTools, []);
            }
          }
        }
      }
    }
  }
  assert.equal(git('status', '--porcelain'), originalStatus);
});
