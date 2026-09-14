import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Cascader, Dropdown } from 'antd';
import {
  DeleteOutlined,
  EditOutlined,
  FolderOutlined,
  GlobalOutlined,
  MoreOutlined,
} from '@ant-design/icons';
import { bookmarkTree } from '../utils/bookmarkTree.mjs';

const MORE_BOOKMARKS = 'more-bookmarks';
const CASCADER_FIELD_NAMES = { label: 'title', value: 'key', children: 'children' };

export default function BookmarkBar({ bookmarks, onNavigate, onEdit, onDelete }) {
  const roots = useMemo(() => bookmarkTree(bookmarks), [bookmarks]);
  const toolbarRoots = roots.length === 1 && !roots[0].isLeaf ? roots[0].children : roots;
  const stripRef = useRef(null);
  const itemRefs = useRef(new Map());
  const moreRef = useRef(null);
  const [visibleCount, setVisibleCount] = useState(toolbarRoots.length);
  const [openCascader, setOpenCascader] = useState(null);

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

  const overflowRoots = toolbarRoots.slice(visibleCount);

  const navigate = (url) => {
    setOpenCascader(null);
    onNavigate(url);
  };

  const bookmarkMenu = (bookmark) => ({
    items: [
      { key: 'edit', icon: <EditOutlined />, label: '修改' },
      { key: 'delete', icon: <DeleteOutlined />, label: '删除', danger: true },
    ],
    onClick: ({ key, domEvent }) => {
      domEvent?.stopPropagation();
      if (key === 'edit') onEdit(bookmark);
      if (key === 'delete') onDelete(bookmark.id);
    },
  });

  const renderOption = (node) => node.isLeaf ? (
    <Dropdown trigger={['contextMenu']} menu={bookmarkMenu(node.bookmark)}>
      <span className="bookmark-cascader-option" title={`${node.title}\n${node.url}`}>
        <GlobalOutlined />
        <span>{node.title}</span>
      </span>
    </Dropdown>
  ) : (
    <span className="bookmark-cascader-option" title={node.title}>
      <FolderOutlined />
      <span>{node.title}</span>
    </span>
  );

  const renderCascader = (key, options, label, icon = <FolderOutlined />) => (
    <Cascader
      key={key}
      options={options}
      fieldNames={CASCADER_FIELD_NAMES}
      expandTrigger="hover"
      open={openCascader === key}
      onOpenChange={(open) => setOpenCascader(open ? key : null)}
      onChange={(_, selectedOptions) => {
        const selected = selectedOptions.at(-1);
        if (selected?.isLeaf) navigate(selected.url);
      }}
      optionRender={renderOption}
    >
      <Button
        type={openCascader === key ? 'primary' : 'text'}
        size="small"
        icon={icon}
        title={label}
      >
        {label}
      </Button>
    </Cascader>
  );

  const renderToolbarNode = (node, index) => (
    <span
      key={node.key}
      ref={(element) => {
        if (element) itemRefs.current.set(node.key, element);
        else itemRefs.current.delete(node.key);
      }}
      className={`bookmark-toolbar-item${index >= visibleCount ? ' is-overflow' : ''}`}
    >
      {!node.isLeaf ? renderCascader(node.key, node.children, node.title) : (
        <Dropdown trigger={['contextMenu']} menu={bookmarkMenu(node.bookmark)}>
          <Button
            type="text"
            size="small"
            icon={<GlobalOutlined />}
            title={node.url || node.title}
            onClick={() => navigate(node.url)}
          >
            {node.title}
          </Button>
        </Dropdown>
      )}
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
            {renderCascader(MORE_BOOKMARKS, overflowRoots, '更多', <MoreOutlined />)}
          </span>
        </div>
      </div>
    </div>
  );
}
