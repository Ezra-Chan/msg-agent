let queueSequence = 0;

export function preparePendingQueueItem(item) {
  const sending = item.sending === true;
  return {
    ...item,
    id: item.id || `queue-${Date.now()}-${++queueSequence}`,
    sending,
    deliveryStarted: item.deliveryStarted === true || sending,
  };
}

export function setPendingQueueItemSending(items, itemId, sending) {
  return items.map((item) => item.id === itemId
    ? { ...item, sending, deliveryStarted: item.deliveryStarted === true || sending }
    : item);
}

export function isPendingQueueItemDeliverable(item) {
  return Boolean(item && !item.sending && !item.sendError);
}

export function findDeliverableImmediateQueueItem(items, isImmediateDeliveryMode) {
  const item = items.find((queued) => isImmediateDeliveryMode(queued.deliveryMode));
  return isPendingQueueItemDeliverable(item) ? item : null;
}

export function queueUnsentImmediateItems(items, isImmediateDeliveryMode, queueMode) {
  return items.map((item) => {
    if (item.sending || item.deliveryStarted || item.sendError || !isImmediateDeliveryMode(item.deliveryMode)) return item;
    return { ...item, deliveryMode: queueMode };
  });
}

export function hasPendingQueueItemDeliveryStarted(item) {
  return item?.deliveryStarted === true || item?.sending === true;
}
