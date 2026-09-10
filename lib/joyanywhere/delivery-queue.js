'use strict';

const fs = require('fs');
const path = require('path');
const { dataPath } = require('../paths');
const { DELIVERY_STATUS } = require('./constants');

class DeliveryQueue {
  constructor(filePath = dataPath('joyanywhere/deliveries.jsonl')) {
    this.filePath = filePath;
    this.records = new Map();
    this.load();
  }

  load() {
    this.records.clear();
    if (!fs.existsSync(this.filePath)) return;
    const lines = fs.readFileSync(this.filePath, 'utf8').split('\n').filter(Boolean);
    for (const line of lines) {
      try {
        const record = JSON.parse(line);
        if (record?.clientMsgId) this.records.set(record.clientMsgId, record);
      } catch (_) {}
    }
    for (const record of this.records.values()) {
      if (record.status === DELIVERY_STATUS.PROCESSING) {
        record.status = DELIVERY_STATUS.RECOVERY_REQUIRED;
        record.updatedAt = Date.now();
        this.append(record);
      }
    }
  }

  append(record) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const descriptor = fs.openSync(this.filePath, 'a');
    try {
      fs.writeSync(descriptor, `${JSON.stringify(record)}\n`);
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
  }

  enqueue(input) {
    const existing = this.records.get(input.clientMsgId);
    if (existing) return { duplicate: true, record: existing };
    const now = Date.now();
    const record = { ...input, status: DELIVERY_STATUS.PENDING, attempts: 0, createdAt: now, updatedAt: now };
    this.records.set(record.clientMsgId, record);
    this.append(record);
    return { duplicate: false, record };
  }

  transition(clientMsgId, status, patch = {}) {
    const current = this.records.get(clientMsgId);
    if (!current) return null;
    const record = { ...current, ...patch, status, updatedAt: Date.now() };
    this.records.set(clientMsgId, record);
    this.append(record);
    return record;
  }

  pending() {
    return [...this.records.values()].filter((record) => (
      record.status === DELIVERY_STATUS.PENDING || record.status === DELIVERY_STATUS.RETRY_WAIT
    ));
  }

  recoveryRequired() {
    return [...this.records.values()].filter((record) => record.status === DELIVERY_STATUS.RECOVERY_REQUIRED);
  }

  get(clientMsgId) {
    return this.records.get(clientMsgId) || null;
  }
}

module.exports = { DeliveryQueue };
