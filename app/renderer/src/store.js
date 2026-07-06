import { create } from 'zustand';

// 全局 UI 状态。迁移期逐步把 renderer.js 里散落的模块级变量(currentConvId、
// runningByConv、tasks、liveProgress、cfg 等)收敛到这里。
// 骨架阶段先放最小字段，验证 Zustand 在 Electron+React19 下工作。
export const useStore = create((set) => ({
  cfg: null,
  setCfg: (cfg) => set({ cfg }),

  currentConvId: null,
  setCurrentConvId: (currentConvId) => set({ currentConvId }),

  // convId -> taskId，某会话是否有任务在跑
  runningByConv: {},
  setConvRunning: (convId, taskId) => set((s) => {
    const next = { ...s.runningByConv };
    if (taskId) next[convId] = taskId; else delete next[convId];
    return { runningByConv: next };
  }),
}));
