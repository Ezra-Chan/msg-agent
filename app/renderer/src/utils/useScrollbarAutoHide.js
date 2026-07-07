import { useEffect } from 'react';

// 滚动条仅在滚动时显示：监听捕获阶段的 scroll 事件，给正在滚动的元素加 .is-scrolling，
// 停止滚动 800ms 后移除。事件委托到 document，覆盖所有滚动容器(含动态出现的)。
export function useScrollbarAutoHide() {
  useEffect(() => {
    const timers = new WeakMap();
    const onScroll = (e) => {
      const el = e.target;
      if (!el || el.nodeType !== 1) return;
      el.classList.add('is-scrolling');
      const prev = timers.get(el);
      if (prev) clearTimeout(prev);
      timers.set(el, setTimeout(() => el.classList.remove('is-scrolling'), 800));
    };
    // 捕获阶段才能收到内部滚动容器的 scroll(scroll 不冒泡)
    document.addEventListener('scroll', onScroll, true);
    return () => document.removeEventListener('scroll', onScroll, true);
  }, []);
}
