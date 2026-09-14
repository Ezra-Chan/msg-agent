import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from 'antd';
import { FolderOutlined, GlobalOutlined, MoreOutlined } from '@ant-design/icons';
import { bookmarkTree } from '../utils/bookmarkTree.mjs';

const MORE_BOOKMARKS = 'more-bookmarks';

function nativeMenuItems(nodes) {
  return nodes.map((node) => node.isLeaf ? {
    title: node.title,
    action: 'open',
    id: node.bookmark.id,
  } : {
    title: node.title,
    children: nativeMenuItems(node.children),
  });
}

export default function BookmarkBar({ bookmarks, onNavigate, onEdit, onDelete }) {
  const roots = useMemo(() => bookmarkTree(bookmarks), [bookmarks]);
  const toolbarRoots = roots.length === 1 && !roots[0].isLeaf ? roots[0].children : roots;
  const stripRef = useRef(null);
  const itemRefs = useRef(new Map());
  const moreRef = useRef(null);
  const [visibleCount, setVisibleCount] = useState(toolbarRoots.length);
  const [openMenu, setOpenMenu] = useState(null);

  const measure = useCallback(() => {
    const strip = stripRef.current;
    const more = moreRef.current;
    if (!strip || !more) return;

    const itemWidths = toolbarRoots.map((node) => itemRefs.current.get(node.key)?.offsetWidth || 0);
    if (itemWidths.some((width) => width === 0)) return;

    const gap = Number.parseFloat(window.getComputedStyle(strip).columnGap) || 0;
    const fullWidth = itemWidths.reduce((total, width) => total + width, 0)
      + Math.max(0, itemWidths.length - 1) * gap;

    if (fullWidth <= strip.clientWidth) {
      setVisibleCount(toolbarRoots.length);
      return;
    }

    let occupiedWidth = more.offsetWidth;
    let nextVisibleCount = 0;
    for (const width of itemWidths) {
      if (occupiedWidth + gap + width > strip.clientWidth) break;
      occupiedWidth += gap + width;
      nextVisibleCount += 1;
    }
    setVisibleCount(nextVisibleCount);
  }, [toolbarRoots]);

  useLayoutEffect(() => {
    const observer = new ResizeObserver(measure);
    if (stripRef.current) observer.observe(stripRef.current);
    if (moreRef.current) observer.observe(moreRef.current);
    itemRefs.current.forEach((element) => observer.observe(element));
    measure();
    return () => observer.disconnect();
  }, [measure]);

  useEffect(() => window.agent.browser.onBookmarkMenuAction(({ action, id }) => {
    const bookmark = bookmarks.find((item) => String(item.id) === String(id));
    if (!bookmark) return;
    if (action === 'open') onNavigate(bookmark.url);
    if (action === 'edit') onEdit(bookmark);
    if (action === 'delete') onDelete(bookmark.id);
  }), [bookmarks, onDelete, onEdit, onNavigate]);

  const showMenu = async (event, key, items) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setOpenMenu(key);
    await window.agent.browser.showBookmarkMenu({
      x: rect.left,
      y: rect.bottom,
      items,
    });
    setOpenMenu((current) => current === key ? null : current);
  };

  const showFolderMenu = (event, node) => showMenu(event, node.key, nativeMenuItems(node.children));
  const showBookmarkContextMenu = (event, bookmark) => {
    event.preventDefault();
    return showMenu(event, `bookmark:${bookmark.id}`, [
      { title: '修改', action: 'edit', id: bookmark.id },
      { title: '删除', action: 'delete', id: bookmark.id },
    ]);
  };

  const overflowRoots = toolbarRoots.slice(visibleCount);

  const renderToolbarNode = (node, index) => (
    <span
      key={node.key}
      ref={(element) => {
        if (element) itemRefs.current.set(node.key, element);
        else itemRefs.current.delete(node.key);
      }}
      className={`bookmark-toolbar-item${index >= visibleCount ? ' is-overflow' : ''}`}
    >
      <Button
        type={openMenu === node.key ? 'primary' : 'text'}
        size="small"
        icon={node.isLeaf ? <GlobalOutlined /> : <FolderOutlined />}
        title={node.url || node.title}
        onClick={(event) => node.isLeaf ? onNavigate(node.url) : showFolderMenu(event, node)}
        onContextMenu={node.isLeaf ? (event) => showBookmarkContextMenu(event, node.bookmark) : undefined}
      >
        {node.title}
      </Button>
    </span>
  );

  return (
    <div className="bookmark-area">
      <div className="workspace-bookmarks">
        <div className="bookmark-strip" ref={stripRef}>
          {toolbarRoots.map(renderToolbarNode)}
          <span
            ref={moreRef}
            className={`bookmark-toolbar-more${overflowRoots.length ? '' : ' is-measuring'}`}
          >
            <Button
              type={openMenu === MORE_BOOKMARKS ? 'primary' : 'text'}
              size="small"
              icon={<MoreOutlined />}
              onClick={(event) => showMenu(event, MORE_BOOKMARKS, nativeMenuItems(overflowRoots))}
            >
              更多
            </Button>
          </span>
        </div>
      </div>
    </div>
  );
}
