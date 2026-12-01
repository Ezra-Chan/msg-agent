import dayjs from 'dayjs';

export const DATE_DIMENSIONS = Object.freeze({
  dev: ['startDate', 'deadline'],
  debug: ['debugStartDate', 'debugEndDate'],
  test: ['testStartDate', 'testEndDate'],
  release: ['releaseDate', 'releaseDate'],
});
export const LINK_TASK_COLUMNS = new Set(['docLink', 'apiDocLink', 'highFidelityLink']);
export const INLINE_TASK_COLUMNS = new Set(['requirementCode', 'devStatus', ...LINK_TASK_COLUMNS]);

const RANGE_PADDING_DAYS = 7;
const WEEKEND_DAYS = new Set([0, 6]);

export function taskBoardHierarchy(tasks) {
  const visibleParents = new Set(tasks
    .filter((task) => Number(task.sysIdx || 0) === 0)
    .map((task) => String(task.gid || task.id)));
  return tasks.map((task) => {
    const isChild = Number(task.sysIdx || 0) > 0;
    const parentVisible = visibleParents.has(String(task.gid || task.id));
    return { ...task, hierarchyChild: isChild && parentVisible, hierarchyOrphan: isChild && !parentVisible };
  });
}

export function taskBoardRows(tasks, { groupBy, statuses = [], compare, order } = {}) {
  const ordered = [...tasks];
  if (compare && order) {
    const direction = order === 'ascend' ? 1 : -1;
    const groupLeads = new Map();
    ordered.forEach((task) => {
      const groupId = String(task.gid || task.id);
      const lead = groupLeads.get(groupId);
      if (!lead || Number(task.sysIdx || 0) < Number(lead.sysIdx || 0)) groupLeads.set(groupId, task);
    });
    ordered.sort((left, right) => {
      const leftGroup = String(left.gid || left.id);
      const rightGroup = String(right.gid || right.id);
      if (leftGroup === rightGroup) return Number(left.sysIdx || 0) - Number(right.sysIdx || 0);
      return compare(groupLeads.get(leftGroup), groupLeads.get(rightGroup)) * direction;
    });
  }
  if (!groupBy) return ordered;
  const groups = new Map();
  for (const task of ordered) {
    const key = task[groupBy] || '未设置';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(task);
  }
  return [...groups].flatMap(([key, items]) => [{
    id: `group:${key}`,
    group: true,
    label: groupBy === 'devStatus' ? statuses.find((status) => status.value === key)?.label || key : key,
    count: items.length,
  }, ...items]);
}

export function syncTaskBoardScroll(source, destination, pending = null) {
  if (!destination) return pending;
  // 程序写入 scrollTop 也会触发 scroll 事件，回写时跳过自己造成的那次，避免左右互相拉回造成抖动。
  if (pending && pending.target === source && Math.abs(source.scrollTop - pending.top) <= 1) return null;
  const top = source.scrollTop;
  if (Math.abs(destination.scrollTop - top) > 1) {
    destination.scrollTop = top;
    return { target: destination, top };
  }
  return pending;
}

export function taskBoardDateRange(tasks, dimension) {
  const fields = DATE_DIMENSIONS[dimension] || DATE_DIMENSIONS.dev;
  const dates = tasks.flatMap((task) => fields.map((field) => task[field]).filter(Boolean)).map((value) => dayjs(value)).filter((date) => date.isValid());
  if (!dates.length) return null;
  dates.sort((left, right) => left.valueOf() - right.valueOf());
  return [dates[0].subtract(RANGE_PADDING_DAYS, 'day'), dates.at(-1).add(RANGE_PADDING_DAYS, 'day')];
}

export function taskCalendarDay(date, calendar) {
  const holiday = calendar.days[date.format('YYYY-MM-DD')];
  if (holiday) return { isOffDay: holiday.isOffDay, label: `${holiday.name}${holiday.isOffDay ? '休' : '补班'}` };
  return { isOffDay: WEEKEND_DAYS.has(date.day()), label: '' };
}

export function taskBoardDimensionSorter(dimension) {
  const fields = DATE_DIMENSIONS[dimension] || DATE_DIMENSIONS.dev;
  return (left, right) => {
    const leftTime = dayjs(dimension === 'dev' ? left.sortStartDate || left[fields[0]] : left[fields[0]]).valueOf();
    const rightTime = dayjs(dimension === 'dev' ? right.sortStartDate || right[fields[0]] : right[fields[0]]).valueOf();
    if (!leftTime && !rightTime) return 0;
    if (!leftTime) return 1;
    if (!rightTime) return -1;
    return leftTime - rightTime;
  };
}

export function ganttOverflowDirection(barStart, barEnd, viewportStart, viewportEnd) {
  if (![barStart, barEnd, viewportStart, viewportEnd].every(Number.isFinite)) return null;
  if (barEnd <= viewportStart) return 'left';
  if (barStart >= viewportEnd) return 'right';
  return null;
}
