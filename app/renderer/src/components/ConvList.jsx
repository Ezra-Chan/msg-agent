import React, { useEffect, useState } from 'react';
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
  const refreshConvs = useStore((s) => s.refreshConvs);

  // 项目 id → 中文名映射(行1展示项目名用)。一次性加载。
  const [projNames, setProjNames] = useState({});
  useEffect(() => {
    if (!window.agent) return;
    window.agent.listProjects().then(({ projects }) => {
      const map = {};
      (projects || []).forEach((p) => { map[p.id] = p.name || p.id; });
      setProjNames(map);
    }).catch(() => {});
  }, []);
  const projName = (id) => {
    if (id === '__general__') return '通用';
    return projNames[id] || id;
  };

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

  // 复制到剪贴板：优先走 Electron 原生 clipboard(打包版 file:// 下、右键菜单点击失焦时,
  // 渲染进程的 navigator.clipboard 常静默失败)，失败再退回 navigator，全失败给可见错误提示。
  const copyToClipboard = async (text, okMsg) => {
    let ok = false;
    try { const r = await window.agent.copyText(text); ok = !!(r && r.ok); } catch (e) {}
    if (!ok) { try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {} }
    if (ok) message.success(okMsg); else message.error('复制失败，请手动复制');
    return ok;
  };

  const menuFor = (c) => {
    // 「标记为已完成」：需拍板/中断/未执行等非完成态且没在跑时可标记(用于无需再处理的会话)。
    // 已手动标记的显示「撤销已完成」。执行中不给标记(还在跑)。
    const canMarkDone = c._state !== 'running' && c._state !== 'done';
    const menuItems = [];
    if (canMarkDone) menuItems.push({ key: 'markDone', label: '标记为已完成' });
    else if (c.manuallyDone) menuItems.push({ key: 'undoDone', label: '撤销「已完成」' });
    menuItems.push(
      { key: 'resume', label: '复制续接命令' },
      { key: 'copy', label: '复制条目 id' },
      { key: 'del', label: '删除', danger: true },
    );
    return {
      items: menuItems,
      onClick: async ({ key, domEvent }) => {
        domEvent.stopPropagation();
        if (key === 'markDone' || key === 'undoDone') {
          const done = key === 'markDone';
          try {
            const r = await window.agent.markDone(c.id, done);
            if (r && r.ok) { await refreshConvs(); message.success(done ? '已标记为完成' : '已撤销'); }
            else message.error('操作失败');
          } catch (e) { message.error('操作失败'); }
        }
        else if (key === 'resume') {
          const r = await window.agent.resumeCmd(c.id);
          if (r && r.ok) await copyToClipboard(r.cmd, '已复制续接命令，终端粘贴即可继续对话');
          else message.warning((r && r.error) || '无法生成续接命令');
        }
        else if (key === 'copy') { await copyToClipboard(c.id, '已复制'); }
        else if (key === 'del') {
          modal.confirm({
            title: '确认删除', content: `删除「${c.title || '新消息'}」？其处理记录和附件一并清理，不可恢复。`,
            okText: '删除', okType: 'danger', cancelText: '取消',
            onOk: () => deleteConv(c.id),
          });
        }
      },
    };
  };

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
        // title 兜底成字符串：极少数历史脏数据可能把 title 写成对象/数字，直接 .replace 会整列表白屏
        const rawTitle = typeof c.title === 'string' ? c.title : (c.title && typeof c.title.title === 'string' ? c.title.title : '新消息');
        // title 现为纯需求文本(可能带 📧/🧠/💬 来源标记前缀)。行1 展示项目中文名,行2 展示需求。
        // 无项目的会话(闲聊/记忆/新消息)行1 回退到 title,行2 不再重复。
        const cleanReq = rawTitle.replace(/^\p{Extended_Pictographic}️?\s*(·\s*)?/u, '').trim() || rawTitle;
        const hasProject = projects.length > 0;
        const name = hasProject ? projName(projects[0]) : cleanReq;   // 行1：项目中文名
        const folder = hasProject ? projects[0] : '';                 // 文件夹名(项目 id，如 youke-web)
        const showFolder = folder && folder !== name;                 // 中文名与目录名不同才补显目录名
        const summary = hasProject ? cleanReq : '';                   // 行2：需求全文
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
              {/* 行1：项目中文名 + 文件夹名 + 多项目 +N 徽标 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0, flexShrink: 1 }} title={name}>{name}</span>
                {showFolder ? (
                  <span style={{ fontSize: 11, color: 'var(--ant-color-text-tertiary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0, flexShrink: 2 }} title={folder}>{folder}</span>
                ) : null}
                <span style={{ flex: 1 }} />
                {projects.length > 1 ? (
                  <span title={projects.join(' · ')} style={{ fontSize: 10, fontWeight: 500, color: 'var(--ant-color-primary)', background: 'var(--ant-color-primary-bg)', padding: '1px 6px', borderRadius: 8, whiteSpace: 'nowrap', flexShrink: 0 }}>
                    +{projects.length - 1}
                  </span>
                ) : null}
              </div>
              {/* 行2：任务摘要(最多两行) */}
              {summary ? (
                <div style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)', marginTop: 3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', wordBreak: 'break-all' }} title={summary}>{summary}</div>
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
