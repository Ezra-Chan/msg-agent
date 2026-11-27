import { Tag } from 'antd';

export const REQUIREMENT_STATUS = Object.freeze({
  RUNNING: 'running',
  WAITING: 'waiting',
  ARCHIVED: 'archived',
  READY: 'ready',
  DRAFT: 'draft',
});

const STATUS_VIEW = {
  [REQUIREMENT_STATUS.RUNNING]: { text: '运行中', color: 'blue' },
  [REQUIREMENT_STATUS.WAITING]: { text: '等待执行', color: 'blue' },
  [REQUIREMENT_STATUS.ARCHIVED]: { text: '已归档' },
  [REQUIREMENT_STATUS.READY]: { text: '可开发', color: 'green' },
  [REQUIREMENT_STATUS.DRAFT]: { text: '待开发' },
};

// 单仓库需求没有 workspaces 数组，仓库信息直接挂在记录本身。
export function requirementEntriesOf(record) {
  return record?.workspaces?.length ? record.workspaces : record?.cwd && record?.branch ? [record] : [];
}

export function requirementStatus(record) {
  if (record.executing) return REQUIREMENT_STATUS.RUNNING;
  if (record.waiting) return REQUIREMENT_STATUS.WAITING;
  if (record.archived) return REQUIREMENT_STATUS.ARCHIVED;
  return record.ready ? REQUIREMENT_STATUS.READY : REQUIREMENT_STATUS.DRAFT;
}

export function RequirementStatusTag({ record }) {
  const view = STATUS_VIEW[requirementStatus(record)];
  return <Tag color={view.color}>{view.text}</Tag>;
}
