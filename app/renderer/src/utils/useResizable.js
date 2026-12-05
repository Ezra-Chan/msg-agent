import { useCallback, useRef, useState } from 'react';

// 可拖拽改宽的通用 hook(复刻原 renderer.js setupResizers 行为)。
// 关键：拖拽过程中直接改 DOM 宽度(不走 React state)，避免每帧重渲染整个应用导致卡顿；
// 只在松手时把最终宽度同步回 state + localStorage。
// 返回 { width, dragging, handleProps, panelRef }：
//   width 作为受控初值/松手后值绑到面板；panelRef 绑到面板 DOM(拖拽时直接改它)。
// dir=1 往右拖变宽(左侧栏)；dir=-1 往左拖变宽(右侧栏)。
export function useResizable({ storageKey, defaultWidth, min, max, maxRatio, lockWidth = true, dir = 1 }) {
  const [width, setWidth] = useState(() => {
    const saved = parseInt(localStorage.getItem(storageKey), 10);
    return saved && saved >= min && (max == null || saved <= max) ? saved : defaultWidth;
  });
  const [dragging, setDragging] = useState(false);
  const panelRef = useRef(null);
  const stateRef = useRef({ startX: 0, startW: 0, lastW: width });

  const onMouseDown = useCallback((e) => {
    e.preventDefault();
    const startW = panelRef.current ? panelRef.current.offsetWidth : width;
    const parentWidth = panelRef.current?.parentElement?.clientWidth || 0;
    const resolvedMax = maxRatio && parentWidth > 0 ? parentWidth * maxRatio : max;
    stateRef.current = { startX: e.clientX, startW, lastW: startW };
    setDragging(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    // antd Sider 默认 transition:all .2s，拖拽时会导致宽度缓动追不上鼠标(卡顿/不跟手)，拖拽期间禁用
    if (panelRef.current) panelRef.current.style.transition = 'none';

    const onMove = (ev) => {
      const { startX, startW: sw } = stateRef.current;
      let w = sw + (ev.clientX - startX) * dir;
      w = Math.round(Math.max(min, Math.min(resolvedMax ?? Number.POSITIVE_INFINITY, w)));
      stateRef.current.lastW = w;
      // 直接改 DOM，跟手且零重渲染
      if (panelRef.current) {
        panelRef.current.style.width = w + 'px';
        if (lockWidth) {
          panelRef.current.style.minWidth = w + 'px';
          panelRef.current.style.maxWidth = w + 'px';
        }
        panelRef.current.style.flex = `0 0 ${w}px`;
      }
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (panelRef.current) panelRef.current.style.transition = '';
      setDragging(false);
      const w = stateRef.current.lastW;
      localStorage.setItem(storageKey, String(w));
      setWidth(w);   // 松手才同步回 React，只渲染一次
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [dir, lockWidth, max, maxRatio, min, storageKey, width]);

  const setWidthValue = useCallback((next) => {
    const bounded = Math.round(Math.max(min, Math.min(max ?? Number.POSITIVE_INFINITY, next)));
    stateRef.current.lastW = bounded;
    localStorage.setItem(storageKey, String(bounded));
    setWidth(bounded);
  }, [max, min, storageKey]);

  return { width, dragging, handleProps: { onMouseDown }, panelRef, setWidth: setWidthValue };
}

export function useResizableHeight({ storageKey, defaultHeight, min, max, maxRatio, dir = -1 }) {
  const [height, setHeight] = useState(() => {
    const saved = parseInt(localStorage.getItem(storageKey), 10);
    return saved && saved >= min && (max == null || saved <= max) ? saved : defaultHeight;
  });
  const [dragging, setDragging] = useState(false);
  const panelRef = useRef(null);
  const stateRef = useRef({ startY: 0, startH: 0, lastH: height });

  const onMouseDown = useCallback((event) => {
    event.preventDefault();
    const startH = panelRef.current ? panelRef.current.offsetHeight : height;
    const parentHeight = panelRef.current?.parentElement?.clientHeight || 0;
    const resolvedMax = maxRatio && parentHeight > 0 ? parentHeight * maxRatio : max;
    stateRef.current = { startY: event.clientY, startH, lastH: startH };
    setDragging(true);
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';

    const onMove = (moveEvent) => {
      const { startY, startH: initialHeight } = stateRef.current;
      let nextHeight = initialHeight + (moveEvent.clientY - startY) * dir;
      nextHeight = Math.max(min, Math.min(resolvedMax ?? Number.POSITIVE_INFINITY, nextHeight));
      stateRef.current.lastH = nextHeight;
      if (panelRef.current) {
        panelRef.current.style.height = `${nextHeight}px`;
        panelRef.current.style.flex = `0 0 ${nextHeight}px`;
      }
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      setDragging(false);
      const nextHeight = stateRef.current.lastH;
      localStorage.setItem(storageKey, String(nextHeight));
      setHeight(nextHeight);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [dir, height, max, maxRatio, min, storageKey]);

  return { height, dragging, handleProps: { onMouseDown }, panelRef };
}
