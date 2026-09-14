import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Dropdown } from 'antd';
import { DeleteOutlined, EditOutlined, GlobalOutlined, MoreOutlined } from '@ant-design/icons';

const ESTIMATED_ITEM_WIDTH = 130;
const BAR_GAP = 6;

export default function BookmarkBar({ bookmarks, onNavigate, onEdit, onDelete }) {
  const stripRef = useRef(null);
  const [limit, setLimit] = useState(Number.MAX_SAFE_INTEGER);

  const measure = useCallback(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const capacity = Math.floor((strip.clientWidth + BAR_GAP) / (ESTIMATED_ITEM_WIDTH + BAR_GAP));
    setLimit(Number.isFinite(capacity) && capacity > 0 ? capacity : 0);
  }, []);

  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    if (stripRef.current) observer.observe(stripRef.current);
    return () => observer.disconnect();
  }, [measure]);

  useEffect(() => { measure(); }, [bookmarks.length, measure]);

  const visibleBookmarks = useMemo(() => bookmarks.slice(0, limit), [bookmarks, limit]);
  const hiddenBookmarks = useMemo(() => bookmarks.slice(visibleBookmarks.length), [bookmarks, visibleBookmarks.length]);

  const renderButton = (bookmark) => (
    <Dropdown
      key={bookmark.id}
      trigger={['contextMenu']}
      menu={{
        items: [
          { key: 'edit', icon: <EditOutlined />, label: '修改' },
          { key: 'delete', icon: <DeleteOutlined />, label: '删除', danger: true },
        ],
        onClick: ({ key }) => {
          if (key === 'edit') onEdit(bookmark);
          if (key === 'delete') onDelete(bookmark.id);
        },
      }}
    >
      <Button
        type="text"
        size="small"
        className="bookmark-item"
        icon={<GlobalOutlined />}
        title={bookmark.title}
        onClick={() => onNavigate(bookmark.url)}
      >
        <span className="bookmark-item-title">{bookmark.title}</span>
      </Button>
    </Dropdown>
  );

  return (
    <div className="workspace-bookmarks compact-bookmarks">
      <div ref={stripRef} className="bookmark-strip no-scrollbar">
        {visibleBookmarks.map(renderButton)}
      </div>
      {hiddenBookmarks.length > 0 && (
        <Dropdown
          trigger={['click', 'contextMenu']}
          menu={{
            items: hiddenBookmarks.map((bookmark) => ({
              key: bookmark.id,
              label: (
                <div className="bookmark-menu-item" onContextMenu={(event) => event.stopPropagation()}>
                  <GlobalOutlined />
                  <span title={`${bookmark.title}\n${bookmark.url}`}>{bookmark.title}</span>
                </div>
              ),
              children: [
                { key: `open:${bookmark.id}`, label: '打开' },
                { key: `edit:${bookmark.id}`, label: '修改' },
                { key: `delete:${bookmark.id}`, label: '删除', danger: true },
              ],
            })),
            onClick: ({ key }) => {
              const [action, id] = key.split(':');
              const bookmark = hiddenBookmarks.find((item) => item.id === id);
              if (!bookmark) return;
              if (action === 'open') onNavigate(bookmark.url);
              if (action === 'edit') onEdit(bookmark);
              if (action === 'delete') onDelete(id);
            },
          }}
        >
          <Button type="text" size="small" className="bookmark-overflow" aria-label="更多书签" icon={<MoreOutlined />} />
        </Dropdown>
      )}
    </div>
  );
}
