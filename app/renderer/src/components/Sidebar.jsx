import React, { useEffect, useRef } from 'react';
import { Flex, Button, Dropdown, Segmented, Input } from 'antd';
import { EditOutlined, ImportOutlined, RobotOutlined, SearchOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import { isGlobalAssistantProcessing, isInboxConversation } from '../utils/conversationListState.mjs';
import ConvList from './ConvList.jsx';

// 状态过滤项的 label：文字 + 右上角绝对定位的数字徽标。
// absolute 不占文字宽度、不影响布局；配合 CSS 解除 .ant-segmented-item-label 的 overflow 裁切。
function FilterLabel({ text, count, color }) {
  return (
    <span style={{ position: 'relative', display: 'inline-block' }}>
      {text}
      {count ? (
        <span style={{
          position: 'absolute', top: -8, right: -14,
          minWidth: 15, height: 15, lineHeight: '15px', padding: '0 4px',
          borderRadius: 8, fontSize: 10, fontWeight: 600, color: '#fff',
          background: color, textAlign: 'center', boxSizing: 'border-box', zIndex: 2,
        }}>{count}</span>
      ) : null}
    </span>
  );
}

// 左侧栏：写新消息 + 搜索 + 收件箱(状态过滤 + 条目列表)。
// 「开发 msg-agent」入口移到顶部 logo 双击。
export default function Sidebar() {
  const openGlobalEntry = useStore((s) => s.openGlobalEntry);
  const backToInbox = useStore((s) => s.backToInbox);
  const openExternalSessionImport = useStore((s) => s.openExternalSessionImport);
  const refreshConvs = useStore((s) => s.refreshConvs);
  const statusFilter = useStore((s) => s.statusFilter);
  const setStatusFilter = useStore((s) => s.setStatusFilter);
  const searchText = useStore((s) => s.searchText);
  const setSearchText = useStore((s) => s.setSearchText);
  const focusRequest = useStore((s) => s.focusRequest);
  const requestFocus = useStore((s) => s.requestFocus);
  const convs = useStore((s) => s.convs);
  const currentConv = useStore((s) => s.currentConv);
  const runningByConv = useStore((s) => s.runningByConv);
  const pendingByConv = useStore((s) => s.pendingByConv);
  const liveProgress = useStore((s) => s.liveProgress);
  const searchRef = useRef(null);

  useEffect(() => { refreshConvs(); }, [refreshConvs]);
  useEffect(() => {
    const timer = setTimeout(() => refreshConvs(searchText), 200);
    return () => clearTimeout(timer);
  }, [searchText, refreshConvs]);

  useEffect(() => {
    if (focusRequest.target !== 'search') return;
    searchRef.current?.focus({ cursor: 'all' });
  }, [focusRequest]);


  // 各状态计数(给过滤器加徽标)
  const counts = { active: 0, needs: 0 };
  for (const c of convs) {
    if (!isInboxConversation(c)) continue;
    if (runningByConv[c.id]) counts.active++;
    else if (c.lastStatus === 'needs_input') counts.needs++;
  }
  const globalAssistantProcessing = isGlobalAssistantProcessing({
    conversations: convs,
    currentConversation: currentConv,
    runningByConv,
    pendingByConv,
    liveProgress,
  });

  const filterOptions = [
    { label: '全部', value: 'all' },
    { label: <FilterLabel text="进行中" count={counts.active} color="#1677ff" />, value: 'active' },
    { label: <FilterLabel text="需拍板" count={counts.needs} color="#fa8c16" />, value: 'needs' },
    { label: '已完成', value: 'done' },
  ];

  return (
    <Flex className="sidebar-inner" vertical style={{ height: '100%', padding: 14, boxSizing: 'border-box' }} gap={10}>
      <div className="sidebar-section-heading">
        <span>工作收件箱</span>
        <span className="sidebar-count">{convs.filter(isInboxConversation).length}</span>
      </div>
      <Dropdown
        trigger={['contextMenu']}
        menu={{
          items: [{ key: 'import', icon: <ImportOutlined />, label: '续接外部会话' }],
          onClick: ({ key }) => { if (key === 'import') openExternalSessionImport(); },
        }}
      >
        <Button
          className="new-message-button"
          type="primary"
          icon={<EditOutlined />}
          block
          title="点击发起新任务；右键可续接外部会话"
          onClick={() => { backToInbox(); requestFocus('composer'); }}
        >发起新任务</Button>
      </Dropdown>
      <Button
        className={`global-assistant-entry${globalAssistantProcessing ? ' is-processing' : ''}`}
        icon={<RobotOutlined className="global-assistant-entry__icon" />}
        block
        title={globalAssistantProcessing ? '全局助理正在处理' : '打开全局助理'}
        onClick={() => { openGlobalEntry(); requestFocus('composer'); }}
      >
        <span>全局助理</span>
        {globalAssistantProcessing ? <span className="global-assistant-entry__status" role="status"><i />处理中</span> : null}
      </Button>
      <Input
        ref={searchRef}
        className="conversation-search" allowClear prefix={<SearchOutlined style={{ color: 'var(--ant-color-text-quaternary)' }} />}
        placeholder="搜索会话全文、项目" value={searchText}
        onChange={(e) => setSearchText(e.target.value)}
      />
      <Segmented className="inbox-filter" size="small" block value={statusFilter} onChange={setStatusFilter} options={filterOptions} />
      <div className="conversation-list-scroll" style={{ flex: 1, overflow: 'auto', marginInline: -4 }}>
        <ConvList />
      </div>
    </Flex>
  );
}
