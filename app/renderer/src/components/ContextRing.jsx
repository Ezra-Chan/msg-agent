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
      // 父会话自身不跑 claude：聚合名下所有子节点占用
      if (!tokens && conv && conv.children && conv.children.length) {
        let st = 0, sw = 0;
        for (const k of conv.children) {
          const kc = await window.agent.getConversation(k.id);
          if (kc && kc.contextTokens) { st += kc.contextTokens; sw += (kc.contextWindow || 200000); }
        }
        if (st > 0) { tokens = st; win = sw || 200000; }
      }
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
    try {
      const res = await window.agent.compactConversation(currentConvId);
      if (res && res.ok) {
        await refresh({ tokens: res.contextTokens, window: res.contextWindow });
        const note = (res.note || '').trim();
        if (note && !/success|已压缩|compacted/i.test(note)) message.info(note.slice(0, 60));
        else message.success('已压缩上下文');
      } else {
        message.error('压缩失败：' + ((res && res.error) || '未知错误'));
      }
    } catch (e) { message.error('压缩失败：' + e.message); }
    finally { setCompacting(false); }
  }

  if (!currentConvId) return null;

  const tip = info.tokens ? (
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
        style={{ display: 'flex', alignItems: 'center', cursor: info.tokens ? 'pointer' : 'default', flex: '0 0 auto' }}
        onClick={doCompact}
      >
        <Progress type="circle" percent={pct} size={30} strokeColor={level} status={compacting ? 'active' : 'normal'}
          format={() => <span style={{ fontSize: 9, color: 'var(--ant-color-text-secondary)' }}>{info.tokens ? pct + '%' : '—'}</span>} />
      </div>
    </Tooltip>
  );
}
