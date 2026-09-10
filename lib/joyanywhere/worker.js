'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const HEARTBEAT_INTERVAL_MS = 30000;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30000;

let api = null;
let WebSocket = null;
let serverUrl = '';
let token = '';
const connections = new Map();

function serializeError(error) {
  return { message: error?.message || String(error), code: error?.code || '' };
}

function sendEvent(event, payload) {
  process.send?.({ event, payload });
}

function readConfig() {
  const configPath = path.join(os.homedir(), '.joyanywhere', 'config.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const base = String(config.wsUrl || '').trim()
    || `${String(config.server || 'http://localhost:8088').replace(/^http/, 'ws').replace(/\/$/, '')}/ws/daemon`;
  return { serverUrl: base.replace(/\/$/, ''), token: String(config.token || '').trim() };
}

function connectionCount() {
  return [...connections.values()].filter((connection) => connection.connected).length;
}

function publishConnection(connection, status, error = '') {
  sendEvent('connection', {
    agentId: connection.agentId,
    sessionId: connection.sessionId,
    status,
    error,
    connectedCount: connectionCount(),
  });
}

function clearConnectionTimers(connection) {
  if (connection.heartbeatTimer) clearInterval(connection.heartbeatTimer);
  if (connection.reconnectTimer) clearTimeout(connection.reconnectTimer);
  connection.heartbeatTimer = null;
  connection.reconnectTimer = null;
}

function sendFrame(connection, frame) {
  if (connection.ws?.readyState !== WebSocket.OPEN) return false;
  connection.ws.send(JSON.stringify(frame));
  return true;
}

function scheduleReconnect(connection) {
  if (connection.closed || connection.reconnectTimer) return;
  const delay = Math.min(RECONNECT_BASE_MS * (2 ** connection.reconnectAttempts), RECONNECT_MAX_MS);
  connection.reconnectAttempts += 1;
  connection.reconnectTimer = setTimeout(() => {
    connection.reconnectTimer = null;
    openConnection(connection);
  }, delay);
  connection.reconnectTimer.unref?.();
}

function handleFrame(connection, raw) {
  let frame;
  try {
    frame = JSON.parse(String(raw));
  } catch (_) {
    return;
  }
  if (frame.type === 'deliver') {
    sendEvent('deliver', { ...frame, agentId: connection.agentId });
  } else if (frame.type === 'connected') {
    publishConnection(connection, 'connected');
  }
}

function openConnection(connection) {
  if (connection.closed) return;
  const url = `${serverUrl}/${encodeURIComponent(connection.agentId)}`;
  const ws = new WebSocket(url, token ? { headers: { 'X-Device-Token': token } } : undefined);
  connection.ws = ws;
  connection.connected = false;
  publishConnection(connection, 'connecting');

  ws.on('open', () => {
    connection.connected = true;
    connection.reconnectAttempts = 0;
    clearConnectionTimers(connection);
    connection.heartbeatTimer = setInterval(() => {
      sendFrame(connection, { type: 'ping', ts: Date.now() });
    }, HEARTBEAT_INTERVAL_MS);
    connection.heartbeatTimer.unref?.();
  });
  ws.on('message', (data) => handleFrame(connection, data));
  ws.on('close', (code, reason) => {
    connection.connected = false;
    if (connection.heartbeatTimer) clearInterval(connection.heartbeatTimer);
    connection.heartbeatTimer = null;
    if (!connection.closed) {
      publishConnection(connection, 'offline', `WebSocket 已断开（${code}${reason ? `：${String(reason)}` : ''}）`);
      scheduleReconnect(connection);
    }
  });
  ws.on('error', (error) => {
    publishConnection(connection, 'offline', error.message || String(error));
  });
}

function connectSession({ agentId, sessionId }) {
  if (!agentId || !sessionId) throw new Error('JoyAnywhere WebSocket 缺少 agentId 或 sessionId');
  const existing = connections.get(agentId);
  if (existing) {
    existing.sessionId = sessionId;
    if (existing.ws?.readyState === WebSocket.OPEN || existing.ws?.readyState === WebSocket.CONNECTING) return;
    existing.closed = false;
    openConnection(existing);
    return;
  }
  const connection = {
    agentId,
    sessionId,
    ws: null,
    connected: false,
    closed: false,
    reconnectAttempts: 0,
    heartbeatTimer: null,
    reconnectTimer: null,
  };
  connections.set(agentId, connection);
  openConnection(connection);
}

function disconnectSession(agentId) {
  const connection = connections.get(agentId);
  if (!connection) return;
  connection.closed = true;
  clearConnectionTimers(connection);
  try { connection.ws?.close(); } catch (_) {}
  connections.delete(agentId);
}

function sendAck(frame) {
  const connection = connections.get(frame.agentId)
    || [...connections.values()].find((item) => item.connected && item.sessionId === frame.sessionId)
    || [...connections.values()].find((item) => item.connected);
  const { agentId, ...ack } = frame;
  if (!connection || !sendFrame(connection, { type: 'ack', ...ack })) {
    throw new Error('JoyAnywhere WebSocket 未连接，无法发送回执');
  }
}

function closeAll() {
  for (const agentId of [...connections.keys()]) disconnectSession(agentId);
}

process.on('message', async (request) => {
  if (!request || !request.id) return;
  try {
    if (request.method === 'init') {
      delete require.cache[require.resolve(request.entry)];
      api = require(request.entry);
      const required = ['sessionStart', 'reportMessage', 'sessionEnd'];
      const missing = required.filter((name) => typeof api[name] !== 'function');
      if (missing.length) throw new Error(`JoyAnywhere 公共 API 缺失：${missing.join('、')}`);
      const config = readConfig();
      serverUrl = config.serverUrl;
      token = config.token;
      const wsEntry = require.resolve('ws', { paths: [path.dirname(request.entry)] });
      WebSocket = require(wsEntry);
      process.send?.({ id: request.id, ok: true, result: { deviceId: api.DEVICE_ID || '' } });
      return;
    }
    if (!api) throw new Error('JoyAnywhere 传输尚未初始化');
    if (request.method === 'connectSession') {
      connectSession(request.args?.[0] || {});
      process.send?.({ id: request.id, ok: true, result: true });
      return;
    }
    if (request.method === 'disconnectSession') {
      disconnectSession(request.args?.[0]);
      process.send?.({ id: request.id, ok: true, result: true });
      return;
    }
    if (request.method === 'sendAck') {
      sendAck(request.args?.[0] || {});
      process.send?.({ id: request.id, ok: true, result: true });
      return;
    }
    const fn = api[request.method];
    if (typeof fn !== 'function') throw new Error(`不支持的 JoyAnywhere 调用：${request.method}`);
    const result = await fn(...(request.args || []));
    process.send?.({ id: request.id, ok: true, result });
  } catch (error) {
    process.send?.({ id: request.id, ok: false, error: serializeError(error) });
  }
});

process.on('disconnect', closeAll);
process.on('SIGTERM', () => {
  closeAll();
  process.exit(0);
});
