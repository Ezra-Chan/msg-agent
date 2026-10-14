import { useEffect } from 'react';
import { useStore } from '../store.js';
import { speakTask } from './voice.js';
import { advanceTaskStage, TASK_STAGE } from '../constants/taskStages.js';

// preload 用 ipcRenderer.on 订阅且未暴露解绑，重复调用会叠加监听。
// 用模块级 flag 保证整个应用生命周期只订阅一次(StrictMode 双挂载也安全)。
let subscribed = false;
const finishedTaskIds = new Set();

// 订阅主进程推来的任务事件，驱动实时进度 + 收件箱刷新 + 上下文占用。
export function useTaskEvents() {
  useEffect(() => {
    if (subscribed || !window.agent) return;
    subscribed = true;
    const s = () => useStore.getState();

    window.agent.onTaskStart((d) => {
      finishedTaskIds.delete(d.id);
      const sourceConvId = d.originConvId || d.convId;
      if (d.pendingQueueId) s().acknowledgePending(sourceConvId, d.pendingQueueId); // task:start 已到，确认主进程已持久化并从待执行队列移除
      s().setConvRunning(d.convId, d.id);
      s().setTaskStage(d.id, null);
      s().startLive(d.id, { convId: d.convId, msgId: d.msgId, source: d.source, message: d.message, attachments: d.attachments || [], autoReview: d.autoReview === true, assistantKind: d.assistantKind || null });
      if (d.originConvId && s().currentConvId === d.originConvId) s().reloadCurrent();
      else if (d.convId && d.convId === s().currentConvId) s().reloadCurrent();
      s().refreshConvs();
    });

    window.agent.onTaskStage(({ id, stage, detail }) => {
      s().pushLiveEvent(id, stage, detail);
      s().setTaskStage(id, stage);
      if (stage === TASK_STAGE.ROUTED) s().refreshConvs();
    });

    window.agent.onTaskDone((d) => {
      finishedTaskIds.add(d.id);
      s().setConvRunning(d.convId, null);
      s().setTaskStage(d.id, null);
      s().endLive(d.id);
      s().pump(d.convId);   // 串行:当前任务结束(含 aborted)→自动发队列里的下一个
      s().refreshConvs();
      if (d.convId === s().currentConvId) s().reloadCurrent();
      window.dispatchEvent(new CustomEvent('metrics:updated'));
      // 语音播报：按配置念结果/需拍板(失败静默，不阻断)
      const cfg = s().cfg;
      if (cfg && cfg.voice) speakTask(d, cfg.voice);
    });

  window.agent.onConversationUpdated?.((d) => {
    if (d.pendingQueueId) {
      s().acknowledgePending(d.convId, d.pendingQueueId);
      s().pump(d.convId);
    }
    s().refreshConvs();
      if (d.convId === s().currentConvId) s().reloadCurrent();
      if (d.assistantKind === 'board_update') window.dispatchEvent(new CustomEvent('task-board:updated'));
    });
    if (window.agent.listRunningTasks) {
      window.agent.listRunningTasks().then((tasks) => {
        for (const task of tasks || []) {
          if (finishedTaskIds.has(task.id)) continue;
          s().setConvRunning(task.convId, task.id);
          const events = task.events || [];
          s().setTaskStage(task.id, events.reduce((stage, event) => advanceTaskStage(stage, event.stage), null));
          s().startLive(task.id, {
            convId: task.convId,
            msgId: task.msgId,
            source: task.source,
            message: task.message,
            attachments: task.attachments || [],
            events: task.events || [],
            liveText: task.liveText || '',
            orchestration: task.orchestration || null,
            startedAt: task.startedAt,
          });
        }
      }).catch(() => {}).finally(() => {
        const state = s();
        Object.keys(state.queueByConv).forEach((convId) => state.pump(convId));
      });
    } else {
      const state = s();
      Object.keys(state.queueByConv).forEach((convId) => state.pump(convId));
    }
  }, []);
}
