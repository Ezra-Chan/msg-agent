import { create } from 'zustand';
import { DELIVERY_MODE, deliveryModeForTaskStage, isImmediateDeliveryMode } from './constants/deliveryModes.js';
import { advanceTaskStage } from './constants/taskStages.js';
import {
  findDeliverableImmediateQueueItem,
  hasPendingQueueItemDeliveryStarted,
  isPendingQueueItemDeliverable,
  preparePendingQueueItem,
  queueUnsentImmediateItems,
  setPendingQueueItemSending,
} from './utils/pendingQueue.mjs';

// reloadCurrent 并发守卫：多处(切引擎/模型、task:start、task:done)会并发触发 reloadCurrent，
// 各自 await getConversation 期间无顺序保证。用单调递增的序号，只让最后发起的那次生效，
// 防止读到旧快照的慢请求覆盖刚切换的 engine/model(表现为"切了又跳回默认")。
let reloadSeq = 0;
// 搜索请求并发守卫：输入时会连续发 conv:list(带不同关键词)，返回顺序无保证。
// 只让最后发起的那次写 convs，避免慢的旧查询把新关键词的结果覆盖回去。
let convListSeq = 0;
// 需求列表轮询序号：只让最后一次请求生效，避免慢响应覆盖刷新后的状态。
let requirementSeq = 0;
// 收件箱搜索结果点击序号：同一会话重复点击也要重新触发会话内搜索定位。
let conversationSearchJumpSeq = 0;
const STEER_SEND_DELAY_MS = 500;
const DRAFT_SAVE_DELAY_MS = 150;
const steerTimers = new Map();
let draftSaveTimer = null;
let pendingDrafts = null;

function loadPendingQueue() {
  try {
    const result = window.agent?.loadPendingQueue?.();
    return result?.ok && result.data && typeof result.data === 'object' ? result.data : {};
  } catch (_) {
    return {};
  }
}

function loadComposerDrafts() {
  try {
    const result = window.agent?.loadComposerDrafts?.();
    return result?.ok && result.data && typeof result.data === 'object' && !Array.isArray(result.data)
      ? result.data
      : {};
  } catch (_) {
    return {};
  }
}

function flushComposerDrafts() {
  if (draftSaveTimer) {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
  }
  if (!pendingDrafts || typeof window === 'undefined' || !window.agent?.saveComposerDrafts) return;
  const drafts = pendingDrafts;
  pendingDrafts = null;
  try {
    const result = window.agent.saveComposerDrafts(drafts);
    if (result && !result.ok) console.error(`保存输入草稿失败：${result.error || '未知错误'}`);
  } catch (error) {
    console.error(`保存输入草稿失败：${error?.message || '未知错误'}`);
  }
}

function scheduleComposerDrafts(drafts) {
  if (typeof window === 'undefined' || !window.agent?.saveComposerDrafts) return;
  pendingDrafts = drafts;
  if (draftSaveTimer) clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(flushComposerDrafts, DRAFT_SAVE_DELAY_MS);
}

// 全局 UI 状态（收件箱模型）。
// convs = 收件箱条目列表(扁平，每项一条消息线)，按 lastStatus 分组展示。
// 无父子树、无折叠。
export const useStore = create((set, get) => ({
  cfg: null,
  setCfg: (cfg) => set({ cfg }),
  externalSessionImportOpen: false,
  openExternalSessionImport: () => set({ externalSessionImportOpen: true }),
  closeExternalSessionImport: () => set({ externalSessionImportOpen: false }),

  // Claude/Codex CLI 当前模型与推理强度。
  codexCurrentModel: '',
  cliDefaults: {},
  refreshCodexCurrentModel: async () => {
    if (window.agent?.cliDefaults) {
      const cliDefaults = await window.agent.cliDefaults();
      set({ cliDefaults: cliDefaults || {}, codexCurrentModel: cliDefaults?.codex?.model || '' });
      return;
    }
    if (!window.agent?.codexCurrentModel) return;
    const model = await window.agent.codexCurrentModel();
    set({ codexCurrentModel: model || '' });
  },

  convs: [],                 // 收件箱条目摘要列表
  currentConv: null,         // 当前打开条目的完整对象
  currentConvId: null,
  requirementViewId: null,   // 非空时内容区展示该需求的详情页
  requirements: [],          // 需求记录列表（侧栏需求视图打开期间轮询）
  runningByConv: {},         // convId -> taskId（串行：每会话同时只有一个在跑）
  taskStageById: {},         // taskId -> 最新任务阶段，用于列表展示执行中或验收中
  liveProgress: {},          // taskId -> { convId, msgId, source, message, events:[], startedAt }
  queueByConv: loadPendingQueue(), // convId -> [{ message, attachments:[{name,path}] }]（排队中的消息）
  pendingByConv: {},         // convId -> true（已 sendMessage 但 task:start 未到，防并发竞态）
  sendErrorByConv: {},       // convId -> 最近一次发送失败原因，由 Chat 展示后清除
  clearSendError: (convId) => set((state) => {
    if (!state.sendErrorByConv[convId]) return {};
    const next = { ...state.sendErrorByConv };
    delete next[convId];
    return { sendErrorByConv: next };
  }),
  pendingAttachmentsByConv: {},
  setPendingAttachments: (convId, list) => set((state) => ({
    pendingAttachmentsByConv: {
      ...state.pendingAttachmentsByConv,
      [convId || '']: list,
    },
  })),
  pendingEditorContextByConv: {},
  setPendingEditorContext: (convId, context) => set((state) => {
    const pending = { ...state.pendingEditorContextByConv };
    if (context) pending[convId || ''] = context;
    else delete pending[convId || ''];
    return { pendingEditorContextByConv: pending };
  }),
  // 空会话(点"写新消息"还没发消息，currentConvId=null)时选的引擎/模型/推理强度/协同模式：先暂存，发消息建会话后应用。
  // null=未选，沿用全局默认；'' 是引擎/模型的合法值(claude 的"CLI默认")故用 undefined 表示"未暂存"。
  pendingEngine: undefined,
  pendingModel: undefined,
  pendingEffort: undefined,
  pendingMultiAgentMode: undefined,
  pendingPermissionMode: undefined,
  pendingProjectId: undefined, // 从分组右键「新建会话」带入的项目，Chat 消费后清空
  pendingProjectIds: undefined, // 多项目分组右键新建会话时带入的完整项目集合
  steeringByConv: {},
  setPendingEngine: (v) => set({ pendingEngine: v }),
  setPendingModel: (v) => set({ pendingModel: v }),
  setPendingEffort: (v) => set({ pendingEffort: v }),
  setPendingMultiAgentMode: (v) => set({ pendingMultiAgentMode: v }),
  setPendingPermissionMode: (v) => set({ pendingPermissionMode: v }),
  setPendingProjectId: (projectId) => set({ pendingProjectId: projectId || undefined }),
  setPendingProjectIds: (projectIds) => set({
    pendingProjectIds: Array.isArray(projectIds) && projectIds.length
      ? [...new Set(projectIds.filter(Boolean))]
      : undefined,
  }),
  draftByConv: loadComposerDrafts(), // convId -> 输入框草稿（落盘；未选中会话用 '' 作 key）
  sendTick: 0,
  // 写当前会话的输入草稿。send=true 时同时 +1 sendTick 触发 Chat 发送。
  setInputValue: (v, send = false) => set((s) => {
    const key = s.currentConvId || '';
    return { draftByConv: { ...s.draftByConv, [key]: v }, sendTick: send ? s.sendTick + 1 : s.sendTick };
  }),
  // 读当前会话的输入草稿。
  getInputValue: () => { const s = get(); return s.draftByConv[s.currentConvId || ''] || ''; },
  statusFilter: 'all',       // 收件箱状态过滤：all|active|needs|done
  setStatusFilter: (f) => set({ statusFilter: f }),
  tagFilter: null,           // 收件箱标签过滤：null=不过滤
  setTagFilter: (tagId) => set({ tagFilter: tagId || null }),
  groupViewCommand: null,    // 收件箱分组操作：collapse|expand
  setGroupViewCommand: (action) => set({ groupViewCommand: { action, at: Date.now() } }),
  searchText: '',            // 收件箱搜索：按标题/描述/项目筛选
  setSearchText: (v) => set({ searchText: v }),
  // 从收件箱搜索结果点进会话时，待打开的会话内搜索关键词（Chat 消费后清空）
  pendingConversationSearch: null,
  clearPendingConversationSearch: () => set({ pendingConversationSearch: null }),
  focusRequest: { target: null, seq: 0 },
  requestFocus: (target) => set((state) => ({ focusRequest: { target, seq: state.focusRequest.seq + 1 } })),

  refreshConvs: async (query) => {
    if (!window.agent) return;
    const effectiveQuery = query === undefined ? get().searchText : query;
    const seq = ++convListSeq;
    const list = await window.agent.listConversations(effectiveQuery);
    if (seq !== convListSeq) return;
    set({ convs: Array.isArray(list) ? list : [] });
  },

  openConv: async (id, options = {}) => {
    if (!window.agent) return;
    const conv = await window.agent.getConversation(id);
    if (!conv) return;
    const searchQuery = String(options.searchQuery || '').trim();
    set({
      currentConv: conv,
      currentConvId: conv.id,
      requirementViewId: null,
      pendingEngine: undefined,
      pendingModel: undefined,
      pendingEffort: undefined,
      pendingMultiAgentMode: undefined,
      pendingPermissionMode: undefined,
      pendingProjectId: undefined,
      pendingProjectIds: undefined,
      pendingConversationSearch: searchQuery
        ? { convId: conv.id, query: searchQuery, seq: ++conversationSearchJumpSeq }
        : null,
    });
    get().requestFocus('composer');
  },

  closeRequirementView: () => set({ requirementViewId: null }),
  refreshRequirements: async () => {
    const seq = ++requirementSeq;
    const list = await window.agent.listRequirements();
    if (seq === requirementSeq) set({ requirements: Array.isArray(list) ? list : [] });
  },
  openRequirementView: (id) => set({ requirementViewId: id, currentConv: null, currentConvId: null, pendingProjectId: undefined, pendingProjectIds: undefined }),

  // 回到收件箱(不选中任何条目)。清空引擎/模型/推理强度暂存，下一个新会话从全局默认起。
  backToInbox: () => set({ currentConv: null, currentConvId: null, requirementViewId: null, pendingEngine: undefined, pendingModel: undefined, pendingEffort: undefined, pendingMultiAgentMode: undefined, pendingPermissionMode: undefined, pendingProjectId: undefined, pendingProjectIds: undefined }),

  openGlobalEntry: async () => {
    if (!window.agent) return null;
    const conv = await window.agent.openGlobalConversation();
    await get().refreshConvs();
    set({ currentConv: conv, currentConvId: conv.id, requirementViewId: null, pendingEngine: undefined, pendingModel: undefined, pendingEffort: undefined, pendingMultiAgentMode: undefined, pendingPermissionMode: undefined, pendingProjectId: undefined, pendingProjectIds: undefined });
    get().requestFocus('composer');
    return conv;
  },
  clearGlobalEntry: async () => {
    if (!window.agent) return;
    const conv = await window.agent.openGlobalConversation();
    await window.agent.clearConversation(conv.id);
    const fresh = await window.agent.getConversation(conv.id);
    set({ currentConv: fresh, currentConvId: fresh ? fresh.id : null, pendingEngine: undefined, pendingModel: undefined, pendingEffort: undefined, pendingMultiAgentMode: undefined, pendingPermissionMode: undefined });
    await get().refreshConvs();
  },

  newConv: async () => {
    if (!window.agent) return;
    const conv = await window.agent.createConversation();
    await get().refreshConvs();
    set({ currentConv: conv, currentConvId: conv.id, requirementViewId: null, pendingEngine: undefined, pendingModel: undefined, pendingEffort: undefined, pendingMultiAgentMode: undefined, pendingPermissionMode: undefined });
  },

  branchConv: async (id, throughMessageId) => {
    if (!window.agent) return null;
    const conv = await window.agent.branchConversation(id, throughMessageId);
    if (!conv) return null;
    await get().refreshConvs();
    set({ currentConv: conv, currentConvId: conv.id, requirementViewId: null, pendingEngine: undefined, pendingModel: undefined, pendingEffort: undefined, pendingMultiAgentMode: undefined, pendingPermissionMode: undefined });
    get().requestFocus('composer');
    return conv;
  },

  openSelfDev: async () => {
    if (!window.agent) return;
    const conv = await window.agent.openSelfDev();
    await get().refreshConvs();
    set({ currentConv: conv, currentConvId: conv.id, requirementViewId: null, pendingEngine: undefined, pendingModel: undefined, pendingEffort: undefined, pendingMultiAgentMode: undefined, pendingPermissionMode: undefined });
  },

  deleteConv: async (id) => {
    if (!window.agent) return;
    await window.agent.deleteConversation(id);
    if (get().currentConvId === id) set({ currentConv: null, currentConvId: null, pendingEngine: undefined, pendingModel: undefined, pendingEffort: undefined, pendingMultiAgentMode: undefined, pendingPermissionMode: undefined });
    await get().refreshConvs();
  },

  deleteConvs: async (ids) => {
    if (!window.agent) return;
    const targets = [...new Set((ids || []).filter(Boolean))];
    if (!targets.length) return;
    await window.agent.deleteConversations(targets);
    if (targets.includes(get().currentConvId)) {
      set({ currentConv: null, currentConvId: null, pendingEngine: undefined, pendingModel: undefined, pendingEffort: undefined, pendingMultiAgentMode: undefined, pendingPermissionMode: undefined });
    }
    await get().refreshConvs();
  },

  clearSelfDev: async () => {
    if (!window.agent) return;
    const conv = await window.agent.openSelfDev();
    await window.agent.clearConversation(conv.id);
    const fresh = await window.agent.getConversation(conv.id);
    set({ currentConv: fresh, currentConvId: fresh ? fresh.id : null, pendingEngine: undefined, pendingModel: undefined, pendingEffort: undefined, pendingMultiAgentMode: undefined, pendingPermissionMode: undefined });
    await get().refreshConvs();
  },

  setConvRunning: (convId, taskId) => set((s) => {
    const next = { ...s.runningByConv };
    if (taskId) next[convId] = taskId; else delete next[convId];
    return { runningByConv: next };
  }),

  setTaskStage: (taskId, stage) => set((s) => {
    const next = { ...s.taskStageById };
    const nextStage = advanceTaskStage(next[taskId], stage);
    if (nextStage) next[taskId] = nextStage; else delete next[taskId];
    return { taskStageById: next };
  }),

  // ——— 排队串行发送 ———
  // 竞态守卫:sendMessage 发出到 task:start 到达之间置位，防两次快速发送都读到"未运行"而并行
  clearPending: (convId) => set((s) => {
    if (!s.pendingByConv[convId]) return {};
    const next = { ...s.pendingByConv }; delete next[convId];
    return { pendingByConv: next };
  }),
  acknowledgePending: (convId, itemId = null) => set((s) => {
    const pending = { ...s.pendingByConv };
    const queue = { ...s.queueByConv };
    const current = queue[convId] || [];
    const pendingItemId = itemId || pending[convId] || current.find((item) => item.sending)?.id;
    const rest = pendingItemId ? current.filter((item) => item.id !== pendingItemId) : current;
    if (rest.length !== current.length) {
      if (rest.length) queue[convId] = rest;
      else delete queue[convId];
    }
    if (!itemId || pending[convId] === itemId) delete pending[convId];
    return { pendingByConv: pending, queueByConv: queue };
  }),
  enqueue: (convId, item) => set((s) => ({
    queueByConv: {
      ...s.queueByConv,
      [convId]: [...(s.queueByConv[convId] || []), preparePendingQueueItem(item)],
    },
  })),
  clearQueue: (convId) => set((s) => {
    if (!s.queueByConv[convId]) return {};
    const next = { ...s.queueByConv }; delete next[convId];
    return { queueByConv: next };
  }),
  dequeue: (convId, itemId) => {
    let cancelled = false;
    set((state) => {
      const queue = state.queueByConv[convId] || [];
      const item = queue.find((entry) => entry.id === itemId);
      if (!item || hasPendingQueueItemDeliveryStarted(item)) return state;
      const rest = queue.filter((entry) => entry.id !== itemId);
      const queueByConv = { ...state.queueByConv };
      if (rest.length) queueByConv[convId] = rest;
      else delete queueByConv[convId];
      const paths = new Set();
      const attachments = [...(state.pendingAttachmentsByConv[convId] || []), ...(item.attachments || [])]
        .filter((attachment) => {
          if (!attachment?.path || paths.has(attachment.path)) return false;
          paths.add(attachment.path);
          return true;
        });
      cancelled = true;
      return {
        queueByConv,
        draftByConv: {
          ...state.draftByConv,
          [convId]: [item.message, state.draftByConv[convId]].filter(Boolean).join('\n\n'),
        },
        pendingAttachmentsByConv: { ...state.pendingAttachmentsByConv, [convId]: attachments },
        pendingEditorContextByConv: item.editorContext ? {
          ...state.pendingEditorContextByConv,
          [convId]: item.editorContext,
        } : state.pendingEditorContextByConv,
        focusRequest: state.currentConvId === convId
          ? { target: 'composer', seq: state.focusRequest.seq + 1 }
          : state.focusRequest,
      };
    });
    if (!cancelled) return false;
    get().pumpSteer(convId);
    get().pump(convId);
    return true;
  },
  stopGlobalRouting: async (convId, itemId) => {
    if (!window.agent?.abortGlobalRouting) return false;
    const accepted = await window.agent.abortGlobalRouting(itemId);
    if (accepted) set((state) => ({
      queueByConv: {
        ...state.queueByConv,
        [convId]: (state.queueByConv[convId] || []).map((item) => item.id === itemId
          ? { ...item, stopping: true }
          : item),
      },
    }));
    return accepted;
  },
  // 串行泵:该会话有任务在跑或有 pending 则等待；否则取队首发出。task:done 后会再调它发下一个。
  pumpSteer: (convId) => {
    const state = get();
    const timerKey = String(convId);
    if (state.steeringByConv[convId] || steerTimers.has(timerKey)) return;
    const item = findDeliverableImmediateQueueItem(state.queueByConv[convId] || [], isImmediateDeliveryMode);
    if (!item) return;
    const timer = setTimeout(async () => {
      steerTimers.delete(timerKey);
      const latest = get();
      const queued = (latest.queueByConv[convId] || []).find((entry) => entry.id === item.id);
      if (!isPendingQueueItemDeliverable(queued)) {
        get().pumpSteer(convId);
        return;
      }
      const taskId = latest.runningByConv[convId];
      if (!taskId || !window.agent || !window.agent.steerMessage) {
        set((current) => ({
          queueByConv: {
            ...current.queueByConv,
            [convId]: (current.queueByConv[convId] || []).map((entry) => entry.id === item.id
              ? { ...entry, deliveryMode: DELIVERY_MODE.QUEUE, sending: false, deliveryStarted: false }
              : entry),
          },
        }));
        get().pump(convId);
        return;
      }
      set((current) => ({
        steeringByConv: { ...current.steeringByConv, [convId]: true },
        queueByConv: {
          ...current.queueByConv,
          [convId]: setPendingQueueItemSending(current.queueByConv[convId] || [], item.id, true),
        },
      }));
      let delivered = false;
      let steerError = '即时消息发送失败';
      let taskUnavailable = false;
      try {
        const result = await window.agent.steerMessage({
          taskId,
          convId,
          message: queued.message,
          attachments: (queued.attachments || []).map((attachment) => attachment.path),
          editorContext: queued.editorContext,
          deliveryMode: queued.deliveryMode,
        });
        delivered = !!(result && result.ok);
        if (!delivered && result?.error) steerError = result.error;
        taskUnavailable = !delivered && !result?.error;
      } catch (error) {
        if (error?.message) steerError = error.message;
      }
      const queueInstead = taskUnavailable;
      set((current) => ({
        steeringByConv: { ...current.steeringByConv, [convId]: false },
        queueByConv: {
          ...current.queueByConv,
          [convId]: delivered
            ? (current.queueByConv[convId] || []).filter((entry) => entry.id !== item.id)
            : (current.queueByConv[convId] || []).map((entry) => entry.id === item.id
              ? (queueInstead
                ? { ...entry, deliveryMode: DELIVERY_MODE.QUEUE, sending: false, deliveryStarted: false, sendError: null }
                : { ...entry, sending: false, deliveryStarted: false, sendError: steerError })
              : entry),
        },
      }));
      if (delivered) {
        if (convId === get().currentConvId) await get().reloadCurrent();
        await get().refreshConvs();
        get().pumpSteer(convId);
        get().pump(convId);
      } else if (queueInstead) get().pump(convId);
    }, STEER_SEND_DELAY_MS);
    steerTimers.set(timerKey, timer);
  },

  pump: (convId) => {
    let s = useStore.getState();
    if (s.runningByConv[convId]) {
      s.pumpSteer(convId);
      return;
    }
    if (s.pendingByConv[convId]) return;
    let q = s.queueByConv[convId] || [];
    const queued = queueUnsentImmediateItems(q, isImmediateDeliveryMode, DELIVERY_MODE.QUEUE);
    if (queued.some((item, index) => item !== q[index])) {
      set((state) => ({ queueByConv: { ...state.queueByConv, [convId]: queued } }));
      s = useStore.getState();
      q = s.queueByConv[convId] || [];
    }
    if (!q.length) return;
    if (q[0].sending || q[0].sendError) return;
    const [item] = q;
    set((st) => ({
      queueByConv: {
        ...st.queueByConv,
        [convId]: setPendingQueueItemSending(st.queueByConv[convId] || [], item.id, true),
      },
      pendingByConv: { ...st.pendingByConv, [convId]: item.id },
    }));
    if (!window.agent) return;
    window.agent.sendMessage({ message: item.message, convId, attachments: (item.attachments || []).map((a) => a.path), orchestrate: !!item.orchestrate, editorContext: item.editorContext, replyContext: item.replyContext || null, pendingQueueId: item.id, computerUse: item.computerUse === true, slashCommand: item.slashCommand || null })
      .then(async (result) => {
        if (result?.ok === false) throw new Error(result.error || '消息发送失败');
        useStore.getState().acknowledgePending(convId, item.id);
        if (convId === useStore.getState().currentConvId) await useStore.getState().reloadCurrent();
        await useStore.getState().refreshConvs();
        useStore.getState().pump(convId);
      })
      .catch((error) => {
        const sendError = error?.message || '消息发送失败';
        set((current) => ({
          queueByConv: {
            ...current.queueByConv,
            [convId]: (current.queueByConv[convId] || []).map((entry) => entry.id === item.id
              ? { ...entry, sending: false, deliveryStarted: false, sendError }
              : entry),
          },
          sendErrorByConv: { ...current.sendErrorByConv, [convId]: sendError },
        }));
        if (useStore.getState().pendingByConv[convId] === item.id) useStore.getState().clearPending(convId);
      });
  },
  // 运行中支持补充当前目标、加入当前批次；显式排队则等待当前任务结束后执行。
  submitMessage: async (convId, message, attachments, orchestrate, replyContext = null, deliveryMode = DELIVERY_MODE.QUEUE, editorContext = window.__msgAgentEditorContexts?.[convId] || null, options = {}) => {
    const state = useStore.getState();
    const computerUse = options.computerUse === true;
    const slashCommand = options.slashCommand || null;
    const requestedMode = computerUse ? DELIVERY_MODE.QUEUE : deliveryMode;
    const taskId = state.runningByConv[convId];
    const requestedDeliveryMode = requestedMode === 'steer' ? DELIVERY_MODE.SUPPLEMENT : requestedMode;
    const normalizedDeliveryMode = deliveryModeForTaskStage(requestedDeliveryMode, state.taskStageById[taskId]);
    if (isImmediateDeliveryMode(normalizedDeliveryMode) && taskId && !orchestrate && !replyContext && window.agent && window.agent.steerMessage) {
      useStore.getState().enqueue(convId, {
        message,
        attachments: attachments || [],
        orchestrate: false,
        deliveryMode: normalizedDeliveryMode,
        sending: false,
        editorContext,
        computerUse,
        slashCommand,
      });
      useStore.getState().pumpSteer(convId);
      return;
    }
    useStore.getState().enqueue(convId, {
      message,
      attachments: attachments || [],
      orchestrate: !!orchestrate,
      replyContext,
      editorContext,
      computerUse,
      slashCommand,
    });
    useStore.getState().pump(convId);
  },

  startLive: (id, snap) => set((s) => ({
    liveProgress: {
      ...s.liveProgress,
      [id]: {
        ...snap,
        events: snap.events || [],
        liveText: snap.liveText || '',
        startedAt: snap.startedAt || Date.now(),
      },
    },
  })),
  setLiveAutoReview: (id, autoReview) => set((s) => {
    const live = s.liveProgress[id];
    if (!live) return s;
    return {
      liveProgress: {
        ...s.liveProgress,
        [id]: { ...live, autoReview: Boolean(autoReview) },
      },
    };
  }),
  pushLiveEvent: (id, stage, detail) => set((s) => {
    const lp = s.liveProgress[id];
    if (!lp) return {};
    // text 事件：累积到 liveText(段级流式回复)，不塞进 events。
    // 段间用空行(\n\n)分隔：每段是完整 markdown，单 \n 会让块级元素(标题/列表)粘连、mdBlock 渲染错乱。
    // claude 通常整段一个 text 事件(无副作用)；codex 常分多段，空行才能正确分块。
    if (stage === 'text') {
      const chunk = (detail && detail.text) || '';
      return { liveProgress: { ...s.liveProgress, [id]: { ...lp, liveText: (lp.liveText ? lp.liveText + '\n\n' : '') + chunk } } };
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
    const seq = ++reloadSeq;
    const conv = await window.agent.getConversation(id);
    // 丢弃过期结果：期间又发起了更新的 reloadCurrent，或用户已切走会话。
    if (seq !== reloadSeq || get().currentConvId !== id) return;
    if (conv) set({ currentConv: conv });
  },
}));

useStore.subscribe((state, previous) => {
  if (state.draftByConv !== previous.draftByConv) scheduleComposerDrafts(state.draftByConv);
  if (state.queueByConv === previous.queueByConv || !window.agent?.savePendingQueue) return;
  const result = window.agent.savePendingQueue(state.queueByConv);
  if (result && !result.ok) console.error(`保存待执行消息队列失败：${result.error || '未知错误'}`);
});

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('beforeunload', flushComposerDrafts);
}

// 开发期暴露 store 给 CDP 验证用；打包(生产)不挂，避免污染 window。
if (import.meta.env && import.meta.env.DEV) {
  try { window.__STORE__ = useStore; } catch (e) {}
}
