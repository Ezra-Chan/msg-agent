import React, { useRef, useEffect, useState } from 'react';
import { Tag, Button, Tooltip, Dropdown, App, Input } from 'antd';
import {
  CheckOutlined,
  CloseCircleOutlined,
  ClockCircleOutlined,
  CodeOutlined,
  DownOutlined,
  ExclamationCircleOutlined,
  LoadingOutlined,
  RightOutlined,
} from '@ant-design/icons';
import { enhanceMarkdownLocalPaths, mdInline, mdBlock, isLocalPath } from '../utils/markdown.js';
import { fmtDuration, fmtTokens } from '../utils/format.js';
import { openLink } from '../utils/openLink.js';
import { normalizeTodoItems } from '../utils/taskTodos.mjs';
import { useStore } from '../store.js';

const STAGE_LABEL = {
  planning: '正在拆分子任务', routing: '路由中：判断该交给哪个项目', routed: '已路由', queued: '排队等待工作区',
  preparing: '准备工作区', dispatching: '调度到工作目录', context: '上下文准备', subagent_start: 'subAgent 执行中', reviewing: '轻量 reviewer 验收中', review_fixing: '验收未通过，自动修复中', reviewed: '验收完成',
  executed: '完成', needs_input: '需要拍板', aborted: '已打断', error: '出错',
  memory_saved: '已记入记忆', chat: '闲聊回复', stopping: '正在停止任务…',
};
const STOPPING_STAGE = 'stopping';
const REVIEW_STATUS = Object.freeze({ PASSED: 'passed', FAILED: 'failed', ERROR: 'error' });
const REVIEW_CHILD_STAGES = new Set([
  'routing',
  'routed',
  'queued',
  'preparing',
  'dispatching',
  'context',
  'subagent_start',
  'executed',
]);

function getReviewStatus(review) {
  if (!review) return '';
  if (Object.values(REVIEW_STATUS).includes(review.status)) return review.status;
  return review.passed ? REVIEW_STATUS.PASSED : REVIEW_STATUS.FAILED;
}
const STATUS_LABEL = {
  routed_only: '已路由（未执行）', no_match: '未匹配到项目', low_confidence: '置信度过低，已停止',
  scaffold: '识别为新建应用', skipped_write: '写操作已跳过（交人工确认）', needs_input: '🙋 需要你拍板',
  executed: '已完成', aborted: '⏹ 已打断', route_error: '路由失败', dispatch_error: '执行失败', running: '执行中…',
  memory_saved: '🧠 已记入记忆', chat: '💬 闲聊',
};

const MEM_SCOPE_LABEL = { global: '全局记忆', pref: '用户偏好', project: '项目记忆' };

function stageSub(stage, detail = {}) {
  if (stage === 'context') {
    const modeLabel = { bootstrap: '新会话初始化', resume: '续接原会话', rehydrate: '新会话恢复' }[detail.mode] || detail.mode || '';
    const layers = Array.isArray(detail.layers) && detail.layers.length ? ` · ${detail.layers.join(' / ')}` : '';
    return `${modeLabel}${layers}`;
  }
  if (stage === 'routed') return `${detail.projectId || (detail.scaffold ? '新建应用' : '未匹配')} · ${detail.taskType || ''} · 置信度 ${detail.confidence ?? '-'}`;
  if (stage === 'dispatching') return (detail.resumed ? '续接上次会话 · ' : '') + (detail.isBackup ? '使用 backup 副本' : '');
  if (stage === 'subagent_start') return (detail.resumed ? '续接 · ' : '') + (detail.mode === 'readonly' ? '只读模式' : '写模式');
  if (stage === 'memory_saved') return (MEM_SCOPE_LABEL[detail.scope] || detail.scope || '') + (detail.text ? ` · ${detail.text}` : '');
  if (stage === 'chat') return detail.reply || '';
  return '';
}

function errorStageSub(reason) {
  const text = String(reason || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const summary = text.replace(/\s*(?:最后进行的操作|最后活动)[:：][\s\S]*$/i, '').trim();
  if (/^aborted$/i.test(summary)) return '执行已中止';
  if (!summary) return '执行失败';
  return summary.length > 48 ? `${summary.slice(0, 48)}…` : summary;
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

function formatTokenSummary(breakdown) {
  if (!breakdown) return '包含未缓存输入、缓存读写和输出';
  return [
    `未缓存输入 ${fmtTokens(breakdown.input)}`,
    `输出 ${fmtTokens(breakdown.output)}`,
    `缓存读取 ${fmtTokens(breakdown.cacheRead)}`,
    `缓存写入 ${fmtTokens(breakdown.cacheCreate)}`,
  ].join(' · ');
}

// 把事件流规约成可渲染的视图模型：有序阶段行 + 活动流 + 任务清单 + 超时预警
function reduceEvents(events) {
  const stages = [];   // {key,label,sub,state}
  const stageIndex = {};
  const activity = [];   // {kind,label}
  let todos = null;    // {items,done}
  let warn = null;
  let liveTokenBreakdown = null;
  let liveTokens = 0;  // 实时累计 token
  let workers = null;  // 编排 worker 快照(最新一次 worker 事件的整表)
  let activeReviewStage = null;
  let reviewAborted = false;
  const innerEvents = events.flatMap(({ stage, detail = {} }) => (
    stage === 'worker' && detail.inner ? [detail.inner] : []
  ));
  const upsert = (key, label, sub, state) => {
    if (stageIndex[key] == null) { stageIndex[key] = stages.length; stages.push({ key, label, sub, state }); }
    else {
      const currentIndex = stageIndex[key];
      const currentStage = stages[currentIndex];
      currentStage.label = label;
      if (sub) currentStage.sub = sub;
      currentStage.state = state;
      if (currentIndex !== stages.length - 1) {
        stages.splice(currentIndex, 1);
        stages.push(currentStage);
        stages.forEach((item, index) => { stageIndex[item.key] = index; });
      }
    }
  };
  const markPrevDone = (exceptKey) => stages.forEach((r) => { if (r.key !== exceptKey && r.state !== 'err') r.state = 'done'; });

  for (const { stage, detail = {} } of [...events, ...innerEvents]) {
    if (stage === 'usage') {
      if (detail.tokensUsed != null) liveTokens = detail.tokensUsed;
      if (detail.tokenBreakdown) liveTokenBreakdown = detail.tokenBreakdown;
      continue;
    }
    if (stage === 'session') { continue; }
    if (stage === 'worker') { if (Array.isArray(detail.workers)) workers = detail.workers; continue; }
    if (stage === 'orchestration') { continue; }
    if (stage === 'memory_hit') {
      const items = Array.isArray(detail.items) ? detail.items : [];
      activity.push({ kind: 'memory', label: `命中 ${detail.count || items.length} 条记忆`, memoryItems: items });
      continue;
    }
    if (stage === 'activity') {
      if (stageIndex.subagent_start == null && stageIndex.reviewing == null) {
        markPrevDone('subagent_start');
        upsert('subagent_start', STAGE_LABEL.subagent_start, '', 'active');
      }
      const label = detail.label || '';
      if (detail.kind !== 'file_change' && activity.length && activity[activity.length - 1].label === label) continue;
      activity.push({
        kind: detail.kind || 'tool',
        label,
        files: Array.isArray(detail.files) ? detail.files : [],
        changeId: detail.changeId || null,
      });
      continue;
    }
    if (stage === 'warn') { warn = detail.clear ? null : (detail.text || '接近超时上限，仍在执行中…'); continue; }
    if (stage === 'todos') {
      const items = normalizeTodoItems(detail.items);
      if (items.length) todos = { items, done: items.filter((i) => i.status === 'completed').length };
      continue;
    }
    if (stage === 'review_fixing') {
      reviewAborted = false;
      warn = null;
      markPrevDone('review_fixing');
      upsert('review_fixing', STAGE_LABEL.review_fixing, detail.text || '', 'active');
      activeReviewStage = 'review_fixing';
      continue;
    }
    if (stage === 'reviewing') {
      reviewAborted = false;
      markPrevDone('reviewing');
      upsert('reviewing', '验收中', '', 'active');
      activeReviewStage = 'reviewing';
      continue;
    }
    if (stage === 'reviewed') {
      warn = null;
      const duration = detail.durationMs ? fmtDuration(detail.durationMs) : '';
      if (detail.aborted || reviewAborted) {
        reviewAborted = true;
        const reviewStage = activeReviewStage || 'reviewing';
        markPrevDone(reviewStage);
        upsert(reviewStage, reviewStage === 'review_fixing' ? '自动修复已停止' : '验收已停止',
          duration ? `轻量验收 ${duration} · 已停止` : '原执行结果已保留，可重新验收', 'err');
        activeReviewStage = null;
        continue;
      }
      markPrevDone('reviewing');
      upsert('reviewing', '验收完成', duration ? `轻量验收 ${duration}` : '', 'done');
      activeReviewStage = null;
      continue;
    }
    if (activeReviewStage && stage === STOPPING_STAGE) {
      warn = null;
      upsert(activeReviewStage, activeReviewStage === 'review_fixing' ? '正在停止自动修复…' : '正在停止验收…', '正在等待当前操作退出', 'active');
      continue;
    }
    if (activeReviewStage && stage === 'aborted') {
      reviewAborted = true;
      warn = null;
      upsert(activeReviewStage, activeReviewStage === 'review_fixing' ? '自动修复已停止' : '验收已停止', '原执行结果已保留，可重新验收', 'err');
      continue;
    }
    if (reviewAborted && stage === 'executed') continue;
    if (activeReviewStage && REVIEW_CHILD_STAGES.has(stage)) continue;
    if (stage === 'preparing') { markPrevDone('preparing'); upsert('preparing', STAGE_LABEL.preparing, detail.step || '', 'active'); continue; }
    if (stage === 'error') {
      const reason = String(detail.reason || '').trim();
      upsert('error', '出错', errorStageSub(reason), 'err');
      stages[stageIndex.error].title = reason;
      continue;
    }
    if (stage === 'aborted') { upsert('aborted', STAGE_LABEL.aborted, '', 'err'); continue; }
    markPrevDone(stage);
    upsert(stage, STAGE_LABEL[stage] || stage, stageSub(stage, detail), 'active');
  }
  return { stages, activity, todos, warn, liveTokens, liveTokenBreakdown, workers, reviewAborted };
}

const WORKER_LABEL = {
  pending: '待执行',
  running: '执行中',
  reviewing: '验收中',
  done: '已完成',
  needs_input: '需拍板',
  error: '出错',
  dispatch_error: '启动失败',
  aborted: '已中断',
  review_failed: '验收未过',
  review_error: '验收操作失败',
  paused: '已暂停',
};

// C1 路由改投：路由错了时，用户点这里改投正确项目，采集为路由纠正样例(供 router 回流)
function RerouteButton({ message, current }) {
  const [projects, setProjects] = useState(null);
  const { message: msg } = App.useApp();
  const items = (projects || [])
    .filter((p) => p.id !== current && !p.selfDev)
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

function RouteConfirmation({ decision, messageId }) {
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
        convId: currentConvId,
        replyToMessageId: messageId,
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
function ResultBody({ msg, convId, onFixReview }) {
  const d = msg.decision || {};
  const status = msg.status;
  const result = msg.result || msg.liveText || '';
  const originalResult = msg.originalResult || '';
  const repairResult = msg.repairResult || '';
  const initialReview = msg.review?.initialReview || null;
  const hasRepairSummary = Boolean(originalResult && repairResult);
  const renderResult = (value) => {
    const body = enhanceMarkdownLocalPaths(stripMarkers(value));
    const screenshots = [...new Set([...String(value || '').matchAll(/\[\[SCREENSHOT:\s*([^\]]+)\]\]/g)].map((match) => match[1].trim()))];
    return <>
      {body ? <div className="md-body" style={{ marginTop: 6 }} dangerouslySetInnerHTML={{ __html: mdBlock(body) }} /> : null}
      {screenshots.length > 0 ? <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
        {screenshots.map((file, index) => <Button key={file} size="small" onClick={() => window.agent.openFile(file)}>查看本地截图 {index + 1}</Button>)}
      </div> : null}
    </>;
  };
  const badges = [];
  if (d.projectId) badges.push(<Tag key="p">{d.projectId}</Tag>);
  if (d.projectId && !d.scaffold && status !== 'low_confidence') badges.push(<RerouteButton key="rr" message={d.taskDescription || ''} current={d.projectId} />);
  if (d.scaffold) badges.push(<Tag key="s">{d.scaffold}</Tag>);
  if (d.taskType) badges.push(<Tag key="t" color={d.isWrite ? 'orange' : 'blue'}>{d.isWrite ? '写操作' : '只读'}</Tag>);
  if (msg.isBackup) badges.push(<Tag key="b">backup 副本</Tag>);
  const reviewStatus = getReviewStatus(msg.review);
  if (msg.review && status !== 'needs_input') {
    const reviewMeta = reviewStatus === REVIEW_STATUS.PASSED
      ? { color: 'green', label: '✓ 验收通过', fallback: 'reviewer 验收通过' }
      : reviewStatus === REVIEW_STATUS.ERROR
        ? { color: 'red', label: '验收操作失败', fallback: '验收服务未返回有效结果' }
        : { color: 'gold', label: '验收未通过', fallback: 'reviewer 验收未通过' };
    badges.push(
      <Tooltip key="review" title={msg.review.note || reviewMeta.fallback}>
        <Tag color={reviewMeta.color}>{reviewMeta.label}</Tag>
      </Tooltip>,
    );
  }
  if (reviewStatus === REVIEW_STATUS.FAILED && !repairResult) badges.push(
    <Button key="fix-review" type="primary" size="small" onClick={onFixReview}>一键修复</Button>,
  );
  if (msg.durationMs) badges.push(<Tag key="dur" variant="filled" style={{ background: 'var(--ant-color-fill-tertiary)' }}>⏱ {fmtDuration(msg.durationMs)}</Tag>);
  if (msg.tokensUsed) {
    const bd = msg.tokenBreakdown;
    const tip = bd ? (
      <div style={{ fontSize: 12, lineHeight: 1.7 }}>
        <div>未缓存输入 {fmtTokens(bd.input)}</div>
        <div>输出 {fmtTokens(bd.output)}</div>
        <div>缓存写入 {fmtTokens(bd.cacheCreate)}</div>
        <div>缓存读取 {fmtTokens(bd.cacheRead)}</div>
        <div style={{ marginTop: 3, opacity: 0.7 }}>总数包含输入、输出和缓存读写</div>
      </div>
    ) : '本次处理的总 token';
    badges.push(
      <Tooltip key="tok" title={tip}>
        <Tag variant="filled" style={{ background: 'var(--ant-color-fill-tertiary)', cursor: 'help' }}>⚡ {fmtTokens(msg.tokensUsed)} tokens</Tag>
      </Tooltip>
    );
  }

  const resolvedQuestionIds = new Set(Array.isArray(msg.resolvedQuestionIds) ? msg.resolvedQuestionIds : []);
  const questions = status === 'needs_input' && !msg.questionResolvedAt && Array.isArray(msg.questions)
    ? msg.questions.filter((question) => typeof question === 'string' || !resolvedQuestionIds.has(question.id))
    : null;

  return (
    <div style={{ marginTop: 10 }}>
      {badges.length ? <div style={{ marginBottom: 6, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>{badges}</div> : null}
      {!SUCCESS_STATUSES.has(status) ? <div style={{ fontSize: 12, color: 'var(--ant-color-text-tertiary)', marginBottom: 4 }}>{STATUS_LABEL[status] || status}</div> : null}
      {d.relatedNote ? <div style={{ color: 'var(--ant-color-warning)', fontSize: 12 }}>🔗 <span dangerouslySetInnerHTML={{ __html: mdInline(d.relatedNote) }} /></div> : null}
      {d.reason && (status === 'routed_only' || status === 'no_match' || status === 'low_confidence') ? <div style={{ color: 'var(--ant-color-text-tertiary)', fontSize: 12, marginTop: 4 }} dangerouslySetInnerHTML={{ __html: mdInline(d.reason) }} /> : null}
      {status === 'low_confidence' && d.projectId ? <RouteConfirmation decision={d} messageId={msg.id} /> : null}
      {hasRepairSummary ? (
        <>
          <strong style={{ display: 'block', marginTop: 10 }}>原任务执行结果</strong>
          {renderResult(originalResult)}
          {initialReview ? (
            <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 8, color: 'var(--ant-color-warning-text)', background: 'var(--ant-color-warning-bg)', border: '1px solid var(--ant-color-warning-border)' }}>
              <strong style={{ display: 'block', marginBottom: 4 }}>首次验收未通过</strong>
              <div dangerouslySetInnerHTML={{ __html: mdInline(initialReview.note || 'reviewer 验收未通过') }} />
            </div>
          ) : null}
          <strong style={{ display: 'block', marginTop: 14 }}>自动修复结果</strong>
          {renderResult(repairResult)}
        </>
      ) : (result ? renderResult(result) : null)}
      {msg.reason && (status === 'route_error' || status === 'dispatch_error' || status === 'aborted') ? <div style={{ color: 'var(--ant-color-warning)', marginTop: 6 }} dangerouslySetInnerHTML={{ __html: mdInline(msg.reason) }} /> : null}
      {questions ? <NeedsInput questions={questions} convId={convId} messageId={msg.id} /> : null}
    </div>
  );
}

// needs_input 多问题选择：每题选一个，全部选完出现「提交」按钮，点了才一起发送。
function NeedsInput({ questions, convId, messageId, onSubmit }) {
  const [picks, setPicks] = useState({});     // 问题idx -> 选中项的 label
  const [customs, setCustoms] = useState({}); // 问题idx -> 自定义输入文本
  const [customOn, setCustomOn] = useState({}); // 问题idx -> 是否展开自定义输入
  const [submitting, setSubmitting] = useState(false);
  const { message: messageApi } = App.useApp();

  // 归一化选项：兼容旧数据(纯字符串)与新结构 {label,desc,recommended}
  const normOptions = (q) => {
    if (typeof q !== 'object' || !Array.isArray(q.options)) return [];
    return q.options.map((o) => (typeof o === 'string' ? { label: o, desc: '', recommended: false } : o));
  };
  const withOptions = questions.filter((q) => normOptions(q).length);
  // 每题的答案:选了选项 → picks[i];开了自定义且填了内容 → customs[i]。两者取其一即"已答"
  const answerOf = (i) => {
    if (!normOptions(questions[i]).length) return customs[i] && customs[i].trim() ? customs[i].trim() : null;
    return (customOn[i] && customs[i] && customs[i].trim()) ? customs[i].trim() : (picks[i] != null ? picks[i] : null);
  };
  const allPicked = questions.length > 0 && questions.every((q, i) => answerOf(i) != null);

  async function submit() {
    const answered = questions.map((q, i) => ({ q, ans: answerOf(i) })).filter((x) => x.ans != null);
    const text = (answered.length === 1 && withOptions.length === 1)
      ? answered[0].ans
      : answered.map(({ q, ans }) => `${(typeof q === 'string' ? q : q.text || '').trim()}：${ans}`).join('\n');
    const answers = answered.map(({ q, ans }) => ({
      questionId: typeof q === 'object' ? q.id || null : null,
      question: typeof q === 'string' ? q : q.text || '',
      answer: ans,
    }));
    setSubmitting(true);
    try {
      if (onSubmit) await onSubmit({ text, answers });
      else await useStore.getState().submitMessage(convId, text, [], false, {
        replyToMessageId: messageId,
        questionId: answers.length === 1 ? answers[0].questionId : null,
        answers,
      });
    } catch (error) {
      messageApi.error(error.message || '答案提交失败');
    } finally {
      setSubmitting(false);
    }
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
            ) : (
              <Input.TextArea
                autoSize={{ minRows: 1, maxRows: 4 }}
                size="small"
                placeholder="输入你的答案…"
                value={customs[i] || ''}
                onChange={(e) => setCustoms((current) => ({ ...current, [i]: e.target.value }))}
              />
            )}
          </div>
        );
      })}
      {questions.length ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 4 }}>
          <Button type="primary" size="small" loading={submitting} disabled={!allPicked} onClick={submit}>提交</Button>
          <span style={{ fontSize: 11, color: 'var(--ant-color-text-tertiary)' }}>
          {allPicked ? '点提交发送答案' : '请回答每个问题'}
          </span>
        </div>
      ) : null}
    </div>
  );
}

// 编排面板：awaiting_confirm 时展示拆分清单+「开始执行」；running/done 时展示各子任务进度。
function OrchestrationPanel({ msg, orch, liveWorkers, live }) {
  const currentConvId = useStore((s) => s.currentConvId);
  const [starting, setStarting] = useState(false);
  const { message: messageApi } = App.useApp();
  const plan = orch.plan || [];
  const workers = (liveWorkers && liveWorkers.length) ? liveWorkers : (orch.workers || []);
  const workerOf = (id) => workers.find((worker) => String(worker.subtaskId) === String(id)) || null;
  const status = orch.status || 'awaiting_confirm';
  const convId = (msg && msg.convId) || currentConvId;

  const start = async (resumeFrom, replyContext = null) => {
    if (!convId || !msg) return;
    setStarting(true);
    try {
      const result = await window.agent.startOrchestration(convId, msg.id, null, resumeFrom, replyContext);
      if (result && result.ok === false) messageApi.error(result.error || '编排启动失败');
    } catch (error) {
      messageApi.error(error.message || '编排启动失败');
    } finally {
      setStarting(false);
    }
  };

  const completedCount = workers.filter((worker) => worker.status === 'done').length;
  const pausedAt = workers.findIndex((worker) => ['needs_input', 'paused', 'error', 'review_failed', 'review_error', 'dispatch_error'].includes(worker.status));
  const pendingWorker = pausedAt >= 0 && workers[pausedAt] && workers[pausedAt].status === 'needs_input'
    ? workers[pausedAt]
    : null;
  const progress = plan.length ? Math.round((completedCount / plan.length) * 100) : 0;
  const orchestrationLabel = status === 'awaiting_confirm'
    ? '待确认'
    : status === 'running'
      ? '协作中'
      : status === 'done'
        ? '已完成'
        : status === 'aborted'
          ? '已中断'
          : status;

  return (
    <section className={`orchestration-panel orchestration-panel--${status}`}>
      <div className="orchestration-panel__header">
        <div className="orchestration-panel__identity">
          <span className="orchestration-panel__mark" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <div>
            <div className="orchestration-panel__eyebrow">SUB-AGENT TEAM</div>
            <div className="orchestration-panel__title">子 Agent 协作</div>
          </div>
        </div>
        <div className={`orchestration-panel__state orchestration-panel__state--${status}`}>
          <span className="orchestration-panel__state-dot" />
          {orchestrationLabel}
        </div>
      </div>

      <div className="orchestration-panel__summary">
        <div className="orchestration-panel__summary-copy">
          <strong>{completedCount}/{plan.length}</strong>
          <span>个子任务已完成</span>
        </div>
        <span className="orchestration-panel__percent">{progress}%</span>
        <div className="orchestration-panel__progress" aria-label={`子任务完成进度 ${progress}%`}>
          <span style={{ width: `${progress}%` }} />
        </div>
      </div>

      <div className="orchestration-panel__workers">
        {plan.map((subtask, index) => {
          const worker = workerOf(subtask.id);
          const workerStatus = worker ? worker.status : 'pending';
          const statusLabel = WORKER_LABEL[workerStatus] || workerStatus;
          const isActive = ['running', 'reviewing'].includes(workerStatus);
          const isAttention = ['needs_input', 'paused', 'error', 'review_failed', 'review_error', 'dispatch_error'].includes(workerStatus);
          const metadata = [
            worker && worker.durationMs ? fmtDuration(worker.durationMs) : '',
            worker && worker.tokensUsed ? `${fmtTokens(worker.tokensUsed)} Token` : '',
            worker && worker.reviewRounds ? `验收 ${worker.reviewRounds} 轮` : '',
          ].filter(Boolean);
          const questions = worker && Array.isArray(worker.questions)
            ? worker.questions.map((question) => question.question).filter(Boolean).join('；')
            : '';
          const alertText = workerStatus === 'needs_input'
            ? (questions || '需要你补充信息后才能继续')
            : workerStatus === 'review_failed'
              ? (worker && worker.lastReview) || '验收未通过，等待处理'
              : workerStatus === 'review_error'
                ? (worker && (worker.error || worker.lastReview)) || '验收操作失败，请重新执行'
              : isAttention
                ? (worker && worker.error) || '执行暂停，等待处理'
                : '';

          return (
            <div
              key={subtask.id}
              className={`orchestration-worker orchestration-worker--${workerStatus}${isActive ? ' orchestration-worker--active' : ''}`}
            >
              <div className="orchestration-worker__rail" aria-hidden="true">
                <span className="orchestration-worker__index">{workerStatus === 'done' ? '✓' : index + 1}</span>
                {index < plan.length - 1 ? <span className="orchestration-worker__line" /> : null}
              </div>
              <div className="orchestration-worker__content">
                <div className="orchestration-worker__topline">
                  <div className="orchestration-worker__heading">
                    <strong>{subtask.title}</strong>
                    <span className={`orchestration-worker__mode orchestration-worker__mode--${subtask.isWrite ? 'write' : 'read'}`}>
                      {subtask.isWrite ? '写入' : '只读'}
                    </span>
                  </div>
                  <span className={`orchestration-worker__status orchestration-worker__status--${workerStatus}`}>
                    <span />
                    {statusLabel}
                  </span>
                </div>
                {subtask.goal ? <div className="orchestration-worker__goal">{subtask.goal}</div> : null}
                {metadata.length ? (
                  <div className="orchestration-worker__metadata">
                    {metadata.map((item) => <span key={item}>{item}</span>)}
                  </div>
                ) : null}
                {worker && worker.resultSummary && workerStatus === 'done' ? (
                  <div className="orchestration-worker__result" title={worker.resultSummary}>{worker.resultSummary}</div>
                ) : null}
                {alertText ? (
                  <div className={`orchestration-worker__alert orchestration-worker__alert--${workerStatus}`}>
                  <strong>{workerStatus === 'needs_input' ? '需要你拍板' : workerStatus === 'review_failed' ? '验收未过' : workerStatus === 'review_error' ? '验收操作失败' : '执行受阻'}</strong>
                    <span>{alertText}</span>
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

    {status === 'awaiting_confirm' && !live ? (
      <>
      {pendingWorker && Array.isArray(pendingWorker.questions) && pendingWorker.questions.length ? (
        <NeedsInput
          questions={pendingWorker.questions}
          convId={convId}
          messageId={msg.id}
          onSubmit={({ text, answers }) => start(pausedAt, {
            text,
            answers,
            replyToMessageId: msg.id,
            subtaskId: pendingWorker.subtaskId,
          })}
        />
      ) : null}
      {!pendingWorker ? <div className="orchestration-panel__actions">
          <div>
            <strong>{pausedAt >= 0 ? '处理完问题后可继续' : '准备好后启动协作'}</strong>
            <span>{pausedAt >= 0 ? '请先在下方回复所需信息' : `将按顺序执行 ${plan.length} 个子任务`}</span>
          </div>
          <Button
            type="primary"
            size="small"
            loading={starting}
            onClick={() => start(pausedAt >= 0 ? pausedAt : (orch.resumeFrom || 0))}
          >
            {pausedAt >= 0 ? '继续执行' : (orch.resumeFrom ? '继续执行' : '开始执行')}
          </Button>
      </div> : null}
      </>
    ) : null}
    </section>
  );
}

function splitPathLocation(value) {
  const text = String(value || '').trim();
  const match = text.match(/^(.*?)(?::(\d+)(?::(\d+))?)?$/);
  return {
    path: match?.[1] || text,
    location: match?.[2] ? { line: Number(match[2]), column: Number(match[3] || 1) } : null,
  };
}

function toWorkspaceFilePath(value, workdir) {
  const normalizedPath = String(value || '').replace(/\\/g, '/');
  const normalizedWorkdir = String(workdir || '').replace(/\\/g, '/').replace(/\/$/, '');
  if (/^(?:\/|[A-Za-z]:\/)/.test(normalizedPath)) {
    return normalizedWorkdir && normalizedPath.startsWith(`${normalizedWorkdir}/`)
      ? normalizedPath.slice(normalizedWorkdir.length + 1)
      : '';
  }
  return normalizedPath.replace(/^\.\//, '');
}

const PLAIN_LOCAL_PATH_PATTERN = /(^|[\s("'“‘（【])((?:(?:~|[A-Za-z]:|\.{1,2})?[\\/])?(?:[^\s"'“”‘’()（）【】<>]+[\\/])+[^\s"'“”‘’()（）【】<>]+(?::\d+(?::\d+)?)?)(?=$|[\s)"'”’）】,，。；;!?！？])/g;

function markPlainLocalPathCandidates(containers) {
  for (const container of containers) {
    if (!container) continue;
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        return node.parentElement?.closest('a, code, pre, .inline-code, .plain-local-path')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT;
      },
    });
    const textNodes = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode);
    for (const node of textNodes) {
      const text = node.nodeValue || '';
      PLAIN_LOCAL_PATH_PATTERN.lastIndex = 0;
      let match = PLAIN_LOCAL_PATH_PATTERN.exec(text);
      if (!match) continue;
      const fragment = document.createDocumentFragment();
      let cursor = 0;
      do {
        const prefixEnd = match.index + match[1].length;
        if (prefixEnd > cursor) fragment.append(text.slice(cursor, prefixEnd));
        const candidate = document.createElement('span');
        candidate.className = 'plain-local-path local-path-candidate';
        candidate.textContent = match[2];
        fragment.append(candidate);
        cursor = prefixEnd + match[2].length;
        match = PLAIN_LOCAL_PATH_PATTERN.exec(text);
      } while (match);
      if (cursor < text.length) fragment.append(text.slice(cursor));
      node.replaceWith(fragment);
    }
  }
}

async function onMdClick(e, workdir, convId) {
  const a = e.target.closest('a.md-link');
  if (a && a.dataset.href) {
    e.preventDefault();
    openLink(a.dataset.href);
    return;
  }
  const code = e.target.closest('code.inline-code.local-path, span.inline-code.local-path, span.plain-local-path.local-path');
  const filePath = code?.textContent?.trim();
  if (!filePath || !isLocalPath(filePath) || !window.agent?.revealPath) return;
  e.preventDefault();
  if ((e.metaKey || e.ctrlKey) && convId) {
    const target = splitPathLocation(filePath);
    const editorPath = code.dataset.editorPath || toWorkspaceFilePath(target.path, workdir);
    if (editorPath && code.dataset.editorOpenable === 'true') {
      window.dispatchEvent(new CustomEvent('code-workspace:reveal-file', {
        detail: { convId, filePath: editorPath, location: target.location },
      }));
      return;
    }
  }
  await window.agent.revealPath(filePath, workdir || '');
}

async function verifyLocalPaths(containers, workdir, cancelled) {
  if (!window.agent?.pathExists) return;
  const nodes = [...new Set(containers.flatMap((container) => (
    container ? [...container.querySelectorAll('.local-path-candidate')] : []
  )))];
  await Promise.all(nodes.map(async (node) => {
    try {
      const result = await window.agent.pathExists(node.textContent?.trim() || '', workdir || '');
      if (!cancelled()) {
        node.classList.toggle('local-path', result?.exists === true);
        node.dataset.editorOpenable = result?.editorOpenable === true ? 'true' : 'false';
        node.dataset.editorPath = result?.workspacePath || '';
      }
    } catch (_) {
      if (!cancelled()) {
        node.classList.remove('local-path');
        node.dataset.editorOpenable = 'false';
        node.dataset.editorPath = '';
      }
    }
  }));
}

const SUCCESS_STATUSES = new Set(['executed', 'routed', 'routed_only', 'memory_saved']);
const ERROR_STATUSES = new Set(['error', 'route_error', 'aborted', 'review_failed']);
const WAITING_STATUSES = new Set(['needs_input', 'low_confidence', 'no_match']);

function taskStatusMeta(live, status, reviewAborted) {
  if (live) return { tone: 'running', label: '执行中', icon: <LoadingOutlined spin /> };
  if (reviewAborted) return { tone: 'waiting', label: '验收已停止', icon: <ExclamationCircleOutlined /> };
  if (SUCCESS_STATUSES.has(status)) return { tone: 'success', label: '已完成', icon: <CheckOutlined /> };
  if (ERROR_STATUSES.has(status)) return { tone: 'error', label: status === 'aborted' ? '已停止' : '执行异常', icon: <ExclamationCircleOutlined /> };
  if (WAITING_STATUSES.has(status)) return { tone: 'waiting', label: '等待处理', icon: <ExclamationCircleOutlined /> };
  return { tone: 'neutral', label: STATUS_LABEL[status] || '已结束', icon: <CheckOutlined /> };
}

function stageIcon(state) {
  if (state === 'done') return <CheckOutlined />;
  if (state === 'err') return <ExclamationCircleOutlined />;
  return <LoadingOutlined spin />;
}

function TaskCollapsibleSection({ className = '', title, count, expanded, onToggle, children }) {
  return (
    <div className={`task-cockpit__section ${className}`.trim()}>
      <button
        type="button"
        className="task-cockpit__section-title"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className="task-cockpit__section-heading">
          <strong>{title}</strong>
          {count ? <small className="task-cockpit__section-count">{count}</small> : null}
        </span>
        {expanded
          ? <DownOutlined className="task-cockpit__collapse-icon" />
          : <RightOutlined className="task-cockpit__collapse-icon" />}
      </button>
      {expanded ? children : null}
    </div>
  );
}

function TaskCard({ live, msg, taskId }) {
  const currentConvId = useStore((s) => s.currentConvId);
  const reloadCurrent = useStore((s) => s.reloadCurrent);
  const setLiveAutoReview = useStore((s) => s.setLiveAutoReview);
  const { message: messageApi } = App.useApp();
  const activityRef = useRef(null);
  const conversationRef = useRef(null);
  const resultRef = useRef(null);
  const [planExpanded, setPlanExpanded] = useState(Boolean(live));
  const [activityExpanded, setActivityExpanded] = useState(Boolean(live));
  const [conversationExpanded, setConversationExpanded] = useState(Boolean(live || msg?.status === 'aborted'));
  const [resultExpanded, setResultExpanded] = useState(true);
  const [autoReview, setAutoReview] = useState(Boolean(msg?.autoReview ?? live?.autoReview ?? false));
  const [reviewRunning, setReviewRunning] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const [resolvedWorkdir, setResolvedWorkdir] = useState('');
  useEffect(() => {
    setStopRequested(false);
  }, [taskId, live?.startedAt]);
  useEffect(() => {
    setAutoReview(Boolean(msg?.autoReview ?? live?.autoReview ?? false));
  }, [live?.autoReview, msg?.autoReview, msg?.id]);

  useEffect(() => {
    if (live) return;
    setPlanExpanded(false);
    setActivityExpanded(false);
  }, [live, msg?.id]);
  const [nowTick, setNowTick] = useState(Date.now());
  const done = Boolean(msg && msg.status && msg.status !== 'running');
  const source = live
    ? [...(live.source === 'manual-review' ? (msg?.stages || []) : []), ...(live.events || [])]
    : (msg && msg.stages) || [];
  const stopping = Boolean(live) && (stopRequested || (live?.events || []).some(({ stage }) => stage === STOPPING_STAGE));
  const { stages, activity, todos, warn, liveTokens, liveTokenBreakdown, workers: eventWorkers, reviewAborted } = reduceEvents(source);
  const orch = (msg && msg.orchestration) || (live && live.orchestration) || null;
  const workers = (eventWorkers && eventWorkers.length) ? eventWorkers : (orch && orch.workers) || [];
  const runningStages = live
    ? (stages.some((stage) => stage.state === 'active')
      ? stages
      : [...stages, { key: 'live_running', label: '正在获取任务进度', sub: '', state: 'active' }])
    : stages.map((stage) => (
    stage.state === 'active' ? { ...stage, state: 'done' } : stage
  ));
  const visibleStages = live && runningStages.length === 1
    ? [{ key: 'task_received', label: '任务已接收', sub: '', state: 'done' }, ...runningStages]
    : runningStages;
  const statusMeta = taskStatusMeta(live, msg && msg.status, reviewAborted || msg?.review?.aborted);

  useEffect(() => {
    if (!live || !live.startedAt) return undefined;
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live && live.startedAt]);

  useEffect(() => {
    if (!activityExpanded || !activityRef.current) return;
    activityRef.current.scrollTop = activityRef.current.scrollHeight;
  }, [activity.length, activityExpanded]);

  useEffect(() => {
    if (!conversationExpanded || !conversationRef.current) return;
    conversationRef.current.scrollTop = conversationRef.current.scrollHeight;
  }, [live && live.liveText, conversationExpanded]);

  const elapsed = live && live.startedAt
    ? Math.max(0, nowTick - live.startedAt)
    : (msg && msg.durationMs) || 0;
  const tokens = liveTokens || (msg && msg.tokensUsed) || 0;
  const tokenBreakdown = liveTokenBreakdown || (msg && msg.tokenBreakdown) || null;
  const tokenSummary = formatTokenSummary(tokenBreakdown);
  const activeStage = [...visibleStages].reverse().find((stage) => stage.state === 'active')
    || visibleStages[visibleStages.length - 1];
  const decision = (msg && msg.decision) || (live && live.decision) || {};
  const taskDescription = decision.taskDescription || (live && live.message);
  const cockpitTitle = taskDescription
    ? taskDescription
    : activeStage
      ? activeStage.label
      : (STATUS_LABEL[msg && msg.status] || '任务处理结果');
  const cockpitSubtitle = activeStage && activeStage.sub;
  const hasExecutionPanel = Boolean(todos || orch);
  const todoItems = todos?.items?.length
    ? todos.items
    : (orch?.plan || []);
  const todoDone = todoItems.filter((item) => item.completed || item.isCompleted || item.status === 'done' || item.status === 'completed').length;
  const todoTotal = todoItems.length;
  const liveConversation = enhanceMarkdownLocalPaths(stripMarkers(live?.liveText || msg?.liveText || ''));
  const eventWorkdir = msg?.workdir || live?.workdir || [...source].reverse().find((item) => item.detail?.workdir)?.detail?.workdir || '';
  const taskWorkdir = eventWorkdir || resolvedWorkdir;
  useEffect(() => {
    let disposed = false;
    if (eventWorkdir || !currentConvId || !window.agent?.workspaceInfo) {
      setResolvedWorkdir(eventWorkdir);
      return undefined;
    }
    window.agent.workspaceInfo(currentConvId).then((info) => {
      if (!disposed) setResolvedWorkdir(info?.cwd || '');
    });
    return () => { disposed = true; };
  }, [currentConvId, eventWorkdir]);
  useEffect(() => {
    let disposed = false;
    let frame = 0;
    const refreshPaths = () => {
      if (disposed || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const containers = [conversationRef.current, resultRef.current];
        markPlainLocalPathCandidates(containers);
        verifyLocalPaths(containers, taskWorkdir, () => disposed);
      });
    };
    const observer = new MutationObserver(refreshPaths);
    const containers = [conversationRef.current, resultRef.current];
    containers.forEach((container) => {
      if (container) observer.observe(container, { childList: true, subtree: true });
    });
    refreshPaths();
    return () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [
    conversationExpanded,
    done,
    liveConversation,
    msg?.decision?.reason,
    msg?.decision?.relatedNote,
    msg?.liveText,
    msg?.originalResult,
    msg?.reason,
    msg?.repairResult,
    msg?.result,
    msg?.review?.initialReview?.note,
    resultExpanded,
    taskWorkdir,
  ]);
  const hasConversationProcess = Boolean(liveConversation)
    || source.some(({ stage }) => stage === 'activity');
  const showConversation = (Boolean(live) && !done)
    || (msg?.status === 'aborted' && hasConversationProcess);
  const conversationParagraphCount = liveConversation.split(/\n\s*\n/).filter((part) => part.trim()).length;
  const conversationActivityCount = source.filter(({ stage }) => stage === 'activity').length;
  const reviewLocked = visibleStages.some((stage) => stage.key === 'reviewing' || stage.key === 'reviewed');
  const reviewProjectId = msg?.decision?.projectId || msg?.projectId;
  const reviewStatus = getReviewStatus(msg?.review);
  const canRunReview = done
    && msg?.status === 'executed'
    && reviewProjectId
    && reviewProjectId !== '__general__'
    && (!reviewStatus || reviewStatus === REVIEW_STATUS.ERROR);

  const toggleAutoReview = async () => {
    if (!taskId || reviewLocked || !window.agent?.setTaskAutoReview) return;
    const next = !autoReview;
    const result = await window.agent.setTaskAutoReview(taskId, next);
    if (result?.ok) {
      setAutoReview(result.autoReview);
      setLiveAutoReview(taskId, result.autoReview);
      await reloadCurrent();
    }
  };

  const runReview = async () => {
    if (!currentConvId || !msg?.id || reviewRunning || !window.agent?.runTaskReview) return;
    setReviewRunning(true);
    try {
      const result = await window.agent.runTaskReview(currentConvId, msg.id);
      if (!result?.ok) messageApi.error(result?.error || '轻量验收失败');
    } finally {
      setReviewRunning(false);
    }
  };

  const stopTask = async () => {
    if (!taskId || stopping || !window.agent?.abort) return;
    setStopRequested(true);
    try {
      const accepted = await window.agent.abort(taskId);
      if (!accepted) {
        setStopRequested(false);
        messageApi.info('任务已结束');
      }
    } catch (error) {
      setStopRequested(false);
      messageApi.error(error?.message || '停止任务失败');
    }
  };

  const fixReview = () => {
    if (!currentConvId || getReviewStatus(msg?.review) !== REVIEW_STATUS.FAILED) return;
    const task = msg.decision?.taskDescription || '当前任务';
    const note = msg.review.note || 'reviewer 对验收结果存疑';
    useStore.getState().submitMessage(
      currentConvId,
      `请根据以下轻量 review 验收结果复核“${task}”，自行判断是否确实需要修改；如需修改请直接完成修复并验证，如无需修改请说明理由。\n\n验收结果：${note}`,
      [],
      false,
    );
  };

  return (
    <section className={`task-cockpit task-cockpit--${statusMeta.tone}`}>
      <header className="task-cockpit__header">
        <div className="task-cockpit__heading">
          <span className={`task-cockpit__status task-cockpit__status--${statusMeta.tone}`}>
            {statusMeta.icon}
          </span>
          <div className="task-cockpit__title-wrap">
            <div className="task-cockpit__title">
              {cockpitTitle}
            </div>
            {cockpitSubtitle ? <div className="task-cockpit__subtitle">{cockpitSubtitle}</div> : null}
          </div>
        </div>
        <div className="task-cockpit__header-actions">
          <div className="task-cockpit__metrics">
            <div className="task-cockpit__metric">
              <ClockCircleOutlined />
              <span>耗时</span>
              <strong>{fmtDuration(elapsed)}</strong>
            </div>
            <div className="task-cockpit__metric" title={tokenSummary}>
              <CodeOutlined />
              <span>Token</span>
              <strong>{tokens ? fmtTokens(tokens) : '—'}</strong>
            </div>
          </div>
          {live && taskId && !orch ? (
            <Tooltip title={autoReview ? '任务完成后执行轻量 reviewer 验收，点击可关闭' : '任务完成后不验收，点击可开启'}>
              <Button size="small" type={autoReview ? 'primary' : 'default'} disabled={reviewLocked} onClick={toggleAutoReview}>
                轻量验收{autoReview ? '：开' : '：关'}
              </Button>
            </Tooltip>
          ) : null}
          {canRunReview ? (
            <Tooltip title="使用只读 reviewer 对已完成任务执行轻量验收">
              <Button size="small" loading={reviewRunning} onClick={runReview}>
                执行轻量验收
              </Button>
            </Tooltip>
          ) : null}
          {live && taskId ? (
            <Tooltip title={stopping ? '正在停止任务…' : '停止此任务（或按 Esc）'}>
              <Button
                size="small"
                danger
                icon={<CloseCircleOutlined />}
                loading={stopping}
                disabled={stopping}
                onClick={stopTask}
              >
                {stopping ? '停止中…' : '停止'}
              </Button>
            </Tooltip>
          ) : null}
        </div>
      </header>

      {visibleStages.length ? (
        <div className="task-cockpit__stages" aria-label="任务阶段">
          {visibleStages.map((stage, index) => (
            <div className={`task-stage task-stage--${stage.state}${index === visibleStages.length - 1 ? ' task-stage--last' : ''}`} key={`${stage.key}-${index}`}>
              <div className="task-stage__rail">
                <span className="task-stage__dot">{stageIcon(stage.state)}</span>
                {index < visibleStages.length - 1 ? <span className="task-stage__line" /> : null}
              </div>
              <div className="task-stage__content">
                <span className="task-stage__label">{stage.label}</span>
                {stage.sub ? <span className="task-stage__sub" title={stage.title || stage.sub}>{stage.sub}</span> : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div className="task-cockpit__content">
        {warn ? (
          <div className="task-cockpit__warning">
            <ExclamationCircleOutlined />
            <span>{warn}</span>
          </div>
        ) : null}

      {(hasExecutionPanel || activity.length) ? (
          <div className={`task-cockpit__workspace${hasExecutionPanel && activity.length ? ` task-cockpit__workspace--split${planExpanded && activityExpanded ? ' task-cockpit__workspace--equal' : ''}` : ''}`}>
          {hasExecutionPanel ? (
              <TaskCollapsibleSection
                className="task-cockpit__panel task-cockpit__plan-panel"
                title={orch ? '任务编排' : '待办清单'}
                count={todoTotal ? `${todoDone}/${todoTotal}` : undefined}
                expanded={planExpanded}
                onToggle={() => setPlanExpanded((expanded) => !expanded)}
              >
              {todos ? (
                <div className="task-cockpit__todos">
                  {todos.items.map((item, index) => (
                    <div className={`task-todo task-todo--${item.status || 'pending'}`} key={item.id || `${item.content}-${index}`}>
                      <span className="task-todo__icon">
                        {item.status === 'completed' ? <CheckOutlined /> : item.status === 'in_progress' ? <LoadingOutlined spin /> : index + 1}
                      </span>
                      <span>{item.content}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              {orch ? <OrchestrationPanel msg={msg} orch={orch} liveWorkers={eventWorkers} live={Boolean(live)} /> : null}
            </TaskCollapsibleSection>
          ) : null}

        {activity.length ? (
          <TaskCollapsibleSection
            className="task-cockpit__panel task-cockpit__activity-panel"
            title="执行明细"
            count={`${activity.length} 条`}
            expanded={activityExpanded}
            onToggle={() => setActivityExpanded((expanded) => !expanded)}
          >
                <div className="task-cockpit__activity" ref={activityRef}>
                  {activity.map((item, index) => item.kind === 'file_change' ? (
                    <div className="task-file-change" key={item.changeId || `${item.label}-${index}`}>
                      <span className="task-file-change__icon">✎</span>
                      <div className="task-file-change__content">
                        <span className="task-file-change__label">{item.files.length > 1 ? `已编辑 ${item.files.length} 个文件` : '已编辑'}</span>
                        {item.files.length ? item.files.map((file) => (
                          <span className="task-file-change__file" key={file.path} title={file.path}>
                            <span className="task-file-change__name">{file.name}</span>
                            {file.additions || file.deletions ? (
                              <span className="task-file-change__stats">
                                {file.additions ? <span className="task-file-change__add">+{file.additions}</span> : null}
                                {file.deletions ? <span className="task-file-change__del">-{file.deletions}</span> : null}
                              </span>
                            ) : null}
                          </span>
                        )) : <span className="task-file-change__file">文件</span>}
                      </div>
                    </div>
                  ) : (
                    <div className="task-activity" key={`${item.label}-${index}`}>
                      <span className={`task-activity__kind task-activity__kind--${item.kind || 'tool'}`}>
                        {item.kind === 'thinking' ? '思' : item.kind === 'command' ? '令' : item.kind === 'memory' ? '忆' : '执'}
                      </span>
                      <span className="task-activity__label" title={item.memoryItems?.map((memory) => memory.line).join('\n') || item.label}>{item.label}</span>
                    </div>
                ))}
              </div>
          </TaskCollapsibleSection>
        ) : null}
        </div>
      ) : null}

          {showConversation ? (
            <TaskCollapsibleSection
              className="task-cockpit__conversation"
              title="会话过程"
            count={`${conversationParagraphCount} 段 · ${conversationActivityCount} 项操作`}
            expanded={conversationExpanded}
            onToggle={() => setConversationExpanded((expanded) => !expanded)}
            >
              {liveConversation ? (
                <div
                  ref={conversationRef}
                  className="task-cockpit__conversation-body markdown-body"
                  dangerouslySetInnerHTML={{ __html: mdBlock(liveConversation) }}
                onClick={(event) => onMdClick(event, taskWorkdir, currentConvId)}
                />
              ) : <div className="task-cockpit__conversation-body">等待 Agent 返回会话内容…</div>}
            </TaskCollapsibleSection>
          ) : null}

        {done ? (
          <TaskCollapsibleSection
            className="task-cockpit__result"
            title="执行结果"
            expanded={resultExpanded}
            onToggle={() => setResultExpanded((expanded) => !expanded)}
          >
              <div ref={resultRef} className="task-cockpit__result-body" onClick={(event) => onMdClick(event, taskWorkdir, currentConvId)}>
              <ResultBody msg={msg} convId={currentConvId} onFixReview={fixReview} />
            </div>
          </TaskCollapsibleSection>
        ) : null}
      </div>
    </section>
  );
}

export default TaskCard;
