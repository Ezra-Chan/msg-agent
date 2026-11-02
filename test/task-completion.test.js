'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { looksLikeActionPreamble } = require('../lib/task-completion');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function runJoycodeReply(t, replies) {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-completion-'));
  const prompts = [];
  const stages = [];
  t.mock.method(require('../app/config'), 'loadConfig', () => ({ headroom: { enabled: false } }));
  t.mock.method(require('../lib/memory'), 'readMemoryContextHybrid', async () => ({ global: '', project: '', hits: [] }));
  const reply = async (prompt) => {
    prompts.push(prompt);
    assert.ok(prompts.length <= replies.length, '不能在回答完成后继续调用引擎');
    const entry = replies[prompts.length - 1];
    const text = typeof entry === 'string' ? entry : entry.text;
    const hadToolActivity = typeof entry === 'string' ? false : entry.hadToolActivity === true;
    return { result: text, sessionId: 'test-session', hadToolActivity, isError: false };
  };
  t.mock.method(require('../lib/joycode'), 'callJoycode', reply);
  t.mock.method(require('../lib/joycode'), 'callJoycodeSteerable', reply);
  delete require.cache[require.resolve('../lib/dispatcher')];
  t.after(() => {
    delete require.cache[require.resolve('../lib/dispatcher')];
    fs.rmSync(workdir, { recursive: true, force: true });
  });
  const { dispatch } = require('../lib/dispatcher');
  const result = await dispatch({
    project: { id: 'test-completion', path: workdir },
    taskType: 'chat', taskDescription: '这是什么版本的react', isWrite: false,
  }, { engine: 'joycode', onStage: (stage, data) => stages.push({ stage, data }) });
  return { result, prompts, stages };
}

test('JoyCode 问答已有版本结论时只执行一轮，不发送自动续跑事件', async (t) => {
  const answer = '我会检查项目依赖清单和锁文件，确认实际使用的 React 版本。\n\n项目使用的是 React 17.0.2，react-dom 也是 17.0.2。版本已在 package.json:48–49 和锁文件中确认。';
  const { result, prompts, stages } = await runJoycodeReply(t, [answer]);
  assert.equal(prompts.length, 1);
  assert.equal(result.output, answer);
  assert.equal(stages.some(({ data }) => /自动继续执行/.test(data.label || data.text || '')), false);
});

test('只有准备说明时可以续跑，但不强制问答任务使用工具', async (t) => {
  const { prompts, result } = await runJoycodeReply(t, ['我先查看依赖。', 'React 版本为 17.0.2。']);
  assert.equal(prompts.length, 2);
  assert.doesNotMatch(prompts[1], /立即使用工具|必须使用工具/);
  assert.match(prompts[1], /仅需回答/);
  assert.match(result.output, /React 版本为 17.0.2/);
});

test('中间跑过只读命令、但仍只输出准备说明时同样续跑', async (t) => {
  const { prompts, result } = await runJoycodeReply(t, [
    { text: '我先看一下工作区状态和未提交的改动。', hadToolActivity: true },
    '已将改动提交并推送到 origin/main。',
  ]);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /仅需回答/);
  assert.match(result.output, /已将改动提交并推送/);
});

test('中途进度播报（"继续追踪…"）会触发续跑，而不是当成完成', async (t) => {
  const { prompts, result, stages } = await runJoycodeReply(t, [
    '我先读取项目规则，再检索三个接口的定义与调用位置。\n\n目前只命中一个接口常量，继续追踪 service 引用和页面调用链，并检查接口名是否通过配置拼接。',
    '三个接口里只有 gxt_qlf_cps_analyse 在用，其余两个无定义也无引用。',
  ]);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /继续完成原任务/);
  assert.match(result.output, /只有 gxt_qlf_cps_analyse 在用/);
  assert.equal(stages.some(({ data }) => /自动继续执行/.test(data.label || data.text || '')), true);
});

test('识别只描述下一步、尚未开始执行的回复', () => {
  assert.equal(looksLikeActionPreamble('我先核对分支与工作区，并结合截图定位“自动停掉”的触发链路。'), true);
  assert.equal(looksLikeActionPreamble('我会先检查相关代码，再定位异常结束的原因。'), true);
  assert.equal(looksLikeActionPreamble('我会按功能链路审查现有实现，对照阶段、版本与安全边界逐项给出满足度和证据。'), true);
  assert.equal(looksLikeActionPreamble('我将结合现有测试逐项核对实现情况。'), true);
  assert.equal(looksLikeActionPreamble("I'll first inspect the execution path and trace the completion handling."), true);
  assert.equal(looksLikeActionPreamble('Let me inspect the repository and trace the completion flow.'), true);
});

test('准备说明后已有问答结论时不自动续跑', () => {
  const answers = [
    '我会检查项目依赖清单和锁文件，确认实际使用的 React 版本。项目使用的是 React 17.0.2，react-dom 也是 17.0.2。版本已在 package.json:48–49 和锁文件中确认。',
    '我会检查项目依赖清单和锁文件，确认实际使用的 React 版本。\n\n项目使用的是 **React 17.0.2**。',
    '我先查看配置。端口是 3000。',
    "I'll inspect the dependencies. The project uses React 17.0.2.",
    'Let me check the config.\nThe port is 3000.',
  ];
  for (const answer of answers) assert.equal(looksLikeActionPreamble(answer), false, answer);
});

test('多句纯准备说明仍可识别，但不能忽略后续回答', () => {
  assert.equal(looksLikeActionPreamble('我先查看依赖。接下来我会检查锁文件。'), true);
  assert.equal(looksLikeActionPreamble('我先查看依赖。接下来我会检查锁文件。React 是 17.0.2。'), false);
});

test('中途进度播报也识别为未完成', () => {
  assert.equal(looksLikeActionPreamble('目前只命中一个接口常量，继续追踪 service 引用和页面调用链，并检查接口名是否通过配置拼接。'), true);
  assert.equal(looksLikeActionPreamble('我先读取项目规则，再检索三个接口的定义与调用位置。\n\n目前只命中一个接口常量，继续追踪 service 引用和页面调用链。'), true);
  assert.equal(looksLikeActionPreamble('已确认三个接口都在用，接下来我会核对调用页面。'), true);
  assert.equal(looksLikeActionPreamble('Only one constant matched; continuing to trace the service references and page calls.'), true);
});

test('明确的完成信号、收尾建议不会被中途播报规则误伤', () => {
  assert.equal(looksLikeActionPreamble('已完成修复，接下来我会继续追踪调用链。'), false);
  assert.equal(looksLikeActionPreamble('如需继续排查，请提供日志。'), false);
  assert.equal(looksLikeActionPreamble('问题已解决，无需再检查。'), false);
  assert.equal(looksLikeActionPreamble('目前项目使用 React 17.0.2。'), false);
});

test('完成结果和待确认回复不会被误判为准备说明', () => {
  assert.equal(looksLikeActionPreamble('已定位问题并完成修复，所有测试通过。'), false);
  assert.equal(looksLikeActionPreamble('我先检查了配置，确认当前设置正确，不需要修改。'), false);
  assert.equal(looksLikeActionPreamble('我已审查现有实现，结论是当前方案满足要求。'), false);
  assert.equal(looksLikeActionPreamble('[[NEEDS_INPUT: 是否继续修改？ | 选项: 继续 | 停止]]'), false);
  assert.equal(looksLikeActionPreamble('- 检查完成\n- 测试通过'), false);
});
