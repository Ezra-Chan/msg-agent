import { useEffect } from 'react';
import { useStore } from '../store.js';

// preload 用 ipcRenderer.on 订阅且未暴露解绑，重复调用会叠加监听。
// 用模块级 flag 保证整个应用生命周期只订阅一次(StrictMode 双挂载也安全)。
let subscribed = false;

// 订阅主进程推来的任务事件，驱动实时进度 + 列表刷新 + 上下文占用。
export function useTaskEvents() {
  useEffect(() => {
    if (subscribed || !window.agent) return;
    subscribed = true;
    const s = () => useStore.getState();

    window.agent.onTaskStart((d) => {
      s().setConvRunning(d.convId, d.id);
      s().startLive(d.id, { convId: d.convId, msgId: d.msgId, source: d.source, message: d.message, attachments: d.attachments || [] });
      // 只有正在看这个会话时才即时刷新出用户气泡+进度卡片；否则靠列表刷新体现
      if (d.convId && d.convId === s().currentConvId) s().reloadCurrent();
      else s().refreshConvs();
    });

    window.agent.onTaskStage(({ id, stage, detail }) => {
      s().pushLiveEvent(id, stage, detail);
    });

    window.agent.onTaskDone((d) => {
      s().setConvRunning(d.convId, null);
      s().endLive(d.id);
      s().refreshConvs();
      // 结束后重载当前会话，展示最终结果卡片
      if (d.convId === s().currentConvId) s().reloadCurrent();
    });

    window.agent.onTreeUpdate(() => { s().refreshConvs(); });
  }, []);
}
