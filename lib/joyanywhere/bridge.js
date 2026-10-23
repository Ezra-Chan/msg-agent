'use strict';

const path = require('path');
const {
  ACK_STATUS,
  DEFAULT_JOYANYWHERE_CONFIG,
  DELIVERY_RECOVERY_ACTION,
  DELIVERY_STATUS,
  JOYANYWHERE_STATUS,
} = require('./constants');
const { DeliveryQueue } = require('./delivery-queue');
const { inspectRuntime } = require('./runtime');
const { JoyAnywhereTransport } = require('./transport');

const MAX_MESSAGE_LENGTH = 20000;

function normalizeConfig(config = {}) {
  const pollIntervalMs = Number(config.pollIntervalMs);
  return {
    ...DEFAULT_JOYANYWHERE_CONFIG,
    ...config,
    connectionMode: 'websocket',
    pollIntervalMs: Number.isFinite(pollIntervalMs) ? Math.max(1000, Math.min(30000, pollIntervalMs)) : DEFAULT_JOYANYWHERE_CONFIG.pollIntervalMs,
    permissionPolicy: config.permissionPolicy === 'read_only' ? 'read_only' : 'inherit',
  };
}

function engineAgentType(engine) {
  if (engine === 'codex') return 'codex';
  if (engine === 'deepseek') return 'deepseek';
  if (engine === 'joycode') return 'joycode';
  return 'claude_code';
}

function normalizeInboundMessage(message, fallbackSessionId) {
  const clientMsgId = String(message?.clientMsgId || message?.clientMessageId || message?.id || '').trim();
  const serverId = String(message?.id || message?.deliveryId || clientMsgId).trim();
  const sessionId = String(message?.sessionId || fallbackSessionId || '').trim();
  const text = String(message?.text || message?.content || message?.message || '').trim();
  if (!clientMsgId || !serverId || !sessionId) return { ok: false, error: '消息标识不完整' };
  if (!text) return { ok: false, error: '消息内容为空', serverId, clientMsgId };
  if (text.length > MAX_MESSAGE_LENGTH) return { ok: false, error: `消息超过 ${MAX_MESSAGE_LENGTH} 字`, serverId, clientMsgId };
  return { ok: true, clientMsgId, serverId, sessionId, text, agentId: String(message?.agentId || '').trim() };
}

function publicRuntime(runtime) {
  const component = (value) => ({
    installed: !!value?.installed,
    version: value?.version || '',
    command: value?.command || '',
    publicEntryAvailable: !!value?.publicEntryAvailable,
  });
  return {
    bridgeAvailable: !!runtime.bridgeAvailable,
    components: {
      claude: component(runtime.components?.claude),
      codex: component(runtime.components?.codex),
      joycode: component(runtime.components?.joycode),
    },
    config: {
      exists: !!runtime.config?.exists,
      configured: !!runtime.config?.configured,
      server: runtime.config?.server || '',
      error: runtime.config?.error || '',
    },
  };
}

function createJoyAnywhereBridge(deps = {}) {
  const transport = deps.transport || new JoyAnywhereTransport();
  const queue = deps.queue || new DeliveryQueue(deps.queuePath);
  const runtimeInspector = deps.inspectRuntime || inspectRuntime;
  const sessions = new Map();
  const sessionPromises = new Map();
  const processingConversations = new Set();
  const progressAt = new Map();
  let config = normalizeConfig(deps.getConfig?.().joyAnywhere);
  let runtime = runtimeInspector();
  let state = JOYANYWHERE_STATUS.DISABLED;
  let error = '';
  let pollTimer = null;
  let polling = false;
  let stopped = true;

  transport.on?.('deliver', (message) => {
    acceptInbound(message, message?.sessionId).catch((inboundError) => {
      deps.audit?.('joyanywhere_deliver_error', { error: inboundError.message });
    });
  });
  transport.on?.('connection', (connection) => {
    if (stopped) return;
    if (connection?.status === 'connected' || connection?.connectedCount > 0) {
      publishStatus(JOYANYWHERE_STATUS.CONNECTED, '');
    } else if (connection?.status === 'connecting') {
      publishStatus(JOYANYWHERE_STATUS.CONNECTING, '');
    } else {
      publishStatus(JOYANYWHERE_STATUS.OFFLINE, connection?.error || 'JoyAnywhere WebSocket 已断开');
    }
  });

  function status() {
    return {
      ...publicRuntime(runtime),
      enabled: !!config.enabled,
      state,
      error,
      sessionCount: sessions.size,
      recoveryRequiredCount: queue.recoveryRequired?.().length || 0,
      reportProgress: !!config.reportProgress,
      permissionPolicy: config.permissionPolicy,
    };
  }

  function publishStatus(nextState = state, nextError = error) {
    state = nextState;
    error = nextError || '';
    const current = status();
    deps.onStatus?.(current);
    return current;
  }

  function saveMapping(conversation, mapping) {
    conversation.remoteChannels = {
      ...(conversation.remoteChannels || {}),
      joyAnywhere: mapping,
    };
    deps.saveConversation?.(conversation);
  }

  function restoreMappings() {
    sessions.clear();
    const restored = [];
    for (const summary of deps.listConversations?.() || []) {
      const conversation = deps.getConversation?.(summary.id);
      const mapping = conversation?.remoteChannels?.joyAnywhere;
      if (mapping?.sessionId) {
        sessions.set(mapping.sessionId, conversation.id);
        if (mapping.agentId) restored.push(mapping);
      }
    }
    return restored;
  }

  async function ensureSession(convId) {
    const existing = [...sessions.entries()].find(([, id]) => id === convId);
    if (existing) return existing[0];
    if (sessionPromises.has(convId)) return sessionPromises.get(convId);
    const promise = (async () => {
      const conversation = deps.getConversation?.(convId);
      if (!conversation) throw new Error('产品会话不存在');
      const sessionId = `msg-agent:${convId}`;
      const cwd = deps.resolveWorkdir?.(convId) || conversation.initialWorkdir || conversation.workdir || process.cwd();
      const engine = conversation.engine || deps.getConfig?.().defaultEngine || 'claude';
      const result = await transport.sessionStart({
        sessionId,
        agentType: engineAgentType(engine),
        osType: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux',
        cwd,
        repoName: path.basename(cwd),
        agentLabel: `msg-agent · ${engine}`,
        source: 'msg-agent',
        startedAt: new Date().toISOString(),
      });
      if (!result?.agentId) throw new Error('JoyAnywhere 未返回 agentId，无法建立移动端连接');
      sessions.set(sessionId, convId);
      saveMapping(conversation, {
        sessionId,
        agentId: result?.agentId || '',
        status: JOYANYWHERE_STATUS.CONNECTED,
        lastSyncedAt: Date.now(),
      });
      await transport.connectSession?.(result.agentId, sessionId);
      publishStatus(JOYANYWHERE_STATUS.CONNECTING, '');
      return sessionId;
    })().finally(() => sessionPromises.delete(convId));
    sessionPromises.set(convId, promise);
    return promise;
  }

  async function ensureConversation(convId) {
    if (!config.enabled || stopped) return null;
    const sessionId = await ensureSession(convId);
    await syncConversationHistory(convId);
    return sessionId;
  }

  async function report(convId, event, role, content) {
    const text = String(content || '').trim();
    if (!text || !config.enabled || stopped) return;
    const sessionId = await ensureSession(convId);
    await transport.reportMessage({ sessionId, event, role, content: text.slice(0, MAX_MESSAGE_LENGTH), ts: new Date().toISOString() });
  }

  async function syncConversationExchange(convId, exchange = {}) {
    if (exchange.source !== 'joyanywhere' && exchange.user) {
      await report(convId, 'UserPromptSubmit', 'user', exchange.user);
    }
    if (exchange.assistant) await report(convId, 'Stop', 'assistant', exchange.assistant);
    if (exchange.syncedAt) markSyncedThrough(convId, exchange.syncedAt);
  }

  function markSyncedThrough(convId, syncedAt) {
    const conversation = deps.getConversation?.(convId);
    const mapping = conversation?.remoteChannels?.joyAnywhere;
    if (!conversation || !mapping) return;
    saveMapping(conversation, {
      ...mapping,
      lastSyncedAt: Math.max(Number(mapping.lastSyncedAt) || 0, Number(syncedAt) || 0),
    });
  }

  async function syncConversationHistory(convId) {
    const conversation = deps.getConversation?.(convId);
    const mapping = conversation?.remoteChannels?.joyAnywhere;
    if (!conversation?.globalEntry || !mapping) return;
    const since = Number(mapping.lastSyncedAt) || 0;
    const messages = (conversation.messages || []).filter((message) => Number(message.ts) > since && !message.commandOnly);
    for (const message of messages) {
      const content = message.result || message.text || '';
      if (message.role === 'user' && message.source !== 'joyanywhere') {
        await report(convId, 'UserPromptSubmit', 'user', content);
      } else if (message.role === 'agent' && message.assistantKind) {
        await report(convId, 'Stop', 'assistant', content);
      }
      markSyncedThrough(convId, message.ts);
    }
  }

  function taskResult(payload) {
    if (payload?.result) return payload.result;
    if (payload?.reason) return payload.reason;
    const conversation = deps.getConversation?.(payload?.convId);
    const message = conversation?.messages?.find((item) => item.id === payload?.msgId);
    return message?.result || message?.text || payload?.status || '任务已结束';
  }

  async function handleTaskEvent(channel, payload) {
    if (!config.enabled || stopped || !payload?.convId) return;
    try {
      if (channel === 'task:start') {
        if (payload.originConvId && payload.remoteDeliveryId) {
          queue.transition(payload.remoteDeliveryId, DELIVERY_STATUS.PROCESSING, {
            targetConvId: payload.convId,
          });
        }
        await ensureSession(payload.convId);
        if (payload.source !== 'joyanywhere' || payload.originConvId) {
          await report(payload.convId, 'UserPromptSubmit', 'user', payload.message);
        }
        return;
      }
      if (channel === 'task:stage' && config.reportProgress) {
        const now = Date.now();
        if (now - (progressAt.get(payload.convId) || 0) < 1800) return;
        const content = payload.detail?.label || payload.detail?.text || '';
        if (!content) return;
        progressAt.set(payload.convId, now);
        await report(payload.convId, 'MessageDisplay', 'assistant', content);
        return;
      }
      if (channel === 'task:done') await report(payload.convId, 'Stop', 'assistant', taskResult(payload));
    } catch (eventError) {
      deps.audit?.('joyanywhere_report_error', { channel, convId: payload.convId, error: eventError.message });
      publishStatus(JOYANYWHERE_STATUS.OFFLINE, eventError.message);
    }
  }

  async function processRecord(record) {
    const targetConvId = record.targetConvId || record.convId;
    if (processingConversations.has(targetConvId)) return;
    processingConversations.add(targetConvId);
    queue.transition(record.clientMsgId, DELIVERY_STATUS.PROCESSING, { attempts: (record.attempts || 0) + 1 });
    try {
      const result = await deps.deliverMessage?.({
        convId: targetConvId,
        text: record.text,
        clientMsgId: record.clientMsgId,
        permissionPolicy: config.permissionPolicy,
        recoveryMode: record.recoveryMode || null,
        requestMessageId: record.requestMessageId || null,
      });
      if (result?.ok === false) throw new Error(result.error || '消息处理失败');
      queue.transition(record.clientMsgId, DELIVERY_STATUS.COMPLETED, { completedAt: Date.now(), error: '' });
    } catch (deliveryError) {
      const attempts = (queue.get(record.clientMsgId)?.attempts || 1);
      const terminal = attempts >= 3;
      queue.transition(
        record.clientMsgId,
        terminal ? DELIVERY_STATUS.RECOVERY_REQUIRED : DELIVERY_STATUS.RETRY_WAIT,
        { error: deliveryError.message, nextAttemptAt: terminal ? 0 : Date.now() + (attempts * 5000) },
      );
    } finally {
      processingConversations.delete(targetConvId);
    }
  }

  async function processPending() {
    for (const record of queue.pending()) {
      if (record.nextAttemptAt && record.nextAttemptAt > Date.now()) continue;
      await processRecord(record);
    }
  }

  function reconcileInterruptedDeliveries() {
    for (const record of queue.recoveryRequired?.() || []) {
      const recovery = deps.inspectDelivery?.(record) || {
        action: DELIVERY_RECOVERY_ACTION.MANUAL,
        reason: '缺少产品任务状态，无法安全恢复',
      };
      if (recovery.action === DELIVERY_RECOVERY_ACTION.COMPLETE) {
        queue.transition(record.clientMsgId, DELIVERY_STATUS.COMPLETED, {
          completedAt: Date.now(),
          resultMessageId: recovery.resultMessageId || null,
          error: '',
        });
        continue;
      }
      if (recovery.action === DELIVERY_RECOVERY_ACTION.REPLAY || recovery.action === DELIVERY_RECOVERY_ACTION.RESUME) {
        queue.transition(record.clientMsgId, DELIVERY_STATUS.PENDING, {
          recoveryMode: recovery.action,
          requestMessageId: recovery.requestMessageId || null,
          error: recovery.reason || '应用重启后恢复投递',
          nextAttemptAt: 0,
        });
        continue;
      }
      queue.transition(record.clientMsgId, DELIVERY_STATUS.RECOVERY_REQUIRED, {
        error: recovery.reason || '任务状态不确定，需要人工确认',
        nextAttemptAt: 0,
      });
    }
  }

  async function acceptInbound(rawMessage, fallbackSessionId) {
    const message = normalizeInboundMessage(rawMessage, fallbackSessionId);
    if (!message.ok) {
      if (message.serverId) await transport.ackMessage(message.serverId, ACK_STATUS.REJECTED, message.error, message.agentId);
      return;
    }
    const convId = sessions.get(message.sessionId);
    if (!convId) {
      await transport.ackMessage(message.serverId, ACK_STATUS.REJECTED, 'conversation-not-found', message.agentId);
      return;
    }
    const queued = queue.enqueue({ ...message, convId, receivedAt: Date.now() });
    await transport.ackMessage(
      message.serverId,
      queued.duplicate ? ACK_STATUS.DUPLICATE : ACK_STATUS.ACCEPTED,
      queued.duplicate ? 'duplicate' : 'persisted',
      message.agentId,
    );
    if (!queued.duplicate) await processRecord(queued.record);
  }

  async function poll() {
    if (polling || stopped || !config.enabled) return;
    polling = true;
    try {
      await processPending();
    } catch (pollError) {
      deps.audit?.('joyanywhere_queue_error', { error: pollError.message });
    } finally {
      polling = false;
    }
  }

  async function start() {
    config = normalizeConfig(deps.getConfig?.().joyAnywhere);
    runtime = runtimeInspector();
    if (!config.enabled) return publishStatus(JOYANYWHERE_STATUS.DISABLED, '');
    if (!runtime.bridgeAvailable) return publishStatus(JOYANYWHERE_STATUS.MISSING_RUNTIME, '未检测到 @jd/joyanywhere-hook 公共桥接 API');
    if (!runtime.config?.configured) return publishStatus(JOYANYWHERE_STATUS.MISSING_CONFIG, runtime.config?.error || '请先使用 JoyAnywhere CLI 完成配置');
    stopped = false;
    publishStatus(JOYANYWHERE_STATUS.CONNECTING, '');
    try {
      await transport.start(runtime.bridgeEntry);
      const restored = restoreMappings();
      await Promise.all(restored.map((mapping) => transport.connectSession?.(mapping.agentId, mapping.sessionId)));
      const globalConversationId = deps.globalConversationId?.();
      if (globalConversationId) await ensureConversation(globalConversationId);
      reconcileInterruptedDeliveries();
      await processPending();
      clearInterval(pollTimer);
      pollTimer = setInterval(poll, config.pollIntervalMs);
      pollTimer.unref?.();
      return publishStatus(restored.length ? JOYANYWHERE_STATUS.CONNECTING : JOYANYWHERE_STATUS.CONNECTED, '');
    } catch (startError) {
      stopped = true;
      await transport.stop();
      return publishStatus(JOYANYWHERE_STATUS.ERROR, startError.message);
    }
  }

  async function stop() {
    stopped = true;
    clearInterval(pollTimer);
    pollTimer = null;
    await transport.stop();
    return publishStatus(config.enabled ? JOYANYWHERE_STATUS.OFFLINE : JOYANYWHERE_STATUS.DISABLED, '');
  }

  async function refresh() {
    await stop();
    return start();
  }

  async function applyConfig(nextConfig) {
    config = normalizeConfig(nextConfig);
    return refresh();
  }

  async function endConversation(convId) {
    const entry = [...sessions.entries()].find(([, id]) => id === convId);
    if (!entry) return;
    const [sessionId] = entry;
    const conversation = deps.getConversation?.(convId);
    const agentId = conversation?.remoteChannels?.joyAnywhere?.agentId;
    sessions.delete(sessionId);
    publishStatus();
    if (stopped) return;
    try {
      if (agentId) await transport.disconnectSession?.(agentId);
      await transport.sessionEnd({ sessionId, reason: 'conversation_deleted', endedAt: Date.now() });
    } catch (endError) {
      deps.audit?.('joyanywhere_session_end_error', { convId, error: endError.message });
    }
  }

  return { acceptInbound, applyConfig, endConversation, ensureConversation, ensureSession, getStatus: status, handleTaskEvent, refresh, start, stop, syncConversationExchange, syncConversationHistory };
}

module.exports = { createJoyAnywhereBridge, engineAgentType, normalizeConfig, normalizeInboundMessage, publicRuntime };
