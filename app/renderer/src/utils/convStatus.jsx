import React from 'react';
import { CONVERSATION_STATE } from './convStatus.mjs';

export { deriveState, isActiveState } from './convStatus.mjs';

export const DOT = {
  running: { color: 'var(--ant-color-primary)', label: '执行中', pulse: true },
  done: { color: 'var(--ant-color-success)', label: '已完成', pulse: false },
  needs: { color: 'var(--ant-color-warning)', label: '需拍板', pulse: true },
  error: { color: 'var(--ant-color-error)', label: '已中断', pulse: false },
  idle: { color: 'var(--ant-color-text-quaternary)', label: '未执行', pulse: false },
};

// showDot：是否显示状态圆点。列表(ConvList)保留圆点；顶栏 selfDev 徽标只留文字(圆点冗余)。
export function StatusBadge({ state, showDot = true }) {
  const s = state === CONVERSATION_STATE.REVIEWING ? { ...DOT.running, label: '验收中' } : (DOT[state] || DOT.idle);
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flex: '0 0 auto', lineHeight: 1 }}>
      {showDot ? <span style={{ width: 7, height: 7, borderRadius: '50%', background: s.color, animation: s.pulse ? 'msgPulse 1.1s ease-in-out infinite' : 'none' }} /> : null}
      <span style={{ fontSize: 11, fontWeight: 600, color: s.color, lineHeight: 1 }}>{s.label}</span>
    </span>
  );
}
