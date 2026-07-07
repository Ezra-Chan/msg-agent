import { create } from 'zustand';

// 全局 UI 状态。迁移期逐步把 renderer.js 里散落的模块级变量收敛到这里。
export const useStore = create((set, get) => ({
  cfg: null,
  setCfg: (cfg) => set({ cfg }),

  // 会话列表(顶层，含 children 摘要)
  convs: [],
  // 当前打开的会话完整对象
  currentConv: null,
  currentConvId: null,
  // 折叠了子节点的父会话 id 集合
  collapsed: new Set(),
  // convId -> taskId，某会话是否有任务在跑
  runningByConv: {},
  // taskId -> { convId, msgId, source, message, attachments, events:[{stage,detail}] }
  // 运行中任务的完整实时快照，切走再切回同一会话时据此重建进度卡片
  liveProgress: {},
  // 附件待发送队列 [{name,path,size}]
  pendingAttachments: [],
  setPendingAttachments: (list) => set({ pendingAttachments: list }),
  // 输入框内容(受控)；needs_input 选项点击时回填 + 可选触发发送
  inputValue: '',
  sendTick: 0,   // 自增触发一次发送(选项一键回复用)
  setInputValue: (v, send = false) => set((s) => ({ inputValue: v, sendTick: send ? s.sendTick + 1 : s.sendTick })),

  // 拉取会话列表(左栏渲染源)
  refreshConvs: async () => {
    if (!window.agent) return;
    const list = await window.agent.listConversations();
    set({ convs: Array.isArray(list) ? list : [] });
  },

  // 打开某会话(载入完整对象)
  openConv: async (id) => {
    if (!window.agent) return;
    const conv = await window.agent.getConversation(id);
    if (conv) set({ currentConv: conv, currentConvId: conv.id });
  },

  // 新建普通会话并打开
  newConv: async () => {
    if (!window.agent) return;
    const conv = await window.agent.createConversation();
    await get().refreshConvs();
    set({ currentConv: conv, currentConvId: conv.id });
  },

  // 进入 selfDev(开发 msg-agent)元会话
  openSelfDev: async () => {
    if (!window.agent) return;
    const conv = await window.agent.openSelfDev();
    await get().refreshConvs();
    set({ currentConv: conv, currentConvId: conv.id });
  },

  // 删除会话(若命中当前视图则清空)
  deleteConv: async (id, alsoIds = []) => {
    if (!window.agent) return;
    await window.agent.deleteConversation(id);
    const cur = get().currentConvId;
    const hit = cur === id || alsoIds.includes(cur);
    if (hit) set({ currentConv: null, currentConvId: null });
    await get().refreshConvs();
  },

  // 清空 selfDev 会话内容(保留会话本身，重开干净上下文)
  clearSelfDev: async () => {
    if (!window.agent) return;
    const conv = await window.agent.openSelfDev();
    await window.agent.clearConversation(conv.id);
    const fresh = await window.agent.getConversation(conv.id);
    set({ currentConv: fresh, currentConvId: fresh ? fresh.id : null });
    await get().refreshConvs();
  },

  toggleCollapse: (id) => set((s) => {
    const next = new Set(s.collapsed);
    if (next.has(id)) next.delete(id); else next.add(id);
    return { collapsed: next };
  }),

  setConvRunning: (convId, taskId) => set((s) => {
    const next = { ...s.runningByConv };
    if (taskId) next[convId] = taskId; else delete next[convId];
    return { runningByConv: next };
  }),

  // 任务开始：建一条实时快照
  startLive: (id, snap) => set((s) => ({ liveProgress: { ...s.liveProgress, [id]: { ...snap, events: [], startedAt: Date.now() } } })),
  // 累积一个阶段事件到快照(即使当前不在该会话视图，切回来才能重建完整进度)
  pushLiveEvent: (id, stage, detail) => set((s) => {
    const lp = s.liveProgress[id];
    if (!lp) return {};
    return { liveProgress: { ...s.liveProgress, [id]: { ...lp, events: [...lp.events, { stage, detail }] } } };
  }),
  // 任务结束：清掉快照(结果已持久化，切回读历史即可)
  endLive: (id) => set((s) => {
    if (!s.liveProgress[id]) return {};
    const next = { ...s.liveProgress };
    delete next[id];
    return { liveProgress: next };
  }),

  // 重新载入当前会话(任务结束后刷新出最终结果卡片)
  reloadCurrent: async () => {
    const id = get().currentConvId;
    if (!id || !window.agent) return;
    const conv = await window.agent.getConversation(id);
    if (conv) set({ currentConv: conv });
  },
}));
