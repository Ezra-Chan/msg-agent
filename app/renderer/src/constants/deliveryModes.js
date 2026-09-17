export const DELIVERY_MODE = Object.freeze({
  QUEUE: 'queue',
  SUPPLEMENT: 'supplement',
  BATCH: 'batch',
});

export function isImmediateDeliveryMode(mode) {
  return mode === DELIVERY_MODE.SUPPLEMENT || mode === DELIVERY_MODE.BATCH;
}

export function deliveryModeForTaskStage(mode, taskStage) {
  return mode === DELIVERY_MODE.BATCH && taskStage === 'reviewing'
    ? DELIVERY_MODE.QUEUE
    : mode;
}
