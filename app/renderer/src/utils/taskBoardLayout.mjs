export function taskBoardRows(tasks, { groupBy, statuses, compare, order } = {}) {
  const ordered = [...tasks];
  if (compare && order) {
    ordered.sort((left, right) => compare(left, right) * (order === 'ascend' ? 1 : -1));
  } else {
    ordered.sort((left, right) => {
      const leftTime = dayjs(left.startDate).valueOf();
      const rightTime = dayjs(right.startDate).valueOf();
      if (!leftTime && !rightTime) return 0;
      if (!leftTime) return 1;
      if (!rightTime) return -1;
      return leftTime - rightTime;
    });
  }
  if (!groupBy) return ordered;
  const groups = new Map();
  for (const task of ordered) {
    const key = task[groupBy] || '未设置';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(task);
  }
  return [...groups].flatMap(([key, items]) => [{ id: `group:${key}`, group: true, label: groupBy === 'devStatus' ? statuses.find((status) => status.value === key)?.label || key : key, count: items.length }, ...items]);
}

export function syncTaskBoardScroll(source, destination) {
  if (destination && Math.abs(destination.scrollTop - source.scrollTop) > 1) destination.scrollTop = source.scrollTop;
}
import dayjs from 'dayjs';

export const DATE_DIMENSIONS = Object.freeze({ dev: ['startDate', 'deadline'], debug: ['debugStartDate', 'debugEndDate'], test: ['testStartDate', 'testEndDate'], release: ['releaseDate', 'releaseDate'] });
export const INLINE_TASK_COLUMNS = new Set(['requirementCode', 'devStatus', 'docLink', 'apiDocLink', 'highFidelityLink']);
const RANGE_PADDING_DAYS = 7;
const WEEKEND_DAYS = new Set([0, 6]);

export function taskBoardDateRange(tasks, dimension) {
  const fields = DATE_DIMENSIONS[dimension] || DATE_DIMENSIONS.dev;
  const dates = tasks.flatMap((task) => fields.map((field) => task[field]).filter(Boolean)).map((value) => dayjs(value).startOf('day')).filter((date) => date.isValid());
  if (!dates.length) return null;
  dates.sort((left, right) => left.valueOf() - right.valueOf());
  return [dates[0].subtract(RANGE_PADDING_DAYS, 'day'), dates.at(-1).add(RANGE_PADDING_DAYS, 'day')];
}

export function taskCalendarDay(date, calendar) {
  const holiday = calendar.days[date.format('YYYY-MM-DD')];
  if (holiday) return { isOffDay: holiday.isOffDay, label: `${holiday.name}${holiday.isOffDay ? ' · 休息' : ' · 补班'}` };
  const isOffDay = WEEKEND_DAYS.has(date.day());
  return { isOffDay, label: isOffDay ? '周末' : '工作日' };
}

export function taskBoardDimensionSorter(dimension) {
  const fields = DATE_DIMENSIONS[dimension] || DATE_DIMENSIONS.dev;
  return (left, right) => {
    const leftTime = dayjs(left[fields[0]]).valueOf();
    const rightTime = dayjs(right[fields[0]]).valueOf();
    if (!leftTime && !rightTime) return 0;
    if (!leftTime) return 1;
    if (!rightTime) return -1;
    return leftTime - rightTime;
  };
}
