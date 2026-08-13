import React, { useRef, useEffect, useState } from 'react';
import { Tag, Button, Tooltip, Dropdown, App, Input } from 'antd';
import { CloseCircleOutlined } from '@ant-design/icons';
import { mdInline, mdBlock } from '../utils/markdown.js';
import { fmtDuration, fmtTokens } from '../utils/format.js';
import { useStore } from '../store.js';

const STAGE_LABEL = {
  routing: '路由中：判断该交给哪个项目', routed: '已路由', queued: '排队等待工作区',
  preparing: '准备工作区', dispatching: '调度到工作目录', subagent_start: 'subAgent 执行中', reviewing: '轻量 reviewer 验收中', reviewed: '验收完成',
  executed: '完成', needs_input: '需要拍板', aborted: '已打断', error: '出错',
  memory_saved: '已记入记忆', chat: '闲聊回复',
};
const STATUS_LABEL = {
  routed_only: '已路由（未执行）', no_match: '未匹配到项目', low_confidence: '置信度过低，已停止',
  scaffold: '识别为新建应用', skipped_write: '写操作已跳过（交人工确认）', needs_input: '🙋 需要你拍板',
  executed: '已完成', aborted: '⏹ 已打断', route_error: '路由失败', dispatch_error: '执行失败', running: '执行中…',
  memory_saved: '🧠 已记入记忆', chat: '💬 闲聊',
};

const MEM_SCOPE_LABEL = { global: '全局记忆', pref: '用户偏好', project: '项目记忆' };

function stageSub(stage, detail = {}) {
  if (stage === 'routed') return `${detail.projectId || (detail.scaffold ? '新建应用' : '未匹配')} · ${detail.taskType || ''} · 置信度 ${detail.confidence ?? '-'}`;
  if (stage === 'dispatching') return (detail.resumed ? '续接上次会话 · ' : '') + (detail.isBackup ? '使用 backup 副本' : '');
  if (stage === 'subagent_start') return (detail.resumed ? '续接 · ' : '') + (detail.mode === 'readonly' ? '只读模式' : '写模式');
  if (stage === 'memory_saved') return (MEM_SCOPE_LABEL[detail.scope] || detail.scope || '') + (detail.text ? ` · ${detail.text}` : '');
  if (stage === 'chat') return detail.reply || '';
  return '';
}

// 剥掉结果正文里的内部标记([[NEEDS_INPUT:...]] 有专门的选项框、[[MEMORY:...]] 已入库)，避免重复显示
function stripMarkers(text) {
  return String(text || '')
    .replace(/\[\[NEEDS_INPUT:[\s\S]*?\]\]/g, '')
    .replace(/\[\[MEMORY:[\s\S]*?\]\]/g, '')
    .replace(/\[\[SCREENSHOT:[\s\S]*?\]\]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// 把事件流规约成可渲染的视图模型：有序阶段行 + 活动流 + 任务清单 + 超时预警
function reduceEvents(events) {
  const stages = [];   // {key,label,sub,state}
  const stageIndex = {};
  const activity = [];   // {kind,label}
  let todos = null;    // {items,done}
  let warn = null;
  let liveTokens = 0;  // 实时 token(取最新一轮 usage 事件的值)
  let workers = null;  // 编排 worker 快照(最新一次 worker 事件的整表)
  const upsert = (key, label, sub, state) => {
    if (stageIndex[key] == null) { stageIndex[key] = stages.length; stages.push({ key, label, sub, state }); }
    else { const r = stages[stageIndex[key]]; r.label = label; if (sub) r.sub = sub; r.state = state; }
  };
  const markPrevDone = (exceptKey) => stages.forEach((r) => { if (r.key !== exceptKey && r.state !== 'err') r.state = 'done'; });

  for (const { stage, detail = {} } of events) {
    if (stage === 'usage') { if (detail.tokensUsed) liveTokens = detail.tokensUsed; continue; }
    if (stage === 'worker') { if (Array.isArray(detail.workers)) workers = detail.workers; continue; }
    if (stage === 'orchestration') { continue; }
    if (stage === 'activity') {
      markPrevDone('activity');
      const label = detail.label || '';
      if (activity.length && activity[activity.length - 1].label === label) continue;
      activity.push({ kind: detail.kind || 'tool', label });
      continue;
    }
    if (stage === 'warn') { warn = detail.text || '接近超时上限，仍在执行中…'; continue; }
    if (stage === 'todos') {
      const items = detail.items || [];
      if (items.length) todos = { items, done: items.filter((i) => i.status === 'completed').length };
      continue;
    }
    if (stage === 'preparing') { markPrevDone('preparing'); upsert('preparing', STAGE_LABEL.preparing, detail.step || '', 'active'); continue; }
    if (stage === 'error') { upsert('error', '出错', detail.reason || '', 'err'); continue; }
    if (stage === 'aborted') { upsert('aborted', STAGE_LABEL.aborted, '', 'err'); continue; }
    markPrevDone(stage);
    upsert(stage, STAGE_LABEL[stage] || stage, stageSub(stage, detail), 'active');
  }
  return { stages, activity, todos, warn, liveTokens, workers };
}

const WORKER_ICON = { pending: '⬜', running: '🔄', reviewing: '🔍', done: '✅', needs_input: '🙋', error: '⚠️', aborted: '⏹', review_failed: '❌', paused: '⏸' };
const WORKER_LABEL = { pending: '待执行', running: '执行中', reviewing: '验收中', done: '完成', needs_input: '需拍板', error: '出错', aborted: '已中断', review_failed: '验收未过', paused: '已暂停' };

const DOT = { done: '#10B981', active: '#3B82F6', err: '#EF4444' };
const TODO_ICON = { completed: '✅', in_progress: '🔄', pending: '⬜' };

// 实时进度卡片(消费 liveProgress 事件流) + 最终结果卡片(消费持久化 agent 消息)
export default function TaskCard({ live, msg, taskId }) {
  const setInputValue = useStore((s) => s.setInputValue);
  const actRef = useRef(null);
  const [activityExpanded, setActivityExpanded] = useState(true);
  const [nowTick, setNowTick] = useState(0);   // 驱动实时耗时刷新
  // 结果来源：live 结束前无结果；持久化 msg 有 status/result
  const done = msg && msg.status && msg.status !== 'running';

  // live 用实时事件流；历史用持久化的 stages(结构一致，含 activity)。统一走 reduceEvents 还原。
  const source = live ? live.events : (msg && msg.stages) || [];
  const { stages, activity, todos, warn, liveTokens, workers } = reduceEvents(source);
  // 编排视图数据：持久化的 orchestration 为基，live worker 快照覆盖 workers(实时进度)
  const orch = (msg && msg.orchestration) || (live && live.orchestration) || null;
  const liveWorkers = workers;
  // 历史(非 live)任务已结束：把仍是 active 的阶段收尾为 done
  const showStages = live ? stages : stages.map((r) => r.state === 'active' ? { ...r, state: 'done' } : r);

  // 执行中每秒刷新耗时
  useEffect(() => {
    if (!live || !live.startedAt) return;
    const t = setInterval(() => setNowTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [live && live.startedAt]);

  // 新 activity 到达时自动滚到底(实时看最新)
  useEffect(() => {
    if (!activityExpanded) return;
    const el = actRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activity.length, activityExpanded]);

  // 实时统计(执行中显示在标题右侧)
  const liveElapsed = live && live.startedAt ? Date.now() - live.startedAt : 0;

  return (
    <div style={{ background: 'var(--ant-color-bg-container)', border: '1px solid var(--ant-color-border)', borderRadius: 10, padding: '12px 14px', marginBottom: 12, maxWidth: 760 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <span style={{ fontWeight: 600, fontSize: 13 }}>任务处理</span>
        {live && live.source === 'inbox' ? <Tag style={{ margin: 0 }}>📥 inbox</Tag> : null}
        {live ? (
          <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--ant-color-text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
            ⏱ {fmtDuration(liveElapsed)}{liveTokens ? ` · ⚡ ${fmtTokens(liveTokens)}` : ''}
          </span>
        ) : null}
        {live && taskId ? (
          <Button size="small" danger icon={<CloseCircleOutlined />} style={{ marginLeft: live ? 8 : 'auto' }}
            onClick={() => window.agent.abort(taskId)} title="停止此任务(或按 Esc)">停止</Button>
        ) : null}
      </div>
      {showStages.map((r) => (
        <div key={r.key} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '3px 0', opacity: r.state === 'done' ? 0.6 : 1 }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: DOT[r.state] || '#999', marginTop: 5, flex: '0 0 auto' }} />
          <div style={{ fontSize: 13 }}><b>{r.label}</b>{r.sub ? <span style={{ color: 'var(--ant-color-text-tertiary)', marginLeft: 6 }}>{r.sub}</span> : null}</div>
        </div>
      ))}

      {todos ? (
        <div style={{ marginTop: 8, padding: '8px 10px', background: 'var(--ant-color-fill-quaternary)', borderRadius: 8 }}>
          <div style={{ fontSize: 12, marginBottom: 4 }}>📋 任务清单 <b>{todos.done}/{todos.items.length}</b></div>
          {todos.items.map((it, i) => (
            <div key={i} style={{ fontSize: 12, padding: '2px 0', opacity: it.status === 'completed' ? 0.6 : 1 }}>
              <span style={{ marginRight: 6 }}>{TODO_ICON[it.status || 'pending']}</span>{it.subject || ''}
            </div>
          ))}
        </div>
      ) : null}

      {orch ? <OrchestrationPanel msg={msg} orch={orch} liveWorkers={liveWorkers} live={!!live} /> : null}

      {activity.length ? (
        <div style={{ marginTop: 8, borderTop: '1px dashed var(--ant-color-border)', paddingTop: 6 }}>
          <button
            type="button"
            aria-expanded={activityExpanded}
            onClick={() => setActivityExpanded((expanded) => !expanded)}
            style={{
              alignItems: 'center',
              background: 'transparent',
              border: 0,
              color: 'var(--ant-color-text-tertiary)',
              cursor: 'pointer',
              display: 'flex',
              fontSize: 11,
              justifyContent: 'space-between',
              marginBottom: activityExpanded ? 4 : 0,
              padding: 0,
              width: '100%',
            }}
          >
            <span><span aria-hidden="true">{activityExpanded ? '▾' : '▸'}</span> 执行明细 · {activity.length} 步</span>
            <span>{activityExpanded ? '收起' : '展开'}</span>
          </button>
          {activityExpanded ? (
            <div ref={actRef} style={{ maxHeight: 180, overflowY: 'auto', paddingRight: 4 }}>
              {activity.map((a, i) => (
                <div key={i} style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)', padding: '2px 0', display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                  <span style={{ flex: '0 0 auto' }}>{a.kind === 'text' ? '💬' : '🔧'}</span>
                  <span style={{ wordBreak: 'break-word' }}>{a.label}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {live && live.liveText ? (
        <div className="md-body" style={{ marginTop: 10, borderTop: '1px dashed var(--ant-color-border)', paddingTop: 8 }} dangerouslySetInnerHTML={{ __html: mdBlock(live.liveText) }} onClick={onMdClick} />
      ) : null}

      {warn ? <div style={{ marginTop: 8, fontSize: 12, color: 'var(--ant-color-warning)' }}>⚠️ {warn}</div> : null}

      {done ? <ResultBody msg={msg} setInputValue={setInputValue} /> : null}
    </div>
  );
}

// C1 路由改投：路由错了时，用户点这里改投正确项目，采集为路由纠正样例(供 router 回流)
function RerouteButton({ message, current }) {
  const [projects, setProjects] = useState(null);
  const { message: msg } = App.useApp();
  const items = (projects || [])
    .filter((p) => p.id !== current)
    .map((p) => ({ key: p.id, label: `${p.name || p.id}` }));
  return (
    <Dropdown
      trigger={['click']}
      menu={{
        items: items.length ? items : [{ key: '_empty', label: '加载中…', disabled: true }],
        onClick: async ({ key }) => {
          if (key === '_empty') return;
          await window.agent.correctRoute(message, key, current);
          msg.success('已记住：这类消息应路由到 ' + key);
        },
      }}
      onOpenChange={async (open) => {
        if (open && !projects) {
          try { const { projects: list } = await window.agent.listProjects(); setProjects(list || []); }
          catch (e) { setProjects([]); }
        }
      }}
    >
      <Tag style={{ cursor: 'pointer', borderStyle: 'dashed' }} title="路由错了？改投到正确的项目">⇄ 改投</Tag>
    </Dropdown>
  );
}

function RouteConfirmation({ decision }) {
  const currentConvId = useStore((s) => s.currentConvId);
  const [projects, setProjects] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const { message: messageApi } = App.useApp();

  useEffect(() => {
    let active = true;
    window.agent.listProjects()
      .then(({ projects: list }) => { if (active) setProjects(list || []); })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const currentProject = projects.find((project) => project.id === decision.projectId);
  const label = currentProject && currentProject.name
    ? `${currentProject.name}（${decision.projectId}）`
    : decision.projectId;
  const alternatives = projects
    .filter((project) => project.id !== decision.projectId && !project.selfDev)
    .map((project) => ({ key: project.id, label: project.name ? `${project.name}（${project.id}）` : project.id }));

  const confirm = async (toProjectId) => {
    if (!currentConvId || submitting) return;
    setSubmitting(true);
    try {
      await window.agent.confirmRoute({
        message: decision.taskDescription || '',
        convId: currentConvId,
        fromProjectId: decision.projectId,
        toProjectId,
        taskType: decision.taskType,
        isWrite: decision.isWrite,
      });
    } catch (error) {
      messageApi.error(error.message || '路由确认失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ marginTop: 10, padding: '10px 12px', borderRadius: 8, background: 'var(--ant-color-warning-bg)', border: '1px solid var(--ant-color-warning-border)' }}>
      <div style={{ marginBottom: 8 }}>→ {label}，确认后执行？</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button type="primary" size="small" loading={submitting} onClick={() => confirm(decision.projectId)}>确认并执行</Button>
        <Dropdown
          trigger={['click']}
          menu={{ items: alternatives, onClick: ({ key }) => confirm(key) }}
          disabled={!alternatives.length || submitting}
        >
          <Button size="small">改投其他项目</Button>
        </Dropdown>
      </div>
    </div>
  );
}

// 汇总结果 body：badges + 状态 + needs_input 选项 + 结果 markdown
function ResultBody({ msg, setInputValue }) {
  const d = msg.decision || {};
  const status = msg.status;
  const badges = [];
  if (d.projectId) badges.push(<Tag key="p">{d.projectId}</Tag>);
  if (d.projectId && !d.scaffold && status !== 'low_confidence') badges.push(<RerouteButton key="rr" message={d.taskDescription || ''} current={d.projectId} />);
  if (d.scaffold) badges.push(<Tag key="s">{d.scaffold}</Tag>);
  if (d.taskType) badges.push(<Tag key="t" color={d.isWrite ? 'orange' : 'blue'}>{d.isWrite ? '写操作' : '只读'}</Tag>);
  if (msg.isBackup) badges.push(<Tag key="b">backup 副本</Tag>);
  if (msg.file) badges.push(<Tag key="f" color="geekblue" style={{ cursor: 'pointer' }} onClick={() => window.agent.openFile(msg.file)}>📄 打开归档</Tag>);
  if (msg.docLink) badges.push(<Tag key="doc" color="purple" style={{ cursor: 'pointer' }} onClick={() => window.agent.openExternal(msg.docLink)}>🖼 效果文档</Tag>);
  if (msg.review) badges.push(
    <Tooltip key="review" title={msg.review.note || (msg.review.passed ? 'reviewer 验收通过' : 'reviewer 对结果存疑')}>
      <Tag color={msg.review.passed ? 'green' : 'gold'}>{msg.review.passed ? '✓ 验收通过' : '？验收存疑'}</Tag>
    </Tooltip>,
  );
  if (msg.durationMs) badges.push(<Tag key="dur" bordered={false} style={{ background: 'var(--ant-color-fill-tertiary)' }}>⏱ {fmtDuration(msg.durationMs)}</Tag>);
  if (msg.tokensUsed) {
    const bd = msg.tokenBreakdown;
    const tip = bd ? (
      <div style={{ fontSize: 12, lineHeight: 1.7 }}>
        <div>输入 {fmtTokens(bd.input)}</div>
        <div>输出 {fmtTokens(bd.output)}</div>
        <div>新建缓存 {fmtTokens(bd.cacheCreate)}</div>
        <div>读取缓存 {fmtTokens(bd.cacheRead)}</div>
        <div style={{ marginTop: 3, opacity: 0.7 }}>缓存为系统提示+工具定义等框架开销</div>
      </div>
    ) : '本次处理的总 token';
    badges.push(
      <Tooltip key="tok" title={tip}>
        <Tag bordered={false} style={{ background: 'var(--ant-color-fill-tertiary)', cursor: 'help' }}>⚡ {fmtTokens(msg.tokensUsed)} tokens</Tag>
      </Tooltip>
    );
  }

  const questions = status === 'needs_input' && Array.isArray(msg.questions) ? msg.questions : null;

  return (
    <div style={{ marginTop: 10, borderTop: '1px solid var(--ant-color-border)', paddingTop: 10 }}>
      {badges.length ? <div style={{ marginBottom: 6, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>{badges}</div> : null}
      <div style={{ fontSize: 12, color: 'var(--ant-color-text-tertiary)', marginBottom: 4 }}>{STATUS_LABEL[status] || status}</div>
      {d.taskDescription ? <div style={{ fontSize: 13, marginBottom: 4 }} dangerouslySetInnerHTML={{ __html: mdInline(d.taskDescription) }} /> : null}
      {d.relatedNote ? <div style={{ color: 'var(--ant-color-warning)', fontSize: 12 }}>🔗 <span dangerouslySetInnerHTML={{ __html: mdInline(d.relatedNote) }} /></div> : null}
      {d.reason && (status === 'routed_only' || status === 'no_match' || status === 'low_confidence') ? <div style={{ color: 'var(--ant-color-text-tertiary)', fontSize: 12, marginTop: 4 }} dangerouslySetInnerHTML={{ __html: mdInline(d.reason) }} /> : null}
      {status === 'low_confidence' && d.projectId ? <RouteConfirmation decision={d} /> : null}
      {msg.result ? (() => { const body = stripMarkers(msg.result); return body ? <div className="md-body" style={{ marginTop: 6 }} dangerouslySetInnerHTML={{ __html: mdBlock(body) }} onClick={onMdClick} /> : null; })() : null}
      {msg.reason && (status === 'route_error' || status === 'dispatch_error' || status === 'aborted') ? <div style={{ color: 'var(--ant-color-warning)', marginTop: 6 }} dangerouslySetInnerHTML={{ __html: mdInline(msg.reason) }} /> : null}
      {questions ? <NeedsInput questions={questions} setInputValue={setInputValue} /> : null}
    </div>
  );
}

// needs_input 多问题选择：每题选一个，全部选完出现「提交」按钮，点了才一起发送。
function NeedsInput({ questions, setInputValue }) {
  const [picks, setPicks] = useState({});     // 问题idx -> 选中项的 label
  const [customs, setCustoms] = useState({}); // 问题idx -> 自定义输入文本
  const [customOn, setCustomOn] = useState({}); // 问题idx -> 是否展开自定义输入

  // 归一化选项：兼容旧数据(纯字符串)与新结构 {label,desc,recommended}
  const normOptions = (q) => {
    if (typeof q !== 'object' || !Array.isArray(q.options)) return [];
    return q.options.map((o) => (typeof o === 'string' ? { label: o, desc: '', recommended: false } : o));
  };
  const withOptions = questions.filter((q) => normOptions(q).length);
  // 每题的答案:选了选项 → picks[i];开了自定义且填了内容 → customs[i]。两者取其一即"已答"
  const answerOf = (i) => (customOn[i] && customs[i] && customs[i].trim()) ? customs[i].trim() : (picks[i] != null ? picks[i] : null);
  const allPicked = withOptions.length > 0 && questions.every((q, i) => !normOptions(q).length || answerOf(i) != null);

  function submit() {
    const answered = questions.map((q, i) => ({ q, ans: answerOf(i) })).filter((x) => x.ans != null);
    const text = (answered.length === 1 && withOptions.length === 1)
      ? answered[0].ans
      : answered.map(({ q, ans }) => `${(typeof q === 'string' ? q : q.text || '').trim()}：${ans}`).join('\n');
    setInputValue(text, true);
  }

  return (
    <div style={{ background: 'var(--ant-color-warning-bg)', border: '1px solid var(--ant-color-warning-border)', borderRadius: 8, padding: '10px 12px', marginBottom: 8 }}>
      <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>🙋 需要你拍板才能继续</div>
      {questions.map((q, i) => {
        const text = typeof q === 'string' ? q : (q.text || '');
        const options = normOptions(q);
        return (
          <div key={i} style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 6 }}>
              {withOptions.length > 1 ? `${i + 1}. ` : ''}<span dangerouslySetInnerHTML={{ __html: mdInline(text) }} />
            </div>
            {options.length ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {options.map((o, j) => {
                  const active = picks[i] === o.label && !customOn[i];
                  return (
                    <div key={j} onClick={() => { setPicks((p) => ({ ...p, [i]: o.label })); setCustomOn((c) => ({ ...c, [i]: false })); }}
                      style={{
                        cursor: 'pointer',
                        border: `1px solid ${active ? 'var(--ant-color-primary)' : 'var(--ant-color-border)'}`,
                        background: active ? 'var(--ant-color-primary-bg)' : 'var(--ant-color-bg-container)',
                        borderRadius: 8, padding: '8px 10px', transition: 'border-color .15s, background .15s',
                      }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                        <span style={{
                          width: 14, height: 14, borderRadius: '50%', flex: '0 0 auto', boxSizing: 'border-box',
                          border: `2px solid ${active ? 'var(--ant-color-primary)' : 'var(--ant-color-border)'}`,
                          background: active ? 'var(--ant-color-primary)' : 'transparent',
                          boxShadow: active ? 'inset 0 0 0 2px var(--ant-color-bg-container)' : 'none',
                        }} />
                        <div style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: active ? 600 : 500, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          {o.label}
                          {o.recommended ? <Tag color="green" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px', padding: '0 5px' }}>推荐</Tag> : null}
                        </div>
                      </div>
                      {o.desc ? <div style={{ fontSize: 12, color: 'var(--ant-color-text-tertiary)', marginTop: 3, marginLeft: 23, lineHeight: 1.5 }}>{o.desc}</div> : null}
                    </div>
                  );
                })}
                {/* 自定义输入:每题都可以不选预设、自己填 */}
                <div onClick={() => setCustomOn((c) => ({ ...c, [i]: true }))}
                  style={{
                    cursor: 'pointer',
                    border: `1px solid ${customOn[i] ? 'var(--ant-color-primary)' : 'var(--ant-color-border)'}`,
                    background: customOn[i] ? 'var(--ant-color-primary-bg)' : 'var(--ant-color-bg-container)',
                    borderRadius: 8, padding: '8px 10px', transition: 'border-color .15s, background .15s',
                  }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                    <span style={{
                      width: 14, height: 14, borderRadius: '50%', flex: '0 0 auto', boxSizing: 'border-box',
                      border: `2px solid ${customOn[i] ? 'var(--ant-color-primary)' : 'var(--ant-color-border)'}`,
                      background: customOn[i] ? 'var(--ant-color-primary)' : 'transparent',
                      boxShadow: customOn[i] ? 'inset 0 0 0 2px var(--ant-color-bg-container)' : 'none',
                    }} />
                    <div style={{ fontSize: 13, fontWeight: customOn[i] ? 600 : 500 }}>其他(自己填)</div>
                  </div>
                  {customOn[i] ? (
                    <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} size="small" style={{ marginTop: 6 }}
                      placeholder="输入你的答案…" value={customs[i] || ''} autoFocus
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setCustoms((c) => ({ ...c, [i]: e.target.value }))} />
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
      {withOptions.length ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 4 }}>
          <Button type="primary" size="small" disabled={!allPicked} onClick={submit}>提交</Button>
          <span style={{ fontSize: 11, color: 'var(--ant-color-text-tertiary)' }}>
            {allPicked ? '点提交发送所选(可含自定义)' : `请为每个问题选一项或自己填`}
          </span>
        </div>
      ) : (
        <div style={{ fontSize: 11, color: 'var(--ant-color-text-tertiary)' }}>在下方输入框回复后重新发送。</div>
      )}
    </div>
  );
}

// 编排面板：awaiting_confirm 时展示拆分清单+「开始执行」；running/done 时展示各子任务进度。
function OrchestrationPanel({ msg, orch, liveWorkers, live }) {
  const currentConvId = useStore((s) => s.currentConvId);
  const [starting, setStarting] = useState(false);
  const plan = orch.plan || [];
  // worker 实时态优先用 live 快照(执行中)，否则用持久化的 orch.workers
  const workers = (liveWorkers && liveWorkers.length) ? liveWorkers : (orch.workers || []);
  const wOf = (id) => workers.find((w) => String(w.subtaskId) === String(id)) || null;
  const status = orch.status || 'awaiting_confirm';
  const convId = (msg && msg.convId) || currentConvId;

  const start = async (resumeFrom) => {
    if (!convId || !msg) return;
    setStarting(true);
    try { await window.agent.startOrchestration(convId, msg.id, null, resumeFrom); } catch (e) {}
    setStarting(false);
  };

  const doneN = workers.filter((w) => w.status === 'done').length;
  const pausedAt = workers.findIndex((w) => w.status === 'needs_input' || w.status === 'paused' || w.status === 'error');

  return (
    <div style={{ margin: '8px 0', padding: 10, background: 'var(--ant-color-fill-quaternary)', borderRadius: 8, border: '1px solid var(--ant-color-border-secondary)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <span style={{ fontWeight: 600, fontSize: 13 }}>🧩 编排执行</span>
        <Tag color={status === 'done' ? 'success' : status === 'running' ? 'processing' : 'default'} style={{ marginInlineEnd: 0 }}>
          {status === 'awaiting_confirm' ? '待确认' : status === 'running' ? '执行中' : status === 'done' ? '已完成' : status === 'aborted' ? '已中断' : status}
        </Tag>
        {workers.length ? <span style={{ fontSize: 11, color: 'var(--ant-color-text-tertiary)' }}>{doneN}/{plan.length} 完成</span> : null}
      </div>

      {orch.background ? (
        <div style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)', marginBottom: 8, whiteSpace: 'pre-wrap' }}>{orch.background}</div>
      ) : null}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {plan.map((st, i) => {
          const w = wOf(st.id);
          const ws = w ? w.status : 'pending';
          return (
            <div key={st.id} style={{ padding: '6px 8px', background: 'var(--ant-color-bg-container)', borderRadius: 6, border: '1px solid var(--ant-color-border-secondary)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <span>{WORKER_ICON[ws] || '⬜'}</span>
                <span style={{ fontWeight: 500 }}>{i + 1}. {st.title}</span>
                {st.isWrite ? <Tag color="orange" style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px', padding: '0 4px' }}>写</Tag> : <Tag style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px', padding: '0 4px' }}>查</Tag>}
                <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--ant-color-text-tertiary)' }}>{WORKER_LABEL[ws] || ''}{w && w.reviewRounds ? ` · 验收${w.reviewRounds}轮` : ''}</span>
              </div>
              {st.goal ? <div style={{ fontSize: 11, color: 'var(--ant-color-text-tertiary)', marginTop: 2, marginLeft: 20 }}>{st.goal}</div> : null}
              {w && w.status === 'needs_input' && w.questions && w.questions.length ? (
                <div style={{ marginLeft: 20, marginTop: 4 }}>
                  <div style={{ fontSize: 11, color: 'var(--ant-color-warning-text)' }}>🙋 需要你拍板：{w.questions.map((q) => (typeof q === 'string' ? q : q.question)).join('；')}</div>
                </div>
              ) : null}
              {w && w.lastReview && w.status === 'review_failed' ? (
                <div style={{ fontSize: 11, color: 'var(--ant-color-error-text)', marginTop: 2, marginLeft: 20 }}>验收未过：{w.lastReview}</div>
              ) : null}
            </div>
          );
        })}
      </div>

      {status === 'awaiting_confirm' && !live ? (
        <div style={{ marginTop: 10, display: 'flex', gap: 8, alignItems: 'center' }}>
          <Button type="primary" size="small" loading={starting} onClick={() => start(pausedAt >= 0 ? pausedAt : (orch.resumeFrom || 0))}>
            {pausedAt >= 0 ? '处理后继续执行' : (orch.resumeFrom ? '继续执行' : '开始执行')}
          </Button>
          {pausedAt >= 0 ? <span style={{ fontSize: 11, color: 'var(--ant-color-text-tertiary)' }}>在下方回复后再点继续</span> : null}
        </div>
      ) : null}
    </div>
  );
}

// markdown 里的外链点击 → 系统浏览器打开(事件委托)
function onMdClick(e) {
  const a = e.target.closest('a.md-link');
  if (a && a.dataset.href) { e.preventDefault(); window.agent.openExternal(a.dataset.href); }
}
