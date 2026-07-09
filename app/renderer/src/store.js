import { create } from 'zustand';

// 全局 UI 状态（收件箱模型）。
// convs = 收件箱条目列表(扁平，每项一条消息线)，按 lastStatus 分组展示。
// 无父子树、无折叠。
export const useStore = create((set, get) => ({
  cfg: null,
  setCfg: (cfg) => set({ cfg }),

  convs: [],                 // 收件箱条目摘要列表
  currentConv: null,         // 当前打开条目的完整对象
  currentConvId: null,
  runningByConv: {},         // convId -> taskId
  liveProgress: {},          // taskId -> { convId, msgId, source, message, events:[], startedAt }
  pendingAttachments: [],
  setPendingAttachments: (list) => set({ pendingAttachments: list }),
  inputValue: '',
  sendTick: 0,
  setInputValue: (v, send = false) => set((s) => ({ inputValue: v, sendTick: send ? s.sendTick + 1 : s.sendTick })),
  statusFilter: 'all',       // 收件箱状态过滤：all|active|needs|done
  setStatusFilter: (f) => set({ statusFilter: f }),
  searchText: '',            // 收件箱搜索：按标题/描述/项目筛选
  setSearchText: (v) => set({ searchText: v }),

  refreshConvs: async () => {
    if (!window.agent) return;
    const list = await window.agent.listConversations();
    set({ convs: Array.isArray(list) ? list : [] });
  },

  openConv: async (id) => {
    if (!window.agent) return;
    const conv = await window.agent.getConversation(id);
    if (conv) set({ currentConv: conv, currentConvId: conv.id });
  },

  // 回到收件箱(不选中任何条目)
  backToInbox: () => set({ currentConv: null, currentConvId: null }),

  newConv: async () => {
    if (!window.agent) return;
    const conv = await window.agent.createConversation();
    await get().refreshConvs();
    set({ currentConv: conv, currentConvId: conv.id });
  },

  openSelfDev: async () => {
    if (!window.agent) return;
    const conv = await window.agent.openSelfDev();
    await get().refreshConvs();
    set({ currentConv: conv, currentConvId: conv.id });
  },

  deleteConv: async (id) => {
    if (!window.agent) return;
    await window.agent.deleteConversation(id);
    if (get().currentConvId === id) set({ currentConv: null, currentConvId: null });
    await get().refreshConvs();
  },

  clearSelfDev: async () => {
    if (!window.agent) return;
    const conv = await window.agent.openSelfDev();
    await window.agent.clearConversation(conv.id);
    const fresh = await window.agent.getConversation(conv.id);
    set({ currentConv: fresh, currentConvId: fresh ? fresh.id : null });
    await get().refreshConvs();
  },

  setConvRunning: (convId, taskId) => set((s) => {
    const next = { ...s.runningByConv };
    if (taskId) next[convId] = taskId; else delete next[convId];
    return { runningByConv: next };
  }),

  startLive: (id, snap) => set((s) => ({ liveProgress: { ...s.liveProgress, [id]: { ...snap, events: [], liveText: '', startedAt: Date.now() } } })),
  pushLiveEvent: (id, stage, detail) => set((s) => {
    const lp = s.liveProgress[id];
    if (!lp) return {};
    // text 事件：累积到 liveText(段级流式回复)，不塞进 events
    if (stage === 'text') {
      const chunk = (detail && detail.text) || '';
      return { liveProgress: { ...s.liveProgress, [id]: { ...lp, liveText: (lp.liveText ? lp.liveText + '\n' : '') + chunk } } };
    }
    return { liveProgress: { ...s.liveProgress, [id]: { ...lp, events: [...lp.events, { stage, detail }] } } };
  }),
  endLive: (id) => set((s) => {
    if (!s.liveProgress[id]) return {};
    const next = { ...s.liveProgress };
    delete next[id];
    return { liveProgress: next };
  }),

  reloadCurrent: async () => {
    const id = get().currentConvId;
    if (!id || !window.agent) return;
    const conv = await window.agent.getConversation(id);
    if (conv) set({ currentConv: conv });
  },
}));
