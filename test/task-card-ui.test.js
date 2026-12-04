'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('node:vm');

function reviewView(events) {
  const source = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const reducerSource = source.slice(source.indexOf('function reduceEvents(events) {'), source.indexOf('const WORKER_LABEL = {'));
  const constants = source.slice(source.indexOf('const STAGE_LABEL = {'), source.indexOf('function getReviewStatus'));
  const reduceEvents = vm.runInNewContext(`${constants}\n${reducerSource}\nreduceEvents`, {
    stageSub: () => '',
    fmtDuration: () => '2分57秒',
  });
  return reduceEvents(events);
}

for (const phase of ['reviewing', 'review_fixing']) {
  test(`${phase} 停止过程复用当前步骤，结束后不追加验收完成或任务完成`, () => {
    const started = [{ stage: 'subagent_start' }, { stage: 'reviewing' }];
    if (phase === 'review_fixing') started.push({ stage: phase });
    const stopping = [...started, { stage: 'stopping' }];
    const pending = reviewView(stopping);
    assert.equal(pending.stages.at(-1).key, phase);
    assert.equal(pending.stages.at(-1).state, 'active');
    assert.match(pending.stages.at(-1).label, /正在停止/);
    const stopped = reviewView([
      ...stopping,
      { stage: 'aborted' },
      { stage: 'reviewed', detail: { status: 'failed', durationMs: 177000 } },
      { stage: 'executed' },
    ]);
    assert.equal(stopped.reviewAborted, true);
    assert.equal(stopped.stages.at(-1).key, phase);
    assert.equal(stopped.stages.at(-1).state, 'err');
    assert.match(stopped.stages.at(-1).label, /已停止/);
    assert.ok(stopped.stages.every(stage => stage.state !== 'active'));
    assert.ok(stopped.stages.every(stage => !['stopping', 'aborted', 'executed'].includes(stage.key)));
    assert.ok(stopped.stages.every(stage => stage.label !== '验收完成'));
  });
}

test('验收直接返回 aborted 标记时展示停止，重新验收后可正常完成', () => {
  const interrupted = [
    { stage: 'executed' },
    { stage: 'reviewing' },
    { stage: 'stopping' },
    { stage: 'reviewed', detail: { status: 'error', aborted: true } },
  ];
  assert.equal(reviewView(interrupted).stages.at(-1).label, '验收已停止');
  const resumed = reviewView([
    ...interrupted,
    { stage: 'reviewing' },
    { stage: 'reviewed', detail: { status: 'passed', durationMs: 177000 } },
    { stage: 'executed' },
  ]);
  assert.equal(resumed.reviewAborted, false);
  assert.equal(resumed.stages.at(-1).key, 'executed');
  assert.equal(resumed.stages.find(stage => stage.key === 'reviewing').state, 'done');
});

test('正常验收修复的内部完成事件不提前显示任务完成', () => {
  const stages = reviewView([
    { stage: 'subagent_start' },
    { stage: 'reviewing' },
    { stage: 'review_fixing' },
    { stage: 'executed' },
  ]).stages;
  assert.equal(stages.at(-1).key, 'review_fixing');
  assert.equal(stages.at(-1).state, 'active');
  assert.ok(stages.every(stage => stage.key !== 'executed'));
});

test('停止按钮只读取本轮运行事件，验收停止后卡片不显示成功状态', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  assert.match(source, /live\?\.events \|\| \[\]/);
  assert.doesNotMatch(source, /const stopping =[^;]*source\.some/);
  assert.match(source, /setStopRequested\(false\);\s*\}, \[taskId, live\?\.startedAt\]\)/);
  assert.match(source, /reviewAborted \|\| msg\?\.review\?\.aborted/);
  assert.match(source, /label: '验收已停止'/);
});

test('续接会话时复用的阶段移到步骤条末尾，只有最新阶段进行中', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const reducerSource = source.slice(source.indexOf('function reduceEvents(events) {'), source.indexOf('const WORKER_LABEL = {'));
  const reduceEvents = vm.runInNewContext(`${reducerSource}\nreduceEvents`, {
    STAGE_LABEL: { routed: '已路由', queued: '排队等待工作区', preparing: '准备工作区', dispatching: '调度到工作目录' },
    stageSub: () => '',
  });
  const previousRun = [
    { stage: 'routed' },
    { stage: 'queued' },
    { stage: 'preparing', detail: { step: '首次准备' } },
    { stage: 'dispatching' },
  ];
  const resumed = [...previousRun, { stage: 'preparing', detail: { step: '重新同步索引' } }];
  const stages = reduceEvents(resumed).stages;

  assert.deepEqual(Array.from(stages, ({ key }) => key), ['routed', 'queued', 'dispatching', 'preparing']);
  assert.deepEqual(Array.from(stages, ({ state }) => state), ['done', 'done', 'done', 'active']);
  assert.equal(stages.at(-1).sub, '重新同步索引');

  const dispatched = reduceEvents([...resumed, { stage: 'dispatching' }]).stages;
  assert.equal(dispatched.at(-1).key, 'dispatching');
  assert.equal(dispatched.at(-1).state, 'active');
  assert.equal(dispatched.length, 4);
});

test('验收得出结果后清除重试提示且提示占满内容区', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(source, /stage === 'review_fixing'[\s\S]*?warn = null/);
  assert.match(source, /stage === 'reviewed'[\s\S]*?warn = null/);
  assert.match(styles, /\.task-cockpit__warning \{[\s\S]*?margin: 0 0 14px/);
});

test('拆分规划使用独立阶段，避免步骤条提前出现 subAgent 执行中', () => {
  const taskCard = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');

  assert.match(taskCard, /planning: '正在拆分子任务'/);
  assert.match(main, /stage: 'planning'/);
  assert.doesNotMatch(main, /stage: 'activity'.*正在拆分子任务/);
});

test('首个进度事件到达前不把等待态误显示成唯一执行步骤', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');

  assert.match(source, /key: 'live_running', label: '正在获取任务进度'/);
  assert.match(source, /live && runningStages\.length === 1[\s\S]*?key: 'task_received', label: '任务已接收'[\s\S]*?\.\.\.runningStages/);
});

test('编排 worker 的内嵌事件参与步骤条与执行明细', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');

  assert.match(source, /const innerEvents = events\.flatMap\(\(\{ stage, detail = \{\} \}\) => \(/);
  assert.match(source, /stage === 'worker' && detail\.inner \? \[detail\.inner\] : \[\]/);
  assert.match(source, /for \(const \{ stage, detail = \{\} \} of \[\.\.\.events, \.\.\.innerEvents\]\)/);
});

test('等待心跳不计入执行明细，会话过程不再重复操作记录', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const view = reviewView([
    { stage: 'subagent_start' },
    { stage: 'activity', detail: { label: 'Codex 正在处理…', transient: true } },
    { stage: 'activity', detail: { label: '执行 npm test', kind: 'command' } },
    { stage: 'activity', detail: { label: '执行 npm test', kind: 'command' } },
    { stage: 'activity', detail: { label: 'Codex 正在处理…', transient: true } },
  ]);

  assert.deepEqual(Array.from(view.activity, (item) => item.label), ['执行 npm test']);
  assert.doesNotMatch(source, /task-cockpit__activity--conversation/);
  assert.doesNotMatch(source, /conversationActivityCount/);
  assert.match(source, /count=\{`\$\{conversationParagraphCount\} 段`\}/);
});

test('多次重试在执行明细只保留一条并更新尝试次数', () => {
  const view = reviewView([
    { stage: 'subagent_start' },
    { stage: 'activity', detail: { label: 'Codex 正在分析任务' } },
    { stage: 'activity', detail: { label: 'Codex 遇到临时请求错误（HTTP 500），5 秒后自动继续（第 1/5 次重试）', retry: true } },
    { stage: 'activity', detail: { label: 'Codex 正在分析任务' } },
    { stage: 'activity', detail: { label: 'Codex 遇到临时请求错误（HTTP 500），5 秒后自动继续（第 2/5 次重试）', retry: true } },
  ]);

  const retries = view.activity.filter((item) => item.retry);
  assert.equal(retries.length, 1);
  assert.match(retries[0].label, /第 2\/5 次重试/);
});

test('待办清单在浅色模式使用可读的正文颜色', () => {
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(styles, /\.task-todo \{[\s\S]*?color: var\(--ant-color-text\)/);
  assert.match(styles, /\.task-todo--completed \{ color: var\(--ant-color-text-secondary\); \}/);
});

test('待办清单状态框和文字垂直居中对齐', () => {
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(styles, /\.task-todo \{[\s\S]*?align-items: center/);
});

test('待办清单和执行明细宽屏左右布局且窄屏回退单列', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(source, /hasExecutionPanel && activity\.length/);
  assert.match(source, /task-cockpit__workspace--split/);
  assert.match(styles, /\.task-cockpit__workspace--split \{[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(styles, /\.task-cockpit__workspace--split \{[\s\S]*?align-items: start/);
  assert.match(styles, /@media \(max-width: 760px\) \{[\s\S]*?\.task-cockpit__workspace--split \{ grid-template-columns: 1fr; \}/);
});

test('待办清单和执行明细仅在双方展开时保持等高', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(source, /planExpanded && activityExpanded \? ' task-cockpit__workspace--equal' : ''/);
  assert.match(styles, /\.task-cockpit__workspace--split \{[\s\S]*?align-items: start/);
  assert.match(styles, /\.task-cockpit__workspace--equal \{[\s\S]*?align-items: stretch/);
});

test('等高双栏中的执行明细填满剩余空间并保持内部滚动', () => {
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(styles, /@media \(min-width: 761px\) \{[\s\S]*?\.task-cockpit__workspace--split\.task-cockpit__workspace--equal \.task-cockpit__activity-panel \{[\s\S]*?display: flex;[\s\S]*?flex-direction: column;[\s\S]*?min-height: 0;/);
  assert.match(styles, /@media \(min-width: 761px\) \{[\s\S]*?\.task-cockpit__workspace--split\.task-cockpit__workspace--equal \.task-cockpit__activity \{[\s\S]*?flex: 1 1 0;[\s\S]*?min-height: 0;[\s\S]*?max-height: none;/);
});

test('执行明细保留完整工具内容，由 CSS 按可用宽度省略', () => {
  const dispatcher = fs.readFileSync('lib/dispatcher.js', 'utf8');
  const taskCard = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');
  const toolLabels = dispatcher.match(/function toolLabel\(name, input\) \{[\s\S]*?\n\}/)?.[0];
  const activityLabel = styles.match(/\.task-activity__label \{[^}]*\}/)?.[0];

  assert.ok(toolLabels);
  assert.doesNotMatch(toolLabels, /\.slice\(0,\s*\d+\)/);
  assert.match(taskCard, /task-activity__label[^>]*title=\{item\.memoryItems\?\.[^}]*\|\| item\.label\}/);
  assert.match(activityLabel, /min-width:\s*0;/);
  assert.match(activityLabel, /overflow:\s*hidden;/);
  assert.match(activityLabel, /text-overflow:\s*ellipsis;/);
  assert.match(activityLabel, /white-space:\s*nowrap;/);
});

test('任务结束后待办清单和执行明细一起收起', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');

  assert.match(source, /const \[planExpanded, setPlanExpanded\] = useState\(Boolean\(live\)\)/);
  assert.match(source, /if \(live\) return;[\s\S]*?setPlanExpanded\(false\);[\s\S]*?setActivityExpanded\(false\);/);
});

test('待办清单和会话过程共用内容区左右间距', () => {
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(styles, /\.task-cockpit__content \{[\s\S]*?padding: 0 20px 18px/);
  assert.match(styles, /\.task-cockpit__workspace > \.task-cockpit__section \{[\s\S]*?margin: 0/);
});

test('待办清单事件会持久化供任务完成后展示', () => {
  const taskCard = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  assert.match(taskCard, /title=\{orch \? '任务编排' : '待办清单'\}/);
  assert.doesNotMatch(main, /stage !== 'todos'/);
  assert.match(main, /todos 需要落库供任务完成后继续展示/);
});

test('验收停止后保留执行结果并恢复轻量验收入口', () => {
  const taskCard = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');

  assert.match(taskCard, /msg\?\.status === 'executed'[\s\S]*?reviewStatus === REVIEW_STATUS\.ERROR/);
  assert.match(taskCard, /const result = msg\.result \|\| msg\.liveText \|\| ''/);
  assert.match(main, /note: aborted \? '验收已由用户停止，可重新执行轻量验收'/);
  assert.match(main, /send\('task:done',[\s\S]*?result: target\.result,[\s\S]*?originalResult: target\.originalResult/);
});

test('自动修复已产生结果后不再展示一键修复按钮', () => {
  const source = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  assert.match(source, /reviewStatus === REVIEW_STATUS\.FAILED && !repairResult/);
});
