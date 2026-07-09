import React from 'react';
import { Dropdown, App as AntApp, Empty } from 'antd';
import { useStore } from '../store.js';
import { fmtTime } from '../utils/format.js';

// 状态派生：内存正在跑优先→执行中；否则看持久化 lastStatus。残留 running 视为中断。
function deriveState(running, lastStatus) {
  if (running) return 'running';
  if (lastStatus === 'needs_input') return 'needs';
  if (['aborted', 'error', 'route_error', 'dispatch_error', 'running'].includes(lastStatus)) return 'error';
  if (lastStatus === 'routed_only' || lastStatus === 'no_match' || lastStatus === 'low_confidence' || lastStatus === 'skipped_write') return 'idle';
  return 'done';
}
const DOT = {
  running: { color: 'var(--ant-color-primary)', label: '执行中', pulse: true },
  done: { color: 'var(--ant-color-success)', label: '已完成', pulse: false },
  needs: { color: 'var(--ant-color-warning)', label: '需拍板', pulse: true },
  error: { color: 'var(--ant-color-error)', label: '已中断', pulse: false },
  idle: { color: 'var(--ant-color-text-quaternary)', label: '未执行', pulse: false },
};

function StatusBadge({ state }) {
  const s = DOT[state] || DOT.idle;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flex: '0 0 auto' }}>
      <span style={{ width: 7, height: 7, borderRadius: '50%', background: s.color, animation: s.pulse ? 'msgPulse 1.1s ease-in-out infinite' : 'none' }} />
      <span style={{ fontSize: 11, fontWeight: 600, color: s.color }}>{s.label}</span>
    </span>
  );
}

// 收件箱条目列表：扁平，按状态过滤，点击进入详情。
export default function ConvList() {
  const { modal, message } = AntApp.useApp();
  const convs = useStore((s) => s.convs);
  const currentConvId = useStore((s) => s.currentConvId);
  const runningByConv = useStore((s) => s.runningByConv);
  const statusFilter = useStore((s) => s.statusFilter);
  const searchText = useStore((s) => s.searchText);
  const openConv = useStore((s) => s.openConv);
  const deleteConv = useStore((s) => s.deleteConv);

  // 只显示普通条目(selfDev 在顶部入口，不进收件箱)
  const items = convs.filter((c) => !c.selfDev).map((c) => {
    const running = !!runningByConv[c.id];
    return { ...c, _state: deriveState(running, c.lastStatus) };
  });

  const kw = searchText.trim().toLowerCase();
  const filtered = items.filter((c) => {
    // 状态过滤
    if (statusFilter === 'active' && c._state !== 'running') return false;
    if (statusFilter === 'needs' && c._state !== 'needs') return false;
    if (statusFilter === 'done' && c._state !== 'done') return false;
    // 搜索过滤：标题(含描述) + 项目名
    if (kw) {
      const hay = `${c.title || ''} ${(c.projects || []).join(' ')} ${c.lastProject || ''}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });

  const menuFor = (c) => ({
    items: [
      { key: 'resume', label: '复制续接命令' },
      { key: 'copy', label: '复制条目 id' },
      { key: 'del', label: '删除', danger: true },
    ],
    onClick: async ({ key, domEvent }) => {
      domEvent.stopPropagation();
      if (key === 'resume') {
        const r = await window.agent.resumeCmd(c.id);
        if (r && r.ok) { try { await navigator.clipboard.writeText(r.cmd); message.success('已复制续接命令，终端粘贴即可继续对话'); } catch (e) {} }
        else message.warning((r && r.error) || '无法生成续接命令');
      }
      else if (key === 'copy') { try { await navigator.clipboard.writeText(c.id); message.success('已复制'); } catch (e) {} }
      else if (key === 'del') {
        modal.confirm({
          title: '确认删除', content: `删除「${c.title || '新消息'}」？其处理记录和附件一并清理，不可恢复。`,
          okText: '删除', okType: 'danger', cancelText: '取消',
          onOk: () => deleteConv(c.id),
        });
      }
    },
  });

  if (!filtered.length) {
    const emptyDesc = kw ? '没有匹配的会话' : (statusFilter === 'all' ? '还没有消息' : '此状态下暂无消息');
    return <div style={{ padding: '24px 12px' }}><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyDesc} /></div>;
  }

  // 顶部计数栏：已完成筛选或搜索时显示"共 N 条"，让用户一眼知道规模
  const showCount = statusFilter === 'done' || !!kw;
  const countLabel = kw ? `匹配到 ${filtered.length} 条` : `已完成 ${filtered.length} 条`;

  return (
    <div style={{ padding: '0 8px' }}>
      {showCount ? (
        <div style={{ fontSize: 11, color: 'var(--ant-color-text-tertiary)', padding: '2px 4px 6px' }}>{countLabel}</div>
      ) : null}
      {filtered.map((c) => {
        const isActive = c.id === currentConvId;
        const projects = c.projects || (c.lastProject ? [c.lastProject] : []);
        const rawTitle = c.title || '新消息';
        const sepIdx = rawTitle.indexOf(' · ');
        const name = sepIdx >= 0 ? rawTitle.slice(0, sepIdx) : rawTitle;   // 项目中文名(或整标题)
        const summary = sepIdx >= 0 ? rawTitle.slice(sepIdx + 3) : '';     // 任务摘要
        return (
          <Dropdown key={c.id} menu={menuFor(c)} trigger={['contextMenu']}>
            <div
              className={c._state === 'running' ? 'conv-row-running' : undefined}
              style={{
                position: 'relative', padding: '9px 10px', borderRadius: 8, cursor: 'pointer', marginBottom: 3,
                borderLeftWidth: 2, borderLeftStyle: 'solid', borderLeftColor: 'transparent',
                ...(isActive ? { background: 'var(--ant-color-primary-bg)', borderLeftColor: 'var(--ant-color-primary)' } : {}),
              }}
              onClick={() => openConv(c.id)}
            >
              {/* 行1：项目中文名 + 项目标签 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 1, minWidth: 0 }} title={name}>{name}</span>
                {projects.length ? (
                  <span title={projects.join(' · ')} style={{ fontSize: 10, fontWeight: 500, color: 'var(--ant-color-primary)', background: 'var(--ant-color-primary-bg)', padding: '1px 6px', borderRadius: 8, whiteSpace: 'nowrap', flexShrink: 0, maxWidth: '55%', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    📁 {projects.length > 1 ? `${projects[0]} +${projects.length - 1}` : projects[0]}
                  </span>
                ) : null}
              </div>
              {/* 行2：任务摘要(最多两行) */}
              {summary ? (
                <div style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)', marginTop: 3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }} title={summary}>{summary}</div>
              ) : null}
              {/* 行3：状态 + 时间 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
                <StatusBadge state={c._state} />
                <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--ant-color-text-tertiary)', flex: '0 0 auto' }}>{c.msgCount || 0} 条 · {fmtTime(c.updatedAt)}</span>
              </div>
            </div>
          </Dropdown>
        );
      })}
    </div>
  );
}
