import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Empty, Table, Tag } from 'antd';
import dayjs from 'dayjs';
import { taskBoardRows, syncTaskBoardScroll } from '../utils/taskBoardLayout.mjs';

const DAY_WIDTH = 34;
const ROW_HEIGHT = 40;
const HEADER_HEIGHT = 48;
const DATE_DIMENSIONS = Object.freeze({ dev: ['startDate', 'deadline'], debug: ['debugStartDate', 'debugEndDate'], test: ['testStartDate', 'testEndDate'], release: ['releaseDate', 'releaseDate'] });
const GROUP_LABEL = Object.freeze({ devStatus: '个人状态', projectName: '项目', versionName: '版本', xqStatus: '平台状态' });

export default function TaskBoardGrid({ tasks, columns, dimension, range, groupBy, statuses, loading, onEdit, userKey }) {
  const containerRef = useRef(null);
  const leftRef = useRef(null);
  const rightRef = useRef(null);
  const [height, setHeight] = useState(480);
  const [split, setSplit] = useState(() => {
    const saved = Number(localStorage.getItem(`task-board-split:${userKey}`));
    return saved >= 30 && saved <= 75 ? saved : 56;
  });
  const [sorter, setSorter] = useState(null);
  const fields = DATE_DIMENSIONS[dimension] || DATE_DIMENSIONS.dev;
  const start = range[0].startOf('day');
  const days = Math.max(1, Math.min(366, range[1].startOf('day').diff(start, 'day') + 1));
  const timelineWidth = days * DAY_WIDTH;
  const todayOffset = dayjs().startOf('day').diff(start, 'day');
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setHeight(Math.max(180, entry.contentRect.height - HEADER_HEIGHT - 12)));
    if (containerRef.current) observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);
  const rows = useMemo(() => {
    const column = columns.find((item) => item.key === sorter?.columnKey);
    return taskBoardRows(tasks, { groupBy, statuses, compare: column?.sorter, order: sorter?.order });
  }, [tasks, columns, sorter, groupBy, statuses]);
  const syncScroll = (source, destination) => {
    const body = destination.current?.querySelector('.ant-table-body');
    syncTaskBoardScroll(source, body);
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
    const stop = () => { target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', stop); target.removeEventListener('pointercancel', stop); };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', stop);
    target.addEventListener('pointercancel', stop);
  };
  const months = [];
  for (let index = 0; index < days; index += 1) {
    const date = start.add(index, 'day');
    const label = date.format('YYYY年M月');
    const last = months.at(-1);
    if (last?.label === label) last.days += 1;
    else months.push({ label, days: 1 });
  }
  const title = <div className="aligned-gantt-header" style={{ width: timelineWidth }}><div className="gantt-months">{months.map((month) => <span key={month.label} style={{ width: month.days * DAY_WIDTH }}>{month.label}</span>)}</div><div className="gantt-days">{Array.from({ length: days }, (_, index) => { const date = start.add(index, 'day'); return <span key={index} className={index === todayOffset ? 'today' : [0, 6].includes(date.day()) ? 'weekend' : ''} style={{ width: DAY_WIDTH }}>{date.date()}</span>; })}</div></div>;
  const renderTimeline = (_, task) => {
    if (task.group) return <div className="gantt-group-label" style={{ width: timelineWidth }}>{GROUP_LABEL[groupBy]} · {task.label}</div>;
    const startDate = task[fields[0]] ? dayjs(task[fields[0]]) : null;
    const endDate = task[fields[1]] ? dayjs(task[fields[1]]) : startDate;
    const valid = startDate?.isValid() && endDate?.isValid() && !endDate.isBefore(startDate, 'day');
    const offset = valid ? startDate.diff(start, 'day') : 0;
    const duration = valid ? endDate.diff(startDate, 'day') + 1 : 0;
    const clippedStart = Math.max(0, offset);
    const clippedEnd = Math.min(days, offset + duration);
    const visible = valid && clippedEnd > clippedStart;
    const status = statuses.find((item) => item.value === task.devStatus);
    return <div className="aligned-gantt-cell" style={{ width: timelineWidth, '--day-width': `${DAY_WIDTH}px` }}>
      {todayOffset >= 0 && todayOffset < days && <div className="gantt-today-line" style={{ left: todayOffset * DAY_WIDTH + DAY_WIDTH / 2 }} />}
      {visible ? <button className={`aligned-gantt-bar gantt-tone-${status?.color || 'default'}`} style={{ left: clippedStart * DAY_WIDTH + 3, width: Math.max(8, (clippedEnd - clippedStart) * DAY_WIDTH - 6) }} onClick={() => onEdit(task)} title={`${task.requirementName}\n${startDate.format('YYYY-MM-DD')} → ${endDate.format('YYYY-MM-DD')} · ${status?.label || ''}`}><span>{task.requirementName}{task.systemName ? ` · ${task.systemName}` : ''} [{task.workload || duration}天]</span></button> : <span className="gantt-no-date">{valid ? '排期在当前日期范围外' : '未排期'}</span>}
    </div>;
  };
  const tableColumns = columns.map((column, index) => ({ ...column, fixed: undefined, sortOrder: sorter?.columnKey === column.key ? sorter.order : null, onCell: (task) => task.group ? { colSpan: index === 0 ? columns.length : 0 } : {}, render: (value, task, rowIndex) => task.group ? <div className="task-group-label">{task.label} <Tag>{task.count}</Tag></div> : column.render ? column.render(value, task, rowIndex) : value || '—' }));
  return <div ref={containerRef} className="task-board-split" style={{ '--task-row-height': `${ROW_HEIGHT}px`, '--task-header-height': `${HEADER_HEIGHT}px` }}>
    <div ref={leftRef} className="task-grid-table" style={{ width: `${split}%` }}><Table size="small" rowKey="id" tableLayout="fixed" loading={loading} columns={tableColumns} dataSource={rows} pagination={false} scroll={{ x: columns.reduce((sum, column) => sum + (column.width || 130), 0), y: height }} onScroll={(event) => syncScroll(event.currentTarget, rightRef)} onChange={(_pagination, _filters, nextSorter) => setSorter(nextSorter)} locale={{ emptyText: <Empty description="当前筛选下暂无任务" /> }} rowClassName={(task) => task.group ? 'task-group-row' : ''} /></div>
    <div role="separator" aria-label="调整表格和甘特图宽度" aria-orientation="vertical" aria-valuenow={Math.round(split)} tabIndex={0} className="task-board-divider" onPointerDown={resize} onKeyDown={(event) => { if (event.key === 'ArrowLeft') setSplit((current) => Math.max(30, current - 2)); if (event.key === 'ArrowRight') setSplit((current) => Math.min(75, current + 2)); }} />
    <div ref={rightRef} className="task-grid-gantt"><Table size="small" rowKey="id" tableLayout="fixed" columns={[{ key: 'timeline', title, width: timelineWidth, render: renderTimeline }]} dataSource={rows} pagination={false} scroll={{ x: timelineWidth, y: height }} onScroll={(event) => syncScroll(event.currentTarget, leftRef)} rowClassName={(task) => task.group ? 'task-group-row' : ''} locale={{ emptyText: <Empty description="任务与排期逐行对齐" /> }} /></div>
  </div>;
}
