import { TASK_STAGE } from '../constants/taskStages.js';

export const CONVERSATION_STATE = Object.freeze({
  RUNNING: 'running',
  REVIEWING: TASK_STAGE.REVIEWING,
  DONE: 'done',
  NEEDS: 'needs',
  ERROR: 'error',
  IDLE: 'idle',
});

// 会话状态派生 + 徽标：收件箱列表(ConvList)与顶栏 selfDev 入口(Header)共用，单一来源。
// 内存正在跑优先→按当前阶段显示执行中或验收中；否则看持久化 lastStatus。残留 running 视为中断。
// treatEmptyAsIdle：无任何 agent 状态(从没跑过任务)时，false→'done'(列表历史行为)，true→'idle'(selfDev 空会话用，避免误显“已完成”)。
export function deriveState(running, lastStatus, treatEmptyAsIdle = false, stage) {
  if (running) return stage === TASK_STAGE.REVIEWING ? CONVERSATION_STATE.REVIEWING : CONVERSATION_STATE.RUNNING;
  if (lastStatus === 'needs_input') return CONVERSATION_STATE.NEEDS;
  if (['aborted', 'error', 'route_error', 'dispatch_error', 'running'].includes(lastStatus)) return CONVERSATION_STATE.ERROR;
  if (lastStatus === 'routed_only' || lastStatus === 'no_match' || lastStatus === 'low_confidence' || lastStatus === 'skipped_write') return CONVERSATION_STATE.IDLE;
  if (treatEmptyAsIdle && !lastStatus) return CONVERSATION_STATE.IDLE;
  return CONVERSATION_STATE.DONE;
}

export function isActiveState(state) {
  return state === CONVERSATION_STATE.RUNNING || state === CONVERSATION_STATE.REVIEWING;
}
