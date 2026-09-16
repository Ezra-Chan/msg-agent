'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_CONVERSATIONS = 500;
const MAX_ITEMS_PER_CONVERSATION = 500;

function normalizeQueue(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const result = {};
  for (const [convId, items] of Object.entries(input).slice(0, MAX_CONVERSATIONS)) {
    if (!convId || !Array.isArray(items)) continue;
    const usedIds = new Set();
    const restoredAt = Date.now();
    const normalized = items.slice(0, MAX_ITEMS_PER_CONVERSATION).flatMap((item, index) => {
      if (!item || typeof item !== 'object' || !String(item.message || '').trim()) return [];
      let id = String(item.id || '');
      let suffix = index + 1;
      while (!id || usedIds.has(id)) id = `restored-${restoredAt}-${suffix++}`;
      usedIds.add(id);
      const persistedItem = { ...item };
      delete persistedItem.deliveryStarted;
      return [{
        ...persistedItem,
        id,
        message: String(item.message),
        attachments: Array.isArray(item.attachments) ? item.attachments : [],
        sending: false,
      }];
    });
    if (normalized.length) result[String(convId)] = normalized;
  }
  return result;
}

function queueItemAccepted(item, messages) {
  const userMessages = (Array.isArray(messages) ? messages : []).filter((message) => message.role === 'user');
  if (item.id && userMessages.some((message) => message.pendingQueueId === item.id)) return true;
  const match = /^queue-(\d+)-/.exec(String(item.id || ''));
  if (!match) return false;
  const enqueuedAt = Number(match[1]);
  return userMessages.some((message) => {
    const messageTime = typeof message.ts === 'number' ? message.ts : Date.parse(message.ts);
    return message.text === item.message && Number.isFinite(messageTime) && messageTime >= enqueuedAt;
  });
}

function reconcileQueue(input, getConversation) {
  const queue = normalizeQueue(input);
  const result = {};
  for (const [convId, items] of Object.entries(queue)) {
    const messages = getConversation(convId)?.messages || [];
    const pending = items.filter((item) => !queueItemAccepted(item, messages));
    if (pending.length) result[convId] = pending;
  }
  return result;
}

class PendingMessageQueue {
  constructor(file) {
    this.file = file;
  }

  load() {
    try {
      if (!fs.existsSync(this.file)) return {};
      return normalizeQueue(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch (_) {
      return {};
    }
  }

  save(queue) {
    const normalized = normalizeQueue(queue);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    const descriptor = fs.openSync(temporary, 'w', 0o600);
    try {
      fs.writeFileSync(descriptor, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    fs.renameSync(temporary, this.file);
    try {
      const directory = fs.openSync(path.dirname(this.file), 'r');
      try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
    } catch (_) {}
    return normalized;
  }
}

module.exports = { PendingMessageQueue, normalizeQueue, queueItemAccepted, reconcileQueue };
