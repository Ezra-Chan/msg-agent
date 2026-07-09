import React, { useEffect, useRef } from 'react';
import { Empty, Input, Button, Flex, Tag, Dropdown } from 'antd';
import { PaperClipOutlined, SendOutlined, CloseCircleOutlined, RobotOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import TaskCard from './TaskCard.jsx';
import ContextRing from './ContextRing.jsx';

const MODEL_LABEL = { '': '跟随默认', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };

// 用户消息气泡
function UserMsg({ text, attachments }) {
  return (
    <Flex vertical align="flex-end" style={{ marginBottom: 12 }}>
      <div style={{ background: 'var(--ant-color-primary)', color: '#fff', padding: '8px 12px', borderRadius: 12, borderTopRightRadius: 4, maxWidth: 640, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{text}</div>
      {attachments && attachments.length ? (
        <div style={{ marginTop: 4 }}>{attachments.map((a, i) => <Tag key={i}>📎 {a.name}</Tag>)}</div>
      ) : null}
    </Flex>
  );
}

export default function Chat() {
  const conv = useStore((s) => s.currentConv);
  const currentConvId = useStore((s) => s.currentConvId);
  const liveProgress = useStore((s) => s.liveProgress);
  const runningByConv = useStore((s) => s.runningByConv);
  const inputValue = useStore((s) => s.inputValue);
  const setInputValue = useStore((s) => s.setInputValue);
  const sendTick = useStore((s) => s.sendTick);
  const pendingAttachments = useStore((s) => s.pendingAttachments);
  const setPendingAttachments = useStore((s) => s.setPendingAttachments);
  const scrollRef = useRef(null);
  const composingRef = useRef(false);   // 输入法组合中(拼中文/选候选词)，此时回车是确认而非发送

  const liveIds = Object.keys(liveProgress).filter((tid) => liveProgress[tid].convId === currentConvId);
  const liveMsgIds = new Set(liveIds.map((tid) => liveProgress[tid].msgId));
  const running = currentConvId && runningByConv[currentConvId];

  const messages = (conv && conv.messages) || [];

  useEffect(() => { const el = scrollRef.current; if (el) el.scrollTop = el.scrollHeight; }, [conv, liveProgress]);

  async function doSend() {
    if (running) { await window.agent.abort(running); return; }
    const msg = inputValue.trim();
    if (!msg && !pendingAttachments.length) return;
    let cid = currentConvId;
    if (!cid) { const c = await window.agent.createConversation(); cid = c.id; await useStore.getState().openConv(cid); await useStore.getState().refreshConvs(); }
    setInputValue('');
    const atts = pendingAttachments.slice();
    setPendingAttachments([]);
    try {
      await window.agent.sendMessage({ message: msg, convId: cid, attachments: atts.map((a) => a.path) });
    } catch (e) { useStore.getState().setConvRunning(cid, null); }
  }

  useEffect(() => { if (sendTick > 0) doSend(); /* eslint-disable-next-line */ }, [sendTick]);

  async function pickFiles() {
    const picked = await window.agent.pickFiles();
    if (picked && picked.length) setPendingAttachments([...pendingAttachments, ...picked]);
  }

  const isEmpty = !messages.length && !conv?.selfDev && !liveIds.length;
  const composerPlaceholder = conv?.selfDev
    ? '说需求改 msg-agent 自身…'
    : (conv && messages.length ? '继续追问（自动接着这个项目对话）…' : '输入消息，回车发送…');

  return (
    <Flex vertical style={{ height: '100%' }}>
      <div ref={scrollRef} style={{ flex: 1, overflow: 'auto', padding: '18px 20px' }}>
        {conv?.selfDev ? <Banner html="🛠 开发 <b>msg-agent</b> 自身：直接说需求即可改这个 app 的功能（默认可写）。改完到「设置 → 版本与更新」检查更新并一键更新生效。" /> : null}

        {isEmpty ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={<>把要处理的东西丢进来，比如"观星台首页打不开"、"有数报表导出坏了"<br />我会判断该去哪个项目、干什么活，并拉起 subAgent 执行。</>}
            style={{ marginTop: '18vh' }} />
        ) : null}

        {messages.map((m) => {
          if (m.role === 'user') return <UserMsg key={m.id} text={m.text} attachments={m.attachments} />;
          if (m.id && liveMsgIds.has(m.id)) return null;   // 正在 live 的，用下方进度卡渲染
          return <TaskCard key={m.id} msg={m} />;
        })}

        {liveIds.map((tid) => <TaskCard key={tid} live={liveProgress[tid]} />)}
      </div>

      {pendingAttachments.length ? (
        <div style={{ padding: '6px 16px 0' }}>
          {pendingAttachments.map((a, i) => (
            <Tag key={i} closable onClose={() => setPendingAttachments(pendingAttachments.filter((_, j) => j !== i))} style={{ marginBottom: 4 }}>📎 {a.name}</Tag>
          ))}
        </div>
      ) : null}

      <div style={{ padding: '12px 16px', borderTop: '1px solid var(--ant-color-border)' }}>
        <Flex gap={10} align="flex-end">
          <Button icon={<PaperClipOutlined />} title="添加本地文件/图片" onClick={pickFiles} />
          <ContextRing />
          <Dropdown
            trigger={['click']}
            menu={{
              selectable: true,
              selectedKeys: [conv?.model || ''],
              items: [
                { key: '', label: '跟随默认' },
                { type: 'divider' },
                { key: 'opus', label: 'Opus' },
                { key: 'sonnet', label: 'Sonnet' },
                { key: 'haiku', label: 'Haiku' },
              ],
              onClick: async ({ key }) => {
                if (!currentConvId) return;
                await window.agent.setConvModel(currentConvId, key || null);
                await useStore.getState().reloadCurrent();
              },
            }}
          >
            <Button
              type={conv?.model ? 'primary' : 'default'}
              ghost={!!conv?.model}
              icon={conv?.model ? null : <RobotOutlined />}
              style={{ width: 32, height: 32, padding: 0, flex: '0 0 auto' }}
              title={`模型：${MODEL_LABEL[conv?.model || ''] || '跟随默认'}（点击切换）`}
            >{conv?.model ? conv.model.charAt(0).toUpperCase() : ''}</Button>
          </Dropdown>
          <Input.TextArea
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            autoSize={{ minRows: 1, maxRows: 8 }}
            placeholder={composerPlaceholder}
            style={{ flex: 1, minWidth: 0 }}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
            onKeyDown={(e) => {
              // 输入法组合中(拼中文/选候选词/输英文候选)按回车 = 确认，不发送。
              // isComposing 是浏览器原生标志；composingRef 兜底(极少数输入法时序下 isComposing 已复位但组合刚结束)
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !composingRef.current) {
                e.preventDefault(); doSend();
              }
            }}
          />
          <Button type="primary" danger={!!running} icon={running ? <CloseCircleOutlined /> : <SendOutlined />} onClick={doSend}>
            {running ? '停止' : '发送'}
          </Button>
        </Flex>
      </div>
    </Flex>
  );
}

function Banner({ html }) {
  return <div style={{ background: 'var(--ant-color-info-bg)', border: '1px solid var(--ant-color-info-border)', borderRadius: 8, padding: '8px 12px', marginBottom: 12, fontSize: 13 }} dangerouslySetInnerHTML={{ __html: html }} />;
}
