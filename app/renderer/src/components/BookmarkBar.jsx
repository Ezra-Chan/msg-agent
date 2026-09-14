import React, { useMemo, useRef, useState } from 'react';
import { Button, Cascader, Dropdown } from 'antd';
import {
  DeleteOutlined,
  EditOutlined,
  FolderOutlined,
  GlobalOutlined,
  LeftOutlined,
  RightOutlined,
} from '@ant-design/icons';
import { bookmarkTree } from '../utils/bookmarkTree.mjs';

const ALL_BOOKMARKS = 'all-bookmarks';
const CASCADER_FIELD_NAMES = { label: 'title', value: 'key', children: 'children' };

export default function BookmarkBar({ bookmarks, onNavigate, onEdit, onDelete }) {
  const roots = useMemo(() => bookmarkTree(bookmarks), [bookmarks]);
  const toolbarRoots = roots.length === 1 && !roots[0].isLeaf ? roots[0].children : roots;
  const stripRef = useRef(null);
  const [openCascader, setOpenCascader] = useState(null);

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

  const renderCascader = (key, options, label) => (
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
      getPopupContainer={(trigger) => trigger.closest('.bookmark-area') || trigger.parentElement}
    >
      <Button
        type={openCascader === key ? 'primary' : 'text'}
        size="small"
        icon={<FolderOutlined />}
        title={label}
      >
        {label}
      </Button>
    </Cascader>
  );

  const renderToolbarNode = (node) => {
    if (!node.isLeaf) return renderCascader(node.key, node.children, node.title);

    return (
      <Dropdown key={node.key} trigger={['contextMenu']} menu={bookmarkMenu(node.bookmark)}>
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
    );
  };

  return (
    <div className="bookmark-area">
      <div className="workspace-bookmarks">
        <Button
          type="text"
          size="small"
          aria-label="向左滚动书签"
          icon={<LeftOutlined />}
          onClick={() => stripRef.current?.scrollBy({ left: -240, behavior: 'smooth' })}
        />
        <div className="bookmark-strip" ref={stripRef}>{toolbarRoots.map(renderToolbarNode)}</div>
        <Button
          type="text"
          size="small"
          aria-label="向右滚动书签"
          icon={<RightOutlined />}
          onClick={() => stripRef.current?.scrollBy({ left: 240, behavior: 'smooth' })}
        />
        {renderCascader(ALL_BOOKMARKS, roots, '全部书签')}
      </div>
      {openCascader && <div className="bookmark-cascader-space" aria-hidden="true" />}
    </div>
  );
}
