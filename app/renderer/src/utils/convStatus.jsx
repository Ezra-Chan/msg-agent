import React from 'react';

const TASK_STAGE = Object.freeze({
  REVIEWING: 'reviewing',
});
const REVIEWING_STATE = 'reviewing';

// 会话状态派生 + 徽标：收件箱列表(ConvList)与顶栏 selfDev 入口(Header)共用，单一来源。
// 内存正在跑优先→按当前阶段显示执行中或验收中；否则看持久化 lastStatus。残留 running 视为中断。
// treatEmptyAsIdle：无任何 agent 状态(从没跑过任务)时，false→'done'(列表历史行为)，true→'idle'(selfDev 空会话用，避免误显“已完成”)。
export function deriveState(running, lastStatus, treatEmptyAsIdle = false, stage) {
  if (running) return stage === TASK_STAGE.REVIEWING ? REVIEWING_STATE : 'running';
  if (lastStatus === 'needs_input') return 'needs';
  if (['aborted', 'error', 'route_error', 'dispatch_error', 'running'].includes(lastStatus)) return 'error';
  if (lastStatus === 'routed_only' || lastStatus === 'no_match' || lastStatus === 'low_confidence' || lastStatus === 'skipped_write') return 'idle';
  if (treatEmptyAsIdle && !lastStatus) return 'idle';
  return 'done';
}

export const DOT = {
  running: { color: 'var(--ant-color-primary)', label: '执行中', pulse: true },
  done: { color: 'var(--ant-color-success)', label: '已完成', pulse: false },
  needs: { color: 'var(--ant-color-warning)', label: '需拍板', pulse: true },
  error: { color: 'var(--ant-color-error)', label: '已中断', pulse: false },
  idle: { color: 'var(--ant-color-text-quaternary)', label: '未执行', pulse: false },
};

// showDot：是否显示状态圆点。列表(ConvList)保留圆点；顶栏 selfDev 徽标只留文字(圆点冗余)。
export function StatusBadge({ state, showDot = true }) {
  const s = state === REVIEWING_STATE ? { ...DOT.running, label: '验收中' } : (DOT[state] || DOT.idle);
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flex: '0 0 auto', lineHeight: 1 }}>
      {showDot ? <span style={{ width: 7, height: 7, borderRadius: '50%', background: s.color, animation: s.pulse ? 'msgPulse 1.1s ease-in-out infinite' : 'none' }} /> : null}
      <span style={{ fontSize: 11, fontWeight: 600, color: s.color, lineHeight: 1 }}>{s.label}</span>
    </span>
  );
}
