'use strict';

const path = require('path');
const { fork } = require('child_process');
const { EventEmitter } = require('events');

class JoyAnywhereTransport extends EventEmitter {
  constructor(options = {}) {
    super();
    this.workerPath = options.workerPath || path.join(__dirname, 'worker.js');
    this.timeoutMs = options.timeoutMs || 15000;
    this.child = null;
    this.sequence = 0;
    this.pending = new Map();
    this.deviceId = '';
  }

  async start(entry) {
    await this.stop();
    this.child = fork(this.workerPath, [], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    this.child.on('message', (message) => this.handleMessage(message));
    this.child.once('exit', () => this.handleExit());
    const result = await this.invoke('init', [], { entry });
    this.deviceId = result.deviceId || '';
    return result;
  }

  handleMessage(message) {
    if (message?.event) {
      this.emit(message.event, message.payload);
      return;
    }
    const request = this.pending.get(message?.id);
    if (!request) return;
    this.pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.ok) request.resolve(message.result);
    else request.reject(Object.assign(new Error(message.error?.message || 'JoyAnywhere 调用失败'), { code: message.error?.code || '' }));
  }

  handleExit() {
    const error = new Error('JoyAnywhere 传输进程已退出');
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
    this.child = null;
    this.emit('connection', { status: 'offline', error: error.message, connectedCount: 0 });
  }

  invoke(method, args = [], extra = {}) {
    if (!this.child?.connected) return Promise.reject(new Error('JoyAnywhere 传输未运行'));
    const id = `joy-${Date.now()}-${++this.sequence}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`JoyAnywhere ${method} 调用超时`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.send({ id, method, args, ...extra });
    });
  }

  sessionStart(payload) { return this.invoke('sessionStart', [payload]); }
  reportMessage(payload) { return this.invoke('reportMessage', [payload]); }
  connectSession(agentId, sessionId) { return this.invoke('connectSession', [{ agentId, sessionId }]); }
  disconnectSession(agentId) { return this.invoke('disconnectSession', [agentId]); }
  ackMessage(clientMsgId, status, reason = '', agentId = '') {
    return this.invoke('sendAck', [{ clientMsgId, status, reason, agentId, ts: Date.now() }]);
  }
  sessionEnd(sessionId) { return this.invoke('sessionEnd', [sessionId]); }

  async stop() {
    if (!this.child) return;
    const child = this.child;
    child.removeAllListeners('exit');
    if (child.connected) child.disconnect();
    child.kill();
    this.handleExit();
  }
}

module.exports = { JoyAnywhereTransport };
