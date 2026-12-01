import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Dropdown, Empty, Table, Tag } from 'antd';
import dayjs from 'dayjs';
import { DATE_DIMENSIONS, INLINE_TASK_COLUMNS, LINK_TASK_COLUMNS, ganttOverflowDirection, taskBoardHierarchy, taskBoardRows, taskBoardDimensionSorter, syncTaskBoardScroll, taskCalendarDay } from '../utils/taskBoardLayout.mjs';
import calendar from '../../../task-board/holidays.json';

const DAY_WIDTH = 34;
const ROW_HEIGHT = 40;
const HEADER_HEIGHT = 48;
const MIN_COLUMN_WIDTH = 70;
const GROUP_LABEL = Object.freeze({ devStatus: '个人状态', projectName: '项目', versionName: '版本', xqStatus: '平台状态' });

const readColumnWidths = (userKey) => {
  try {
    const saved = JSON.parse(localStorage.getItem(`task-board-column-widths:${userKey}`));
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
};

const hasLinks = (value) => String(value || '').split('\n').some((url) => /^https?:\/\//i.test(url));

export default function TaskBoardGrid({ tasks, columns, dimension, range, groupBy, statuses, loading, onEdit, onCreateConversation, userKey }) {
  const containerRef = useRef(null);
  const leftRef = useRef(null);
  const rightRef = useRef(null);
  const centeredRangeRef = useRef('');
  const scrollSyncRef = useRef(null);
  const [height, setHeight] = useState(480);
  const [gridHeight, setGridHeight] = useState(0);
  const [dividerHeight, setDividerHeight] = useState(0);
  const [split, setSplit] = useState(() => {
    const saved = Number(localStorage.getItem(`task-board-split:${userKey}`));
    return saved >= 30 && saved <= 75 ? saved : 56;
  });
  const [columnWidths, setColumnWidths] = useState(() => readColumnWidths(userKey));
  const [hoveredRow, setHoveredRow] = useState(null);
  const [hoveredDay, setHoveredDay] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);
  const [timelineViewport, setTimelineViewport] = useState({ left: 0, width: 0 });
  const fields = DATE_DIMENSIONS[dimension] || DATE_DIMENSIONS.dev;
  const start = (range?.[0] || dayjs()).startOf('day');
  const days = range ? Math.max(1, range[1].startOf('day').diff(start, 'day') + 1) : 1;
  const timelineWidth = days * DAY_WIDTH;
  const todayOffset = dayjs().startOf('day').diff(start, 'day');

  useEffect(() => {
    setColumnWidths(readColumnWidths(userKey));
  }, [userKey]);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setHeight(Math.max(100, entry.contentRect.height - HEADER_HEIGHT - 12)));
    if (containerRef.current) observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const tables = [leftRef, rightRef].map((reference) => reference.current?.querySelector('.ant-table-container')).filter(Boolean);
    const updateHeight = () => {
      setGridHeight(Math.max(0, ...tables.map((table) => table.offsetHeight)));
      setDividerHeight(Math.max(0, ...tables.map((table) => {
        const body = table.querySelector('.ant-table-body');
        const scrollbarHeight = body ? Math.max(0, body.offsetHeight - body.clientHeight) : 0;
        return table.offsetHeight - scrollbarHeight;
      })));
    };
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    tables.forEach((table) => observer.observe(table));
    return () => observer.disconnect();
  }, [tasks.length, columns.length]);

  useEffect(() => {
    const rangeKey = `${userKey}:${dimension}:${start.valueOf()}:${days}`;
    const body = rightRef.current?.querySelector('.ant-table-body');
    if (!body || centeredRangeRef.current === rangeKey || todayOffset < 0 || todayOffset >= days) return;
    const frame = requestAnimationFrame(() => {
      body.scrollLeft = Math.max(0, todayOffset * DAY_WIDTH + DAY_WIDTH / 2 - body.clientWidth / 2);
      centeredRangeRef.current = rangeKey;
    });
    return () => cancelAnimationFrame(frame);
  }, [days, dimension, loading, start.valueOf(), todayOffset, userKey]);

  useEffect(() => {
    const body = rightRef.current?.querySelector('.ant-table-body');
    if (!body) return undefined;
    const update = () => setTimelineViewport((current) => {
      const next = { left: body.scrollLeft, width: body.clientWidth };
      return current.left === next.left && current.width === next.width ? current : next;
    });
    const observer = new ResizeObserver(update);
    observer.observe(body);
    body.addEventListener('scroll', update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      body.removeEventListener('scroll', update);
    };
  }, [days, loading, split]);

  const hierarchicalTasks = useMemo(() => taskBoardHierarchy(tasks), [tasks]);
  const rows = useMemo(() => taskBoardRows(hierarchicalTasks, {
    groupBy,
    statuses,
    compare: taskBoardDimensionSorter(dimension),
    order: 'ascend',
  }), [hierarchicalTasks, groupBy, statuses, dimension]);
  const rowClassName = (task) => [
    task.group ? 'task-group-row' : '',
    task.hierarchyChild ? 'task-hierarchy-child-row' : '',
    task.hierarchyOrphan ? 'task-hierarchy-orphan-row' : '',
    hoveredRow === task.id ? 'task-row-hover' : '',
  ].filter(Boolean).join(' ');
  const onRow = (task) => ({
    onMouseEnter: () => setHoveredRow(task.id),
    onMouseLeave: () => setHoveredRow(null),
    onContextMenu: (event) => {
      if (task.group || !onCreateConversation) return;
      event.preventDefault();
      setContextMenu({ task, x: event.clientX, y: event.clientY });
    },
  });
  const calendarDays = useMemo(() => Array.from({ length: days }, (_, index) => {
    const date = start.add(index, 'day');
    return { date, ...taskCalendarDay(date, calendar) };
  }), [start.valueOf(), days]);
  const offDays = calendarDays.flatMap((date, index) => date.isOffDay ? [index] : []);
  const calendarColumns = <>{offDays.map((index) => <div key={index} className="gantt-off-day-column" style={{ left: index * DAY_WIDTH, width: DAY_WIDTH }} />)}{hoveredDay !== null && <div className="gantt-hover-column" style={{ left: hoveredDay * DAY_WIDTH, width: DAY_WIDTH }} />}</>;

  const hoverDay = (event) => {
    const index = Math.floor((event.clientX - event.currentTarget.getBoundingClientRect().left) / DAY_WIDTH);
    setHoveredDay(index >= 0 && index < days ? index : null);
  };
  const syncScroll = (source, destination) => {
    const body = destination.current?.querySelector('.ant-table-body');
    scrollSyncRef.current = syncTaskBoardScroll(source, body, scrollSyncRef.current);
  };
  const resize = (event) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const move = (pointer) => {
      const rect = containerRef.current.getBoundingClientRect();
      const next = Math.max(30, Math.min(75, (pointer.clientX - rect.left) / rect.width * 100));
      setSplit(next);
      localStorage.setItem(`task-board-split:${userKey}`, String(next));
    };
    const target = event.currentTarget;
    const stop = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', stop);
      target.removeEventListener('pointercancel', stop);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', stop);
    target.addEventListener('pointercancel', stop);
  };
  const resizeColumn = (event, key, width) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const move = (pointer) => {
      const nextWidth = Math.max(MIN_COLUMN_WIDTH, Math.round(width + pointer.clientX - startX));
      setColumnWidths((current) => {
        const next = { ...current, [key]: nextWidth };
        localStorage.setItem(`task-board-column-widths:${userKey}`, JSON.stringify(next));
        return next;
      });
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };

  const months = [];
  for (let index = 0; index < days; index += 1) {
    const date = start.add(index, 'day');
    const label = date.format('YYYY年M月');
    const last = months.at(-1);
    if (last?.label === label) last.days += 1;
    else months.push({ label, days: 1 });
  }
  const title = <div className="aligned-gantt-header" style={{ width: timelineWidth }} onMouseMove={hoverDay} onMouseLeave={() => setHoveredDay(null)}>
    {range ? <>
      <div className="gantt-months">{months.map((month) => <div className="gantt-month" key={month.label} style={{ width: month.days * DAY_WIDTH }}><span>{month.label}</span>{month.days > 6 && <><span>{month.label}</span><span>{month.label}</span></>}</div>)}</div>
      <div className="gantt-days">{calendarDays.map(({ date, isOffDay, label }) => <span title={`${date.format('YYYY-MM-DD')}${label ? ` · ${label}` : ''}`} className={[isOffDay ? 'is-off-day' : '', hoveredDay === date.diff(start, 'day') ? 'gantt-day-hover' : ''].filter(Boolean).join(' ')} key={date.format('YYYY-MM-DD')} style={{ width: DAY_WIDTH }}>{date.date()}</span>)}</div>
    </> : null}
  </div>;
  const renderGantt = (_, task) => {
    if (task.group) return <div className="aligned-gantt-cell gantt-group-label" style={{ width: timelineWidth }} onMouseMove={hoverDay}>{calendarColumns}<span>{GROUP_LABEL[groupBy]}：{task.label}</span></div>;
    const startDate = task[fields[0]] ? dayjs(task[fields[0]]) : null;
    const endDate = task[fields[1]] ? dayjs(task[fields[1]]) : startDate;
    const valid = startDate?.isValid() && endDate?.isValid() && !endDate.isBefore(startDate, 'day');
    const offset = valid ? startDate.diff(start, 'day') : 0;
    const duration = valid ? endDate.diff(startDate, 'day') + 1 : 0;
    const rawStart = offset * DAY_WIDTH;
    const rawEnd = (offset + duration) * DAY_WIDTH;
    const clippedStart = Math.max(0, offset);
    const clippedEnd = Math.min(days, offset + duration);
    const visible = valid && clippedEnd > clippedStart;
    const overflowDirection = valid && timelineViewport.width
      ? ganttOverflowDirection(rawStart, rawEnd, timelineViewport.left, timelineViewport.left + timelineViewport.width)
      : null;
    const status = statuses.find((item) => item.value === task.devStatus);
    const taskLabel = `${task.requirementName}${task.roleName ? ` · ${task.roleName}` : ''}${task.systemName ? ` · ${task.systemName}` : ''}`;
    return <div className="aligned-gantt-cell" style={{ width: timelineWidth }} onMouseMove={hoverDay} onClick={() => onEdit(task)}>
      {calendarColumns}
      {todayOffset >= 0 && todayOffset < days && <div className="gantt-today-line" style={{ left: todayOffset * DAY_WIDTH + DAY_WIDTH / 2 }} />}
      {overflowDirection ? <button className={`gantt-overflow-indicator is-${overflowDirection}`} style={{ left: overflowDirection === 'left' ? 4 : Math.max(4, timelineViewport.width - 30) }} title={`${taskLabel}在当前可视区域${overflowDirection === 'left' ? '左侧' : '右侧'}`} aria-label={`${taskLabel}在当前可视区域${overflowDirection === 'left' ? '左侧' : '右侧'}`}>{overflowDirection === 'left' ? '←' : '→'}</button> : visible ? <button className={`aligned-gantt-bar gantt-tone-${status?.color || 'default'}`} style={{ left: clippedStart * DAY_WIDTH + 3, width: Math.max(8, (clippedEnd - clippedStart) * DAY_WIDTH - 6) }} title={`${taskLabel}\n${startDate.format('YYYY-MM-DD')} → ${endDate.format('YYYY-MM-DD')} · ${status?.label || ''}`}><span>{taskLabel} [{task.workload || duration}天]</span></button> : <span className="gantt-no-date">未排期</span>}
    </div>;
  };

  const tableColumns = columns.map((column, index) => {
    const width = Number(columnWidths[column.key]) || column.width || 130;
    return {
      ...column,
      fixed: undefined,
      width,
      title: <div className="task-column-title"><span>{column.title}</span><span className="task-column-resizer" role="separator" aria-label={`调整${column.title}列宽`} onPointerDown={(event) => resizeColumn(event, column.key, width)} /></div>,
      onCell: (task) => {
        if (task.group) return { colSpan: index === 0 ? columns.length : 0 };
        if (LINK_TASK_COLUMNS.has(column.key) && !hasLinks(task[column.key])) return { className: 'task-editable-cell', onClick: () => onEdit(task) };
        if (INLINE_TASK_COLUMNS.has(column.key)) return {};
        return { className: 'task-editable-cell', onClick: () => onEdit(task) };
      },
      render: (value, task, rowIndex) => {
        if (task.group) return <div className="task-group-label"><span>{GROUP_LABEL[groupBy]}：{task.label}</span><Tag>{task.count}</Tag></div>;
        if (task.hierarchyChild && column.key === 'requirementCode') return null;
        if (task.hierarchyChild && column.key === 'requirementName') {
          return <span className="task-name-link task-name-link--child" title={`${task.mainFunction || task.systemName || ''}${task.roleName ? ` · ${task.roleName}` : ''}`}>
            <span className="task-name-branch">└</span>
            <span className="task-name-text">{task.systemName || '—'}</span>
            {task.roleName ? <Tag className="task-role-tag">{task.roleName}</Tag> : null}
          </span>;
        }
        if (task.hierarchyChild && column.key === 'projectName') return null;
        if (task.hierarchyOrphan && column.key === 'requirementName') {
          return <span className="task-name-link" title={`${task.requirementName}${task.roleName ? ` · ${task.roleName}` : ''}`}>
            <span className="task-name-text">{task.requirementName}{task.systemName ? ` · ${task.systemName}` : ''}</span>
            {task.roleName ? <Tag className="task-role-tag">{task.roleName}</Tag> : null}
          </span>;
        }
        return column.render ? column.render(value, task, rowIndex) : value || '—';
      },
    };
  });

  return <><div ref={containerRef} className="task-board-split" style={{ '--task-row-height': `${ROW_HEIGHT}px`, '--task-header-height': `${HEADER_HEIGHT}px`, '--day-width': `${DAY_WIDTH}px` }}>
    <div ref={leftRef} className="task-grid-table" style={{ width: `${split}%` }}><Table size="small" rowKey="id" tableLayout="fixed" loading={loading} columns={tableColumns} dataSource={rows} pagination={false} scroll={{ x: tableColumns.reduce((sum, column) => sum + column.width, 0), y: height }} onScroll={(event) => syncScroll(event.currentTarget, rightRef)} locale={{ emptyText: <Empty description="当前筛选下暂无任务" /> }} rowClassName={rowClassName} onRow={onRow} /></div>
    <div role="separator" aria-label="调整表格和甘特图宽度" aria-orientation="vertical" aria-valuenow={Math.round(split)} tabIndex={0} className="task-board-divider" style={{ height: dividerHeight || undefined }} onPointerDown={resize} onKeyDown={(event) => { if (event.key === 'ArrowLeft') setSplit((value) => Math.max(30, value - 2)); if (event.key === 'ArrowRight') setSplit((value) => Math.min(75, value + 2)); }} />
    <div ref={rightRef} className="task-grid-gantt" style={{ height: gridHeight || undefined }} onMouseLeave={() => setHoveredDay(null)}><Table size="small" rowKey="id" tableLayout="fixed" loading={loading} columns={[{ key: 'gantt', title, width: timelineWidth, render: renderGantt }]} dataSource={rows} pagination={false} scroll={{ x: timelineWidth, y: height }} onScroll={(event) => syncScroll(event.currentTarget, leftRef)} locale={{ emptyText: <Empty description="任务与排期逐行对齐" /> }} rowClassName={rowClassName} onRow={onRow} /></div>
  </div>
  <Dropdown
    open={!!contextMenu}
    onOpenChange={(open) => { if (!open) setContextMenu(null); }}
    menu={{
      items: [{ key: 'create', label: '创建需求会话' }],
      onClick: ({ key }) => {
        if (key === 'create' && contextMenu) onCreateConversation(contextMenu.task);
        setContextMenu(null);
      },
    }}
  ><div aria-hidden style={{ position: 'fixed', left: contextMenu?.x || 0, top: contextMenu?.y || 0, width: 1, height: 1, pointerEvents: 'none' }} /></Dropdown>
  </>;
}
