import React, { useEffect, useState, useCallback } from 'react';
import { Progress, App, Tooltip } from 'antd';
import { useStore } from '../store.js';
import { fmtSize } from '../utils/format.js';

// 紧凑上下文占用环形(放 composer 发送按钮左侧)：只显示环，hover 出占比+详情，点击 /compact 压缩。
export default function ContextRing() {
  const currentConvId = useStore((s) => s.currentConvId);
  const currentConv = useStore((s) => s.currentConv);
  const [info, setInfo] = useState({ tokens: 0, win: 200000, bytes: 0 });
  const [compacting, setCompacting] = useState(false);
  const { message } = App.useApp();

  const refresh = useCallback(async (override) => {
    if (!currentConvId || !window.agent) { setInfo({ tokens: 0, win: 200000, bytes: 0 }); return; }
    const bytes = await window.agent.conversationSize(currentConvId);
    let tokens = 0, win = 200000;
    if (override && override.tokens) { tokens = override.tokens; win = override.window || 200000; }
    else {
      const conv = await window.agent.getConversation(currentConvId);
      if (conv) { tokens = conv.contextTokens || 0; win = conv.contextWindow || 200000; }
    }
    setInfo({ tokens, win, bytes });
  }, [currentConvId]);

  useEffect(() => { refresh(); }, [refresh, currentConv]);

  const pct = info.tokens && info.win ? Math.min(100, Math.round((info.tokens / info.win) * 100)) : 0;
  const level = pct >= 90 ? '#EF4444' : pct >= 70 ? '#F59E0B' : '#10B981';
  const kTok = info.tokens >= 1000 ? (info.tokens / 1000).toFixed(info.tokens >= 100000 ? 0 : 1) + 'k' : String(info.tokens);
  const kWin = Math.round(info.win / 1000) + 'k';

  async function doCompact() {
    if (compacting || !currentConvId || !info.tokens) return;
    setCompacting(true);
    const beforeTok = info.tokens;
    // 压缩要 20-40 秒，用常驻 loading 提示(返回的 hide 在结束时关闭)
    const hide = message.loading('正在压缩上下文…(约 20-40 秒，请稍候)', 0);
    try {
      const res = await window.agent.compactConversation(currentConvId);
      hide();
      if (res && res.ok) {
        await refresh({ tokens: res.contextTokens, window: res.contextWindow });
        const after = res.contextTokens || 0;
        const fmtK = (t) => t >= 1000 ? (t / 1000).toFixed(t >= 100000 ? 0 : 1) + 'k' : String(t);
        if (after > 0 && beforeTok > 0 && after < beforeTok) {
          message.success(`已压缩：${fmtK(beforeTok)} → ${fmtK(after)} tokens`);
        } else {
          const note = (res.note || '').trim();
          if (note && !/success|已压缩|compacted/i.test(note)) message.info(note.slice(0, 60));
          else message.success('已压缩上下文');
        }
      } else {
        message.error('压缩失败：' + ((res && res.error) || '未知错误'));
      }
    } catch (e) { hide(); message.error('压缩失败：' + e.message); }
    finally { setCompacting(false); }
  }

  if (!currentConvId) return null;

  const tip = compacting ? (
    <div style={{ fontSize: 12, lineHeight: 1.6 }}>正在压缩上下文…<br />约 20-40 秒，请稍候</div>
  ) : info.tokens ? (
    <div style={{ fontSize: 12, lineHeight: 1.6 }}>
      <div>上下文占用 <b>{pct}%</b></div>
      <div style={{ color: 'rgba(255,255,255,0.75)' }}>{kTok} / {kWin} tokens</div>
      <div style={{ color: 'rgba(255,255,255,0.75)' }}>会话大小 {fmtSize(info.bytes)}</div>
      <div style={{ marginTop: 4, color: 'rgba(255,255,255,0.6)' }}>点击压缩上下文（/compact）</div>
    </div>
  ) : (
    <div style={{ fontSize: 12 }}>暂无上下文占用<br />会话大小 {fmtSize(info.bytes)}</div>
  );

  return (
    <Tooltip title={tip} placement="top">
      <div
        style={{ display: 'flex', alignItems: 'center', cursor: compacting ? 'wait' : (info.tokens ? 'pointer' : 'default'), flex: '0 0 auto' }}
        onClick={doCompact}
      >
        <Progress type="circle" percent={pct} size={30} strokeColor={level} status={compacting ? 'active' : 'normal'}
          format={() => <span style={{ fontSize: compacting ? 7 : 9, color: 'var(--ant-color-text-secondary)' }}>{compacting ? '压缩' : (info.tokens ? pct + '%' : '—')}</span>} />
      </div>
    </Tooltip>
  );
}
