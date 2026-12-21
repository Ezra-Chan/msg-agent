'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('node:vm');
const { mock } = require('node:test');
const { ENGINE, ENGINE_LABELS } = require('../lib/engines');

// 每个引擎 → [被 mock 的模块, 导出名]。覆盖全部引擎，确保没有引擎漏掉重试与重试提示。
const ENGINE_ENTRY = {
  [ENGINE.CLAUDE]: ['../lib/claude', 'callClaude'],
  [ENGINE.CODEX]: ['../lib/codex', 'callCodex'],
  [ENGINE.JOYCODE]: ['../lib/joycode', 'callJoycode'],
  [ENGINE.DEEPSEEK]: ['../lib/deepseek', 'callDeepSeek'],
  [ENGINE.CODEBUDDY]: ['../lib/codebuddy', 'callCodebuddy'],
};

function loadDispatcher(engine, impl) {
  const [modulePath, exportName] = ENGINE_ENTRY[engine];
  mock.method(require('../app/config'), 'loadConfig', () => ({ headroom: { enabled: false } }));
  mock.method(require(modulePath), exportName, impl);
  delete require.cache[require.resolve('../lib/dispatcher')];
  return require('../lib/dispatcher');
}

test.afterEach(() => {
  mock.restoreAll();
  delete require.cache[require.resolve('../lib/dispatcher')];
});

for (const engine of Object.values(ENGINE)) {
  for (const [kindLabel, failure] of [
    ['429 限流', () => Object.assign(new Error('API Error: 429 too many requests'), { retryAfterMs: 1 })],
    ['请求超时', () => Object.assign(new Error('request failed: ETIMEDOUT'), { retryAfterMs: 1 })],
    ['SDK TIMEOUT', () => Object.assign(new Error('DeepSeek Harness 执行失败：{"message":"Request timed out.","code":"TIMEOUT"}'), { retryAfterMs: 1 })],
    ['流式连接提前关闭', () => Object.assign(new Error('stream closed before response.completed'), { retryAfterMs: 1 })],
  ]) {
    test(`${ENGINE_LABELS[engine]} 遇到${kindLabel}会自动重试，并在会话界面给出重试提示`, async () => {
      let calls = 0;
      const { callEngine } = loadDispatcher(engine, async () => {
        calls += 1;
        if (calls === 1) throw failure();
        return { result: '完成', isError: false };
      });
      const events = [];
      const result = await callEngine(engine, '查一下版本', { onEvent: (event) => events.push(event) });

      assert.equal(result.result, '完成');
      assert.equal(calls, 2, '应当重试一次');
      const notice = events.find((event) => event.retry);
      assert.ok(notice, '必须发出带 retry 标记的重试提示事件');
      assert.equal(notice.subtype, 'status');
      assert.match(notice.label, new RegExp(`^${ENGINE_LABELS[engine]} 遇到`));
      assert.match(notice.label, /秒后自动继续（第 1\/5 次重试）/);
    });
  }

  test(`${ENGINE_LABELS[engine]} 非临时错误不重试也不发重试提示`, async () => {
    let calls = 0;
    const { callEngine } = loadDispatcher(engine, async () => {
      calls += 1;
      throw new Error('模型参数非法');
    });
    const events = [];
    await assert.rejects(
      callEngine(engine, '查一下版本', { onEvent: (event) => events.push(event) }),
      /模型参数非法/,
    );
    assert.equal(calls, 1);
    assert.equal(events.some((event) => event.retry), false);
  });
}

for (const engine of [ENGINE.CODEX, ENGINE.JOYCODE, ENGINE.DEEPSEEK]) {
  for (const steerable of engine === ENGINE.DEEPSEEK ? [false] : [false, true]) {
    test(`${ENGINE_LABELS[engine]} ${steerable ? 'App Server' : 'exec'} 断流后续接原会话`, async () => {
      const calls = [];
      const events = [];
      const implementation = async (prompt, options) => {
        calls.push({ prompt, ...options });
        if (calls.length === 1) {
          throw Object.assign(new Error('stream disconnected before completion: stream closed before response.completed'), {
            sessionId: 'thread-stream', partialResult: '已检查配置', hadToolActivity: true, retryAfterMs: 1,
          });
        }
        return { result: '完成', isError: false, sessionId: 'thread-stream' };
      };
      if (steerable) {
        const [modulePath, exportName] = ENGINE_ENTRY[engine];
        mock.method(require(modulePath), `${exportName}Steerable`, implementation);
      }
      const { callEngine } = loadDispatcher(engine, implementation);
      const result = await callEngine(engine, '检查项目', {
        jsonOutput: steerable, onEvent: (event) => events.push(event),
      });
      assert.equal(result.result, '完成');
      assert.equal(calls.length, 2);
      assert.equal(calls[1].resumeSessionId, 'thread-stream');
      assert.match(calls[1].prompt, /不要重复已经完成的操作/);
      assert.equal(events.find((event) => event.retry)?.session_id, 'thread-stream');
    });
  }

  test(`${ENGINE_LABELS[engine]} 已执行工具却没有会话 ID 时不盲目重发`, async () => {
    let calls = 0;
    const { callEngine } = loadDispatcher(engine, async () => {
      calls += 1;
      throw Object.assign(new Error('stream closed before response.completed'), { hadToolActivity: true, retryAfterMs: 1 });
    });
    await assert.rejects(callEngine(engine, '检查项目'), /stream closed/);
    assert.equal(calls, 1);
  });
}

test('Codex 持续断流最多重试五次，保留最后一次错误', async () => {
  let calls = 0;
  const events = [];
  const error = Object.assign(new Error('stream closed before response.completed'), { retryAfterMs: 1 });
  const { callEngine } = loadDispatcher(ENGINE.CODEX, async () => { calls += 1; throw error; });
  await assert.rejects(callEngine(ENGINE.CODEX, '检查项目', { onEvent: (event) => events.push(event) }), error);
  assert.equal(calls, 6);
  assert.equal(events.filter((event) => event.retry).length, 5);
});

test('429 恢复后下一次执行重新计算重试次数', async () => {
  let calls = 0;
  const error = Object.assign(new Error('API Error: 429 too many requests'), { retryAfterMs: 1 });
  const { callEngine } = loadDispatcher(ENGINE.CODEX, async () => {
    calls += 1;
    if (calls % 2) throw error;
    return { result: '完成', isError: false };
  });
  const events = [];

  await callEngine(ENGINE.CODEX, '第一次执行', { onEvent: (event) => events.push(event) });
  assert.match(
    (events.findLast((event) => event.retry)?.label || ''),
    /第 1\/5 次重试/,
    '第一次执行结束时仍在重试',
  );

  await callEngine(ENGINE.CODEX, '正常完成后的下一次执行', { onEvent: (event) => events.push(event) });
  assert.match(
    (events.findLast((event) => event.retry)?.label || ''),
    /第 1\/5 次重试/,
    '正常完成后的下一次执行应重新计数',
  );
});

test('429 重试恢复干活后，后续限流重新从 1 计数', async () => {
  let calls = 0;
  const throttleError = (sessionId) => Object.assign(
    new Error('API Error: 429 too many requests'),
    { retryAfterMs: 1, sessionId },
  );
  const { callEngine } = loadDispatcher(ENGINE.CODEX, async (prompt, options) => {
    calls += 1;
    if (calls === 2) {
      options.onEvent({ type: 'assistant', message: { content: [{ type: 'text', text: '继续执行' }] } });
      throw throttleError('thread-activity');
    }
    throw throttleError(calls === 1 ? null : 'thread-activity');
  });
  const events = [];
  await assert.rejects(
    callEngine(ENGINE.CODEX, '检查项目', { onEvent: (event) => events.push(event) }),
    /429/,
  );

  const labels = events.filter((event) => event.retry).map((event) => event.label);
  assert.equal(labels.length, 6, '恢复干活后的限流应重新计数，再连续耗尽 5 次');
  assert.deepEqual(labels.map((label) => label.match(/第 (\d)\/5 次重试/)?.[1]), [
    '1', '1', '2', '3', '4', '5',
  ]);
});

test('Codex 重试等待期间用户停止，不再执行下一次请求', async () => {
  let calls = 0;
  const controller = new AbortController();
  const { callEngine } = loadDispatcher(ENGINE.CODEX, async () => {
    calls += 1;
    throw new Error('stream closed before response.completed');
  });
  await assert.rejects(callEngine(ENGINE.CODEX, '检查项目', {
    signal: controller.signal,
    onEvent: (event) => { if (event.retry) setImmediate(() => controller.abort()); },
  }), { message: 'aborted' });
  assert.equal(calls, 1);
});

test('DSH 已产出部分结果时不重发，避免同一批改动做第二遍', async () => {
  let calls = 0;
  const { callEngine } = loadDispatcher(ENGINE.DEEPSEEK, async () => {
    calls += 1;
    throw Object.assign(new Error('API Error: 429 too many requests'), {
      retryAfterMs: 1,
      partialResult: '已经改完了第一个文件',
    });
  });
  await assert.rejects(callEngine(ENGINE.DEEPSEEK, '改代码', {}), /429/);
  assert.equal(calls, 1);
});

test('重试提示进会话顶部提醒条，引擎恢复干活后自动撤掉', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const reducerSource = source.slice(
    source.indexOf('function reduceEvents(events) {'),
    source.indexOf('const WORKER_LABEL = {'),
  );
  const reduceEvents = vm.runInNewContext(`${reducerSource}\nreduceEvents`, {
    STAGE_LABEL: { dispatching: '调度到工作目录', subagent_start: '执行中' },
    stageSub: () => '',
  });

  const retryLabel = 'DSH 遇到限流或并发限制，5 秒后自动继续（第 1/5 次重试）';
  const retrying = reduceEvents([
    { stage: 'dispatching' },
    { stage: 'activity', detail: { kind: 'think', label: retryLabel } },
    { stage: 'warn', detail: { text: retryLabel } },
  ]);
  assert.equal(retrying.warn, retryLabel, '重试期间顶部应常驻提醒条');
  assert.ok(retrying.activity.some((item) => item.label === retryLabel), '执行明细也要留痕');

  const resumed = reduceEvents([
    { stage: 'dispatching' },
    { stage: 'activity', detail: { kind: 'think', label: retryLabel } },
    { stage: 'warn', detail: { text: retryLabel } },
    { stage: 'warn', detail: { clear: true } },
  ]);
  assert.equal(resumed.warn, null, '引擎恢复后提醒条应撤掉');
  assert.ok(resumed.activity.some((item) => item.label === retryLabel), '撤掉提醒条不影响执行明细留痕');

  // clear 之外的 warn 仍保持原有兜底文案
  assert.equal(reduceEvents([{ stage: 'warn', detail: {} }]).warn, '接近超时上限，仍在执行中…');
});

test('引擎的重试事件同时写入执行明细和顶部提醒条，恢复干活后撤掉提醒条', () => {
  delete require.cache[require.resolve('../lib/dispatcher')];
  const { makeStreamHandler } = require('../lib/dispatcher');
  const stages = [];
  const todos = { items: [], apply: () => false };
  const handle = makeStreamHandler(todos, [], (stage, detail) => stages.push({ stage, detail }));

  const retryLabel = 'DSH 遇到限流或并发限制，5 秒后自动继续（第 1/5 次重试）';
  handle({ type: 'system', subtype: 'status', engine: ENGINE.DEEPSEEK, kind: 'think', retry: true, label: retryLabel });
  assert.deepEqual(stages.map(({ stage }) => stage), ['activity', 'warn']);
  assert.equal(stages[0].detail.label, retryLabel);
  assert.equal(stages[1].detail.text, retryLabel);

  // 引擎重新产出内容 → 撤掉提醒条，且只撤一次
  handle({ type: 'assistant', message: { content: [{ type: 'text', text: '继续执行' }] } });
  handle({ type: 'assistant', message: { content: [{ type: 'text', text: '还在执行' }] } });
  const clears = stages.filter(({ stage, detail }) => stage === 'warn' && detail.clear);
  assert.equal(clears.length, 1);

  // 普通状态事件不挂提醒条
  stages.length = 0;
  handle({ type: 'system', subtype: 'status', kind: 'think', label: '正在读取文件' });
  assert.deepEqual(stages.map(({ stage }) => stage), ['activity']);
});

// 网关模型的 429 不是裸 429 文本，而是 JoyCode 网关包装过的报错；这里用真实形状兜一次底，
// 确保走网关的模型也能命中重试判定、而不是直接把任务判失败。
test('JoyCode 网关包装后的 429 仍被判定为可重试并给出重试提示', async () => {
  const { createGatewayError } = require('../lib/joycode-gateway-proxy');
  const gatewayError = createGatewayError(
    { error: { code: 'rate_limit_exceeded', message: '请求过多，请稍后重试' }, requestId: 'req-1' },
    429,
    'JoyCode 网关 HTTP 429',
  );
  assert.ok(gatewayError, '应当能构造出网关错误');

  let calls = 0;
  const { callEngine } = loadDispatcher(ENGINE.CLAUDE, async () => {
    calls += 1;
    if (calls === 1) throw Object.assign(gatewayError, { retryAfterMs: 1 });
    return { result: '完成', isError: false };
  });
  const events = [];
  const result = await callEngine(ENGINE.CLAUDE, '查一下版本', { onEvent: (event) => events.push(event) });

  assert.equal(result.result, '完成');
  assert.equal(calls, 2);
  assert.match(events.find((event) => event.retry)?.label || '', /限流或并发限制/);
});

test('重试提示带上具体错误原因，不再只报临时请求错误', async () => {
  let calls = 0;
  const { callEngine } = loadDispatcher(ENGINE.CODEX, async () => {
    calls += 1;
    if (calls === 1) {
      throw Object.assign(new Error('unexpected status 500 Internal Server Error: upstream overloaded'), {
        statusCode: 500, retryAfterMs: 1,
      });
    }
    return { result: '完成', isError: false };
  });
  const events = [];
  await callEngine(ENGINE.CODEX, '查一下版本', { onEvent: (event) => events.push(event) });

  const label = events.find((event) => event.retry)?.label || '';
  assert.match(label, /unexpected status 500/);
});

test('网关 5xx 时显示网关状态，本地网络错误保留原始报错', () => {
  delete require.cache[require.resolve('../lib/dispatcher')];
  const { retryErrorReason } = require('../lib/dispatcher');
  const gatewayError = { statusCode: 500, message: 'JoyCode 网关 HTTP 500' };

  assert.equal(
    retryErrorReason(new Error("stream disconnected before completion: We're currently experiencing high demand"), gatewayError),
    'JoyCode 网关 HTTP 500',
  );
  assert.match(retryErrorReason(new Error('request failed: ETIMEDOUT'), null), /ETIMEDOUT/);
  assert.match(
    retryErrorReason(new Error('request failed: ETIMEDOUT'), gatewayError),
    /ETIMEDOUT/,
    '上一次网关 500 不能把后续本地网络错误误标成网关错误',
  );
  assert.match(retryErrorReason(new Error('API Error: 429 too many requests'), gatewayError), /429/);
});

test('重试耗尽后的最终报错保留具体原因', async () => {
  let calls = 0;
  const { callEngine } = loadDispatcher(ENGINE.CODEX, async () => {
    calls += 1;
    throw Object.assign(new Error('unexpected status 503 Service Unavailable'), { statusCode: 503, retryAfterMs: 1 });
  });

  await assert.rejects(
    callEngine(ENGINE.CODEX, '查一下版本', {}),
    (error) => {
      assert.equal(calls, 6);
      assert.match(error.message, /unexpected status 503/);
      return true;
    },
  );
});

test('临时请求错误的默认重试间隔固定为 5 秒，不随次数递增', () => {
  delete require.cache[require.resolve('../lib/dispatcher')];
  const { codexRetryDelay } = require('../lib/dispatcher');

  for (const attempt of [1, 2, 3, 4, 5]) {
    assert.equal(codexRetryDelay(new Error('request failed: ETIMEDOUT'), attempt), 5000);
  }
});
