const BLOCKING_OVERLAY_SELECTOR = [
  '.ant-modal-wrap',
  '.ant-drawer-content-wrapper',
  '.ant-image-preview-wrap',
].join(',');

export function hasVisibleBrowserOverlay(root = document) {
  return [...root.querySelectorAll(BLOCKING_OVERLAY_SELECTOR)]
    .some((element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden');
}
