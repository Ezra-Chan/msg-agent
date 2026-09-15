let queueSequence = 0;

export function preparePendingQueueItem(item) {
  return {
    ...item,
    id: item.id || `queue-${Date.now()}-${++queueSequence}`,
    sending: item.sending === true,
  };
}

export function setPendingQueueItemSending(items, itemId, sending) {
  return items.map((item) => item.id === itemId ? { ...item, sending } : item);
}
