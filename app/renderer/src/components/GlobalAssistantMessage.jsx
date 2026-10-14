import React, { useMemo, useState } from 'react';
import { App, Button, Tag } from 'antd';
import { AppstoreOutlined, ArrowRightOutlined, CheckOutlined, ClockCircleOutlined, CloseCircleOutlined, LoadingOutlined, RobotOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import { enhanceMarkdownLocalPaths, mdBlock } from '../utils/markdown.js';
import { openLink } from '../utils/openLink.js';

const KIND_LABEL = Object.freeze({
  reply: '助理回复',
  board_query: '看板查询',
  board_update: '看板更新',
  batch_confirm: '确认分发',
  project_confirm: '确认项目',
  dispatch: '任务分发',
  status: '任务状态',
});

const STATUS_LABEL = Object.freeze({
  running: '执行中',
  needs_input: '需拍板',
  executed: '已完成',
  dispatch_error: '失败',
  aborted: '已停止',
});

export default function GlobalAssistantMessage({ msg, live, taskId }) {
  const { message } = App.useApp();
  const currentConvId = useStore((state) => state.currentConvId);
  const convs = useStore((state) => state.convs);
  const runningByConv = useStore((state) => state.runningByConv);
  const openConv = useStore((state) => state.openConv);
  const reloadCurrent = useStore((state) => state.reloadCurrent);
  const refreshConvs = useStore((state) => state.refreshConvs);
  const [confirming, setConfirming] = useState(false);
  const [stopping, setStopping] = useState(false);
  const data = msg?.assistantData || {};
  const kind = msg?.assistantKind || live?.assistantKind || 'reply';
  const processing = Boolean(live);
  const text = live?.liveText || msg?.result || msg?.liveText || msg?.text || '';
  const childId = data.conversationId;
  const child = childId ? convs.find((item) => item.id === childId) : null;
  const childStatus = childId && runningByConv[childId] ? 'running' : (child?.lastStatus || data.status);
  const body = useMemo(() => mdBlock(enhanceMarkdownLocalPaths(text)), [text]);
  // 全局助理自己也会跑引擎调用，遇到限流/超时同样要让用户看到「正在重试」而不是干等。
  // 复用引擎下发的 warn 事件(clear 表示引擎已恢复干活)，取最后一条的状态。
  const retryNotice = useMemo(() => (live?.events || []).reduce(
    (current, { stage, detail }) => (stage === 'warn' ? (detail?.clear ? null : detail?.text || current) : current),
    null,
  ), [live?.events]);

  const confirmDispatch = async () => {
    const pending = data.pendingDispatch;
    if (!pending || confirming) return;
    setConfirming(true);
    try {
      await window.agent.confirmGlobalDispatch({
        originConversationId: currentConvId,
        confirmationMessageId: msg.id,
        ...pending,
      });
      await reloadCurrent();
      await refreshConvs();
    } finally {
      setConfirming(false);
    }
  };

  const confirmBatchDispatch = async () => {
    if (!data.pendingBatchDispatch || confirming) return;
    setConfirming(true);
    try {
      await window.agent.sendMessage({ message: '确认分发', convId: currentConvId, attachments: [] });
      await reloadCurrent();
      await refreshConvs();
    } finally {
      setConfirming(false);
    }
  };

  const handleBodyClick = (event) => {
    const anchor = event.target.closest?.('a[data-href]');
    if (!anchor) return;
    event.preventDefault();
    openLink(anchor.dataset.href);
  };

  return (
    <section className={`global-assistant-message global-assistant-message--${kind}`}>
      <header className="global-assistant-message__header">
        <span className="global-assistant-message__identity"><RobotOutlined /> 全局助理</span>
        <Tag bordered={false} icon={processing ? <LoadingOutlined spin /> : null}>
          {processing ? '处理中' : (KIND_LABEL[kind] || KIND_LABEL.reply)}
        </Tag>
      </header>
      {kind === 'dispatch' ? (
        <div className="global-assistant-dispatch">
          <div>
            <strong>{data.title || '项目任务'}</strong>
            <span>{data.projectName || data.projectId || '目标项目'}</span>
          </div>
          <Tag icon={childStatus === 'running' ? <LoadingOutlined /> : childStatus === 'executed' ? <CheckOutlined /> : <ClockCircleOutlined />}>
            {STATUS_LABEL[childStatus] || '已分发'}
          </Tag>
        </div>
      ) : null}
      {retryNotice ? (
        <div className="global-assistant-message__retry">
          <LoadingOutlined spin />
          <span>{retryNotice}</span>
        </div>
      ) : null}
      {body ? <div className="md-body global-assistant-message__body" onClick={handleBodyClick} dangerouslySetInnerHTML={{ __html: body }} /> : null}
      {processing && !body ? (
        <div className="global-assistant-message__processing">
          <LoadingOutlined spin />
          <span>{kind === 'board_query' ? '正在查询任务看板…' : '正在处理你的请求…'}</span>
        </div>
      ) : null}
      {kind === 'dispatch' && data.resultSummary ? <p className="global-assistant-message__summary">{data.resultSummary}</p> : null}
      <footer className="global-assistant-message__actions">
        {live && taskId ? <Button size="small" danger icon={<CloseCircleOutlined />} loading={stopping} onClick={async () => {
          setStopping(true);
          try {
            if (!await window.agent.abort(taskId)) {
              setStopping(false);
              message.info('任务已结束');
            }
          } catch (error) {
            setStopping(false);
            message.error(error?.message || '停止任务失败');
          }
        }}>{stopping ? '停止中…' : '停止'}</Button> : null}
        {kind === 'batch_confirm' && data.pendingBatchDispatch && !data.resolved ? (
          <Button type="primary" size="small" loading={confirming} onClick={confirmBatchDispatch}>确认并分发全部</Button>
        ) : null}
        {kind === 'project_confirm' && data.pendingDispatch?.projectId && !data.resolved ? (
          <Button type="primary" size="small" loading={confirming} onClick={confirmDispatch}>确认并分发</Button>
        ) : null}
        {childId ? <Button size="small" icon={<ArrowRightOutlined />} onClick={() => openConv(childId)}>查看项目会话</Button> : null}
        {['board_query', 'board_update'].includes(kind) ? (
          <Button size="small" icon={<AppstoreOutlined />} onClick={() => window.dispatchEvent(new CustomEvent('workspace:open-task-board'))}>打开任务看板</Button>
        ) : null}
      </footer>
    </section>
  );
}
