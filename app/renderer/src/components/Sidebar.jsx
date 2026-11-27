import React, { useEffect, useRef, useState } from 'react';
import { Flex, Button, Dropdown, Segmented, Input } from 'antd';
import { EditOutlined, ImportOutlined, PlusOutlined, RobotOutlined, SearchOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import { isGlobalAssistantProcessing, isInboxConversation } from '../utils/conversationListState.mjs';
import ConvList from './ConvList.jsx';
import RequirementTree from './RequirementTree.jsx';
import RequirementCreateModal from './RequirementCreateModal.jsx';

const SIDEBAR_VIEW = Object.freeze({ INBOX: 'inbox', REQUIREMENTS: 'requirements' });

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

// 左侧栏：「收件箱 / 需求」两级导航 + 搜索 + 列表。需求是高频入口，和收件箱平级而不是藏在设置里。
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
  const sidebarView = useStore((s) => s.sidebarView);
  const setSidebarView = useStore((s) => s.setSidebarView);
  const openRequirementView = useStore((s) => s.openRequirementView);
  const refreshRequirements = useStore((s) => s.refreshRequirements);
  const searchRef = useRef(null);
  const [creatingRequirement, setCreatingRequirement] = useState(false);
  const isInbox = sidebarView !== SIDEBAR_VIEW.REQUIREMENTS;

  // 需求视图下不走会话全文搜索：需求树和详情页按 requirementId 从 convs 取会话，列表必须完整。
  useEffect(() => {
    if (isInbox) return undefined;
    let cancelled = false;
    let timer;
    async function poll() {
      try { await refreshRequirements(); } catch (_) {
        // 轮询失败等下一轮
      } finally {
        if (!cancelled) timer = setTimeout(poll, 3000);
      }
    }
    poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [isInbox, refreshRequirements]);

  useEffect(() => { refreshConvs(); }, [refreshConvs]);
  useEffect(() => {
    const timer = setTimeout(() => refreshConvs(isInbox ? searchText : ''), 200);
    return () => clearTimeout(timer);
  }, [searchText, refreshConvs, isInbox]);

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
      <Segmented
        className="sidebar-view-switch"
        block
        value={isInbox ? SIDEBAR_VIEW.INBOX : SIDEBAR_VIEW.REQUIREMENTS}
        onChange={setSidebarView}
        options={[
          { value: SIDEBAR_VIEW.INBOX, label: <FilterLabel text="收件箱" count={convs.filter(isInboxConversation).length} color="#1677ff" /> },
          { value: SIDEBAR_VIEW.REQUIREMENTS, label: '需求' },
        ]}
      />
      {isInbox ? <Dropdown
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
      </Dropdown> : <Button
        className="new-message-button"
        type="primary"
        icon={<PlusOutlined />}
        block
        onClick={() => setCreatingRequirement(true)}
      >新建需求</Button>}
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
        placeholder={isInbox ? '搜索会话全文、项目' : '搜索需求名称、编号'} value={searchText}
        onChange={(e) => setSearchText(e.target.value)}
      />
      {isInbox ? <Segmented className="inbox-filter" size="small" block value={statusFilter} onChange={setStatusFilter} options={filterOptions} /> : null}
      <div className="conversation-list-scroll" style={{ flex: 1, overflow: 'auto', marginInline: -4 }}>
        {isInbox ? <ConvList /> : <RequirementTree />}
      </div>
      <RequirementCreateModal
        open={creatingRequirement}
        onClose={() => setCreatingRequirement(false)}
        onCreated={(item) => { setCreatingRequirement(false); openRequirementView(item.id); }}
      />
    </Flex>
  );
}
