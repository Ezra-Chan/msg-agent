import React, { useMemo, useRef, useState } from 'react';
import { Button, Empty, Tree } from 'antd';
import { CloseOutlined, FolderOutlined, GlobalOutlined, LeftOutlined, RightOutlined, StarOutlined } from '@ant-design/icons';
import { bookmarkTree } from '../utils/bookmarkTree.mjs';

export default function BookmarkBar({ bookmarks, onNavigate, onManage }) {
  const roots = useMemo(() => bookmarkTree(bookmarks), [bookmarks]);
  const toolbarRoots = roots.length === 1 && !roots[0].isLeaf ? roots[0].children : roots;
  const strip = useRef(null);
  const [folder, setFolder] = useState(null);
  const [expanded, setExpanded] = useState([]);
  const visibleRoots = folder === true ? roots : folder ? [folder] : [];
  const openFolder = (node) => {
    setFolder(node);
    setExpanded([node.key]);
  };
  const navigate = (url) => { setFolder(null); onNavigate(url); };
  return <div className="bookmark-area">
    <div className="workspace-bookmarks">
      <Button type="text" size="small" icon={<StarOutlined />} onClick={onManage}>书签管理 / 导入</Button>
      <Button type="text" size="small" aria-label="向左滚动书签" icon={<LeftOutlined />} onClick={() => strip.current?.scrollBy({ left: -240, behavior: 'smooth' })} />
      <div className="bookmark-strip" ref={strip}>{toolbarRoots.map((node) => <Button key={node.key} type="text" size="small" icon={node.isLeaf ? <GlobalOutlined /> : <FolderOutlined />} title={node.url || node.title} onClick={() => node.isLeaf ? navigate(node.url) : openFolder(node)}>{node.title}</Button>)}</div>
      <Button type="text" size="small" aria-label="向右滚动书签" icon={<RightOutlined />} onClick={() => strip.current?.scrollBy({ left: 240, behavior: 'smooth' })} />
      <Button type={folder === true ? 'primary' : 'text'} size="small" onClick={() => { setFolder(folder === true ? null : true); setExpanded([]); }}>全部书签</Button>
    </div>
    {folder && <section className="bookmark-folder-panel" aria-label="书签文件夹">
      <div className="bookmark-folder-heading"><strong>{folder === true ? '全部书签' : visibleRoots[0]?.title}</strong><Button type="text" size="small" aria-label="关闭书签文件夹" icon={<CloseOutlined />} onClick={() => setFolder(null)} /></div>
      {visibleRoots.length ? <Tree blockNode showIcon height={220} treeData={visibleRoots} expandedKeys={expanded} onExpand={setExpanded} icon={(node) => node.isLeaf ? <GlobalOutlined /> : <FolderOutlined />} titleRender={(node) => <span title={node.url || node.title}>{node.title}</span>} onSelect={(_, { node }) => {
        if (node.isLeaf) navigate(node.url);
        else setExpanded((current) => current.includes(node.key) ? current.filter((key) => key !== node.key) : [...current, node.key]);
      }} /> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无书签，请先导入" />}
    </section>}
  </div>;
}
