import React from 'react';
import { Dropdown, App as AntApp } from 'antd';
import { useStore } from '../store.js';
import { fmtTime } from '../utils/format.js';

// 会话状态派生：内存正在跑(running)优先→执行中；否则看持久化 lastStatus。
// 残留的 'running'(重启后没收尾)视为中断。
function deriveState(running, lastStatus) {
  if (running) return 'running';
  if (lastStatus === 'needs_input') return 'needs';
  if (['aborted', 'error', 'route_error', 'dispatch_error', 'running'].includes(lastStatus)) return 'error';
  return 'done';
}

const DOT = {
  running: { color: 'var(--ant-color-primary)', label: '执行中', pulse: true },
  done: { color: 'var(--ant-color-success)', label: '已完成', pulse: false },
  needs: { color: 'var(--ant-color-warning)', label: '需拍板', pulse: true },
  error: { color: 'var(--ant-color-error)', label: '已中断', pulse: false },
};

// 会话行状态标记：彩色圆点 + 简短文字(执行中/已完成/需拍板/已中断)，四态区分。
function StatusDot({ running, lastStatus }) {
  const s = DOT[deriveState(running, lastStatus)];
  return (
    <span title={s.label} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginRight: 8, verticalAlign: 'middle' }}>
      <span style={{
        display: 'inline-block', width: 7, height: 7, borderRadius: '50%', flex: '0 0 auto',
        background: s.color,
        animation: s.pulse ? 'msgPulse 1.1s ease-in-out infinite' : 'none',
      }} />
      <span style={{ fontSize: 11, fontWeight: 600, color: s.color }}>{s.label}</span>
    </span>
  );
}

// 会话列表：父子树 + 状态点 + 选中态 + 右键菜单(复制id/删除) + 展开折叠。
export default function ConvList() {
  const { modal, message } = AntApp.useApp();
  const convs = useStore((s) => s.convs);
  const currentConvId = useStore((s) => s.currentConvId);
  const collapsed = useStore((s) => s.collapsed);
  const runningByConv = useStore((s) => s.runningByConv);
  const openConv = useStore((s) => s.openConv);
  const deleteConv = useStore((s) => s.deleteConv);
  const toggleCollapse = useStore((s) => s.toggleCollapse);

  const parents = convs.filter((c) => !c.selfDev);

  const menuFor = (id, title, isParent, children) => ({
    items: [
      { key: 'copy', label: '复制会话 id' },
      { key: 'del', label: '删除', danger: true },
    ],
    onClick: async ({ key, domEvent }) => {
      domEvent.stopPropagation();
      if (key === 'copy') {
        try { await navigator.clipboard.writeText(id); message.success('已复制'); } catch (e) {}
      } else if (key === 'del') {
        const tip = isParent
          ? `删除对话「${title}」？其 subAgent 子节点和附件副本也会一并清理，不可恢复。`
          : `删除 subAgent 会话「${title}」？其附件副本也会清理，不可恢复。`;
        modal.confirm({
          title: '确认删除', content: tip, okText: '删除', okType: 'danger', cancelText: '取消',
          onOk: () => deleteConv(id, isParent && children ? children.map((ch) => ch.id) : []),
        });
      }
    },
  });

  const rowBase = {
    padding: '9px 10px 9px 22px', borderRadius: 8, cursor: 'pointer', marginBottom: 3,
    position: 'relative', borderLeftWidth: 2, borderLeftStyle: 'solid', borderLeftColor: 'transparent',
  };
  const activeStyle = { background: 'var(--ant-color-primary-bg)', borderLeftColor: 'var(--ant-color-primary)' };

  return (
    <div style={{ padding: '0 8px' }}>
      {parents.map((c) => {
        const children = c.children || [];
        const isCollapsed = collapsed.has(c.id);
        const running = !!runningByConv[c.id] || children.some((ch) => !!runningByConv[ch.id]);
        const rawTitle = c.title || '新对话';
        const sepIdx = rawTitle.indexOf(' · ');
        const projName = sepIdx >= 0 ? rawTitle.slice(0, sepIdx) : rawTitle;
        const reqName = sepIdx >= 0 ? rawTitle.slice(sepIdx + 3) : '';
        const isActive = c.id === currentConvId;
        return (
          <div key={c.id}>
            <Dropdown menu={menuFor(c.id, rawTitle, true, children)} trigger={['contextMenu']}>
              <div
                className={running ? 'conv-row-running' : undefined}
                style={{ ...rowBase, ...(isActive ? activeStyle : {}) }}
                onClick={() => openConv(c.id)}
              >
                {children.length > 0 && (
                  <span
                    onClick={(e) => { e.stopPropagation(); toggleCollapse(c.id); }}
                    title={isCollapsed ? '展开 subAgent' : '收起 subAgent'}
                    style={{ position: 'absolute', left: 2, top: 10, fontSize: 9, width: 16, height: 16, lineHeight: '16px', textAlign: 'center', borderRadius: 4, background: 'var(--ant-color-fill-tertiary)', color: 'var(--ant-color-text-secondary)' }}
                  >{isCollapsed ? '▶' : '▼'}</span>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, paddingRight: 20, minWidth: 0 }} title={rawTitle}>
                  <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 1, minWidth: 0 }}>{projName}</span>
                  {c.lastProject && (
                    <span title={c.lastProject} style={{ fontSize: 10, fontWeight: 500, color: 'var(--ant-color-primary)', background: 'var(--ant-color-primary-bg)', padding: '1px 6px', borderRadius: 8, whiteSpace: 'nowrap', flexShrink: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>📁 {c.lastProject}</span>
                  )}
                </div>
                {reqName && (
                  <div style={{ fontSize: 13, fontWeight: 500, marginTop: 4, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={reqName}>{reqName}</div>
                )}
                <div style={{ fontSize: 11, color: 'var(--ant-color-text-secondary)', marginTop: 2 }}>
                  <StatusDot running={running} lastStatus={c.lastStatus} />{c.msgCount || 0} 条 · {fmtTime(c.updatedAt)}
                </div>
              </div>
            </Dropdown>

            {children.length > 0 && !isCollapsed && (
              <div style={{ marginLeft: 16, borderLeft: '1px solid var(--ant-color-border)', paddingLeft: 4 }}>
                {children.map((ch) => {
                  const chRunning = !!runningByConv[ch.id];
                  const chActive = ch.id === currentConvId;
                  return (
                    <Dropdown key={ch.id} menu={menuFor(ch.id, ch.title || ch.projectId, false, null)} trigger={['contextMenu']}>
                      <div
                        className={chRunning ? 'conv-row-running' : undefined}
                        style={{ position: 'relative', padding: '7px 10px', borderRadius: 7, cursor: 'pointer', marginBottom: 2, borderLeftWidth: 2, borderLeftStyle: 'solid', borderLeftColor: 'transparent', ...(chActive ? activeStyle : {}) }}
                        onClick={() => openConv(ch.id)}
                      >
                        <div style={{ fontSize: 12, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', paddingRight: 18 }} title={ch.title || ch.projectId}>🤖 {ch.title || ch.projectId}</div>
                        <div style={{ fontSize: 10, color: 'var(--ant-color-text-secondary)', marginTop: 1 }}>
                          <StatusDot running={chRunning} lastStatus={ch.lastStatus} />{ch.msgCount || 0} 条 · {fmtTime(ch.updatedAt)}
                        </div>
                      </div>
                    </Dropdown>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
