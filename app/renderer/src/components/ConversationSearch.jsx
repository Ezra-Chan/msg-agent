import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Input, Tooltip } from 'antd';
import { CloseOutlined, DownOutlined, SearchOutlined, UpOutlined } from '@ant-design/icons';
import {
  CONVERSATION_SEARCH_ACTIVE_HIGHLIGHT,
  CONVERSATION_SEARCH_HIGHLIGHT,
  MAX_CONVERSATION_SEARCH_MATCHES,
  findMatchRanges,
  formatMatchProgress,
  nextMatchIndex,
  normalizeSearchQuery,
} from '../utils/conversationSearch.mjs';

const MESSAGE_SELECTOR = '[data-conversation-message]';
const IGNORE_SELECTOR = '[data-conversation-search-ignore]';
const NO_TEXT_SELECTOR = 'script,style,noscript,textarea,input,select';
const HIGHLIGHT_API = typeof CSS !== 'undefined' && Boolean(CSS.highlights) && typeof Highlight === 'function';

function collectRanges(root, query) {
  const needle = normalizeSearchQuery(query);
  if (!root || !needle) return [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent || !parent.closest(MESSAGE_SELECTOR) || parent.closest(IGNORE_SELECTOR)) return NodeFilter.FILTER_REJECT;
      if (parent.closest(NO_TEXT_SELECTOR)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const ranges = [];
  let node = walker.nextNode();
  while (node && ranges.length < MAX_CONVERSATION_SEARCH_MATCHES) {
    const remaining = MAX_CONVERSATION_SEARCH_MATCHES - ranges.length;
    for (const { start, end } of findMatchRanges(node.nodeValue, needle, { limit: remaining })) {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      ranges.push(range);
    }
    node = walker.nextNode();
  }
  return ranges;
}

function clearHighlights() {
  if (!HIGHLIGHT_API) return;
  CSS.highlights.delete(CONVERSATION_SEARCH_HIGHLIGHT);
  CSS.highlights.delete(CONVERSATION_SEARCH_ACTIVE_HIGHLIGHT);
}

function applyHighlights(ranges, index) {
  if (!HIGHLIGHT_API) {
    // 老内核没有 CSS Custom Highlight API 时，至少把当前命中选中，保证能看到位置。
    const range = ranges[index];
    if (range) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    return;
  }
  if (ranges.length) CSS.highlights.set(CONVERSATION_SEARCH_HIGHLIGHT, new Highlight(...ranges));
  else CSS.highlights.delete(CONVERSATION_SEARCH_HIGHLIGHT);
  if (ranges[index]) CSS.highlights.set(CONVERSATION_SEARCH_ACTIVE_HIGHLIGHT, new Highlight(ranges[index]));
  else CSS.highlights.delete(CONVERSATION_SEARCH_ACTIVE_HIGHLIGHT);
}

function scrollRangeIntoView(container, range) {
  if (!container || !range) return;
  const rect = range.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  // 命中在折叠区域里时拿不到尺寸，退回到整条消息定位。
  if (!rect.width && !rect.height) {
    range.startContainer.parentElement?.closest(MESSAGE_SELECTOR)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    return;
  }
  if (rect.top >= containerRect.top + 8 && rect.bottom <= containerRect.bottom - 8) return;
  const delta = rect.top - containerRect.top - container.clientHeight / 2 + rect.height / 2;
  container.scrollTo({ top: Math.max(0, container.scrollTop + delta), behavior: 'smooth' });
}

export default function ConversationSearch({ containerRef, initialQuery = '', onClose }) {
  const [query, setQuery] = useState(() => normalizeSearchQuery(initialQuery));
  const [total, setTotal] = useState(0);
  const [current, setCurrent] = useState(0);
  const inputRef = useRef(null);
  const rangesRef = useRef([]);
  const currentRef = useRef(0);
  const previousFocusRef = useRef(null);

  const refresh = useCallback(({ reset = false, scroll = false } = {}) => {
    const ranges = collectRanges(containerRef.current, query);
    rangesRef.current = ranges;
    const next = reset ? 0 : Math.min(currentRef.current, Math.max(0, ranges.length - 1));
    currentRef.current = next;
    setTotal(ranges.length);
    setCurrent(next);
    applyHighlights(ranges, next);
    if (scroll && ranges[next]) scrollRangeIntoView(containerRef.current, ranges[next]);
  }, [containerRef, query]);

  useEffect(() => {
    previousFocusRef.current = document.activeElement;
    const timer = requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      cancelAnimationFrame(timer);
      clearHighlights();
      const previous = previousFocusRef.current;
      if (previous && previous !== document.body && previous.isConnected) previous.focus?.();
    };
  }, []);

  // 输入变化后重建命中；重建期间保留当前序号，避免流式输出把用户位置顶掉。
  useEffect(() => {
    const timer = setTimeout(() => refresh({ reset: true, scroll: true }), 120);
    return () => clearTimeout(timer);
  }, [refresh]);

  // 任务在跑时消息会持续追加/改写（流式文本），命中区间要跟着更新。
  useEffect(() => {
    const root = containerRef.current;
    if (!root || typeof MutationObserver === 'undefined') return undefined;
    let timer = null;
    const observer = new MutationObserver(() => {
      if (!normalizeSearchQuery(query)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => refresh({ reset: false }), 160);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [containerRef, query, refresh]);

  const move = useCallback((delta) => {
    const ranges = rangesRef.current;
    if (!ranges.length) return;
    const next = nextMatchIndex(currentRef.current, ranges.length, delta);
    currentRef.current = next;
    setCurrent(next);
    applyHighlights(ranges, next);
    scrollRangeIntoView(containerRef.current, ranges[next]);
  }, [containerRef]);

  const handleKeyDown = (event) => {
    if (event.nativeEvent?.isComposing || event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      move(event.shiftKey ? -1 : 1);
    }
  };

  const trimmed = normalizeSearchQuery(query);
  return (
    <div className="conversation-search-bar" data-conversation-search-ignore role="search" aria-label="搜索当前会话">
      <SearchOutlined className="conversation-search-bar__icon" />
      <Input
        ref={inputRef}
        variant="borderless"
        size="small"
        allowClear
        value={query}
        placeholder="在当前会话中搜索"
        className="conversation-search-bar__input"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      <span className={`conversation-search-bar__count${trimmed && !total ? ' is-empty' : ''}`} aria-live="polite">
        {trimmed ? (total ? formatMatchProgress(current, total) : '无结果') : ''}
      </span>
      <Tooltip title="上一个（Shift+Enter）">
        <Button type="text" size="small" icon={<UpOutlined />} disabled={!total} onClick={() => move(-1)} aria-label="上一个命中" />
      </Tooltip>
      <Tooltip title="下一个（Enter）">
        <Button type="text" size="small" icon={<DownOutlined />} disabled={!total} onClick={() => move(1)} aria-label="下一个命中" />
      </Tooltip>
      <Tooltip title="关闭（Esc）">
        <Button type="text" size="small" icon={<CloseOutlined />} onClick={onClose} aria-label="关闭会话搜索" />
      </Tooltip>
    </div>
  );
}
