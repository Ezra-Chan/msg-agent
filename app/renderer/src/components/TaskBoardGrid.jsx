import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Empty, Table, Tag } from 'antd';
import dayjs from 'dayjs';
import { DATE_DIMENSIONS, INLINE_TASK_COLUMNS, taskBoardRows, taskBoardDimensionSorter, syncTaskBoardScroll, taskCalendarDay } from '../utils/taskBoardLayout.mjs';
import calendar from '../../../task-board/holidays.json';

const DAY_WIDTH = 34;
const ROW_HEIGHT = 40;
const HEADER_HEIGHT = 48;
const GROUP_LABEL = Object.freeze({ devStatus: '个人状态', projectName: '项目', versionName: '版本', xqStatus: '平台状态' });

export default function TaskBoardGrid({ tasks, columns, dimension, range, groupBy, statuses, loading, onEdit, userKey }) {
  const containerRef = useRef(null);
  const leftRef = useRef(null);
  const rightRef = useRef(null);
  const [height, setHeight] = useState(480);
  const [gridHeight, setGridHeight] = useState(0);
  const [split, setSplit] = useState(() => {
    const saved = Number(localStorage.getItem(`task-board-split:${userKey}`));
    return saved >= 30 && saved <= 75 ? saved : 56;
  });
  const [sorter, setSorter] = useState(null);
  const [hoveredRow, setHoveredRow] = useState(null);
  const [hoveredDay, setHoveredDay] = useState(null);
  const fields = DATE_DIMENSIONS[dimension] || DATE_DIMENSIONS.dev;
  const start = (range?.[0] || dayjs()).startOf('day');
  const days = range ? Math.max(1, range[1].startOf('day').diff(start, 'day') + 1) : 1;
  const timelineWidth = days * DAY_WIDTH;
  const todayOffset = dayjs().startOf('day').diff(start, 'day');
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setHeight(Math.max(100, entry.contentRect.height - HEADER_HEIGHT - 12)));
    if (containerRef.current) observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const tables = [leftRef, rightRef].map((reference) => reference.current?.querySelector('.ant-table-container')).filter(Boolean);
    const updateHeight = () => setGridHeight(Math.max(...tables.map((table) => table.offsetHeight)));
    const observer = new ResizeObserver(updateHeight);
    updateHeight();
    tables.forEach((table) => observer.observe(table));
    return () => observer.disconnect();
  }, [tasks.length, groupBy, height, loading, columns.length]);
  const rows = useMemo(() => {
    const column = columns.find((item) => item.key === sorter?.columnKey);
    return taskBoardRows(tasks, { groupBy, statuses, compare: column?.sorter || taskBoardDimensionSorter(dimension), order: sorter?.order || 'ascend' });
  }, [tasks, columns, sorter, groupBy, statuses, dimension]);
  const rowClassName = (task) => [task.group ? 'task-group-row' : '', hoveredRow === task.id ? 'task-row-hover' : ''].filter(Boolean).join(' ');
  const onRow = (task) => ({ onMouseEnter: () => setHoveredRow(task.id), onMouseLeave: () => setHoveredRow(null) });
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
  const title = <div className="aligned-gantt-header" style={{ width: timelineWidth }} onMouseMove={hoverDay} onMouseLeave={() => setHoveredDay(null)}>
    {range ? <><div className="gantt-months">{months.map((month) => <div className="gantt-month" key={month.label} style={{ width: month.days * DAY_WIDTH }}><span>{month.label}</span>{month.days > 6 && <><span>{month.label}</span><span>{month.label}</span></>}</div>)}</div>
      <div className="gantt-days">{calendarDays.map(({ date, isOffDay, label }, index) => <span key={index} title={date.format('YYYY-MM-DD') + ' · ' + label + (calendar.years.includes(date.year()) ? '' : '（该年份节假日尚未收录）')} className={[index === todayOffset ? 'today' : '', isOffDay ? 'weekend' : '', hoveredDay === index ? 'gantt-day-hover' : ''].join(' ')} style={{ width: DAY_WIDTH }}>{date.date()}</span>)}</div></> : '无排期数据'}
  </div>;
  const renderTimeline = (_, task) => {
    if (task.group) return <div className="aligned-gantt-cell gantt-group-label" style={{ width: timelineWidth }} onMouseMove={hoverDay}>{calendarColumns}<span>{GROUP_LABEL[groupBy]} · {task.label}</span></div>;
    const startDate = task[fields[0]] ? dayjs(task[fields[0]]) : null;
    const endDate = task[fields[1]] ? dayjs(task[fields[1]]) : startDate;
    const valid = startDate?.isValid() && endDate?.isValid() && !endDate.isBefore(startDate, 'day');
    const offset = valid ? startDate.diff(start, 'day') : 0;
    const duration = valid ? endDate.diff(startDate, 'day') + 1 : 0;
    const clippedStart = Math.max(0, offset);
    const clippedEnd = Math.min(days, offset + duration);
    const visible = valid && clippedEnd > clippedStart;
    const status = statuses.find((item) => item.value === task.devStatus);
    return <div className="aligned-gantt-cell" style={{ width: timelineWidth }} onMouseMove={hoverDay} onClick={() => onEdit(task)}>
      {calendarColumns}
      {todayOffset >= 0 && todayOffset < days && <div className="gantt-today-line" style={{ left: todayOffset * DAY_WIDTH + DAY_WIDTH / 2 }} />}
      {visible ? <button className={`aligned-gantt-bar gantt-tone-${status?.color || 'default'}`} style={{ left: clippedStart * DAY_WIDTH + 3, width: Math.max(8, (clippedEnd - clippedStart) * DAY_WIDTH - 6) }} title={`${task.requirementName}\n${startDate.format('YYYY-MM-DD')} → ${endDate.format('YYYY-MM-DD')} · ${status?.label || ''}`}><span>{task.requirementName}{task.systemName ? ` · ${task.systemName}` : ''} [{task.workload || duration}天]</span></button> : <span className="gantt-no-date">{valid ? '排期在当前日期范围外' : '未排期'}</span>}
    </div>;
  };
  const tableColumns = columns.map((column, index) => ({ ...column, fixed: undefined, sortOrder: sorter?.columnKey === column.key ? sorter.order : null, onCell: (task) => task.group ? { colSpan: index === 0 ? columns.length : 0 } : INLINE_TASK_COLUMNS.has(column.key) ? {} : { className: 'task-editable-cell', onClick: () => onEdit(task) }, render: (value, task, rowIndex) => task.group ? <div className="task-group-label">{task.label} <Tag>{task.count}</Tag></div> : column.render ? column.render(value, task, rowIndex) : value || '—' }));
  return <div ref={containerRef} className="task-board-split" style={{ '--task-row-height': `${ROW_HEIGHT}px`, '--task-header-height': `${HEADER_HEIGHT}px`, '--day-width': `${DAY_WIDTH}px` }}>
    <div ref={leftRef} className="task-grid-table" style={{ width: `${split}%` }}><Table size="small" rowKey="id" tableLayout="fixed" loading={loading} columns={tableColumns} dataSource={rows} pagination={false} scroll={{ x: columns.reduce((sum, column) => sum + (column.width || 130), 0), y: height }} onScroll={(event) => syncScroll(event.currentTarget, rightRef)} onChange={(_pagination, _filters, nextSorter) => setSorter(nextSorter)} locale={{ emptyText: <Empty description="当前筛选下暂无任务" /> }} rowClassName={rowClassName} onRow={onRow} /></div>
    <div role="separator" aria-label="调整表格和甘特图宽度" aria-orientation="vertical" aria-valuenow={Math.round(split)} tabIndex={0} className="task-board-divider" style={{ height: gridHeight }} onPointerDown={resize} onKeyDown={(event) => { if (event.key === 'ArrowLeft') setSplit((current) => Math.max(30, current - 2)); if (event.key === 'ArrowRight') setSplit((current) => Math.min(75, current + 2)); }} />
    <div ref={rightRef} className="task-grid-gantt" onMouseLeave={() => setHoveredDay(null)}><Table size="small" rowKey="id" tableLayout="fixed" columns={[{ key: 'timeline', title, width: timelineWidth, render: renderTimeline }]} dataSource={rows} pagination={false} scroll={{ x: timelineWidth, y: height }} onScroll={(event) => syncScroll(event.currentTarget, leftRef)} rowClassName={rowClassName} onRow={onRow} locale={{ emptyText: <Empty description="任务与排期逐行对齐" /> }} /></div>
  </div>;
}
