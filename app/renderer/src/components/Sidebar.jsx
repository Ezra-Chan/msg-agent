import React, { useEffect, useRef, useState } from 'react';
import { Avatar, Flex, Button, Dropdown, Segmented, Input } from 'antd';
import { EditOutlined, ImportOutlined, SearchOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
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
  const runningByConv = useStore((s) => s.runningByConv);
  const searchRef = useRef(null);
  const [userInfo, setUserInfo] = useState(null);

  useEffect(() => { refreshConvs(); }, [refreshConvs]);
  useEffect(() => {
    const timer = setTimeout(() => refreshConvs(searchText), 200);
    return () => clearTimeout(timer);
  }, [searchText, refreshConvs]);

  useEffect(() => {
    if (focusRequest.target !== 'search') return;
    searchRef.current?.focus({ cursor: 'all' });
  }, [focusRequest]);

  useEffect(() => {
    let active = true;
 const refreshUserInfo = async ({ interactive = false } = {}) => {
 try {
 const status = await window.agent?.auth?.getStatus();
 if (!active) return;
 if (status?.ok && status.loggedIn && status.userInfo) {
 setUserInfo(status.userInfo);
 return;
 }
 if (!interactive) {
 setUserInfo(null);
 return;
 }
 const result = await window.agent?.auth?.getUserInfo();
 if (active && result?.ok) setUserInfo(result.userInfo || null);
 } catch (_) {}
 };
 const handleAuthChanged = (event) => setUserInfo(event.detail?.userInfo || null);
 const handleFocus = () => refreshUserInfo();
 refreshUserInfo({ interactive: true });
 window.addEventListener('msg-agent:auth-changed', handleAuthChanged);
 window.addEventListener('focus', handleFocus);
    return () => {
 active = false;
 window.removeEventListener('msg-agent:auth-changed', handleAuthChanged);
 window.removeEventListener('focus', handleFocus);
    };
  }, []);

  // 各状态计数(给过滤器加徽标)
  const counts = { active: 0, needs: 0 };
  for (const c of convs) {
    if (c.selfDev) continue;
    if (runningByConv[c.id]) counts.active++;
    else if (c.lastStatus === 'needs_input') counts.needs++;
  }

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
        <span className="sidebar-count">{convs.filter((conv) => !conv.selfDev).length}</span>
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
      {userInfo ? (
        <div className="sidebar-user" title={[userInfo.name, userInfo.department].filter(Boolean).join(' · ')}>
          <Avatar className="sidebar-user__avatar" size={34} src={userInfo.avatarUrl || undefined}>
            {userInfo.name.slice(0, 1)}
          </Avatar>
          <div className="sidebar-user__details">
            <div className="sidebar-user__name">{userInfo.name}</div>
            {userInfo.department ? <div className="sidebar-user__department">{userInfo.department}</div> : null}
          </div>
        </div>
      ) : null}
    </Flex>
  );
}
