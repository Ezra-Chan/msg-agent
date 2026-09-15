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

export function hasPendingQueueItemDeliveryStarted(item) {
  return item?.deliveryStarted === true || item?.sending === true;
}
