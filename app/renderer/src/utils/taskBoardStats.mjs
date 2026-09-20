import dayjs from 'dayjs';
import statuses from '../../../task-board/statuses.json' with { type: 'json' };
import statusMilestones from '../../../task-board/status-milestones.json' with { type: 'json' };

const STATUS_LABELS = new Map(statuses.map((item) => [item.value, item.label]));
const TERMINAL_MILESTONE = statusMilestones.find((item) => item.terminal);
const PHASE_MILESTONES = new Map(statusMilestones.filter((item) => !item.terminal).map((item) => [item.status, item]));

export function statusLabel(value) {
  return STATUS_LABELS.get(value) || value || '未设置';
}

function completionOf(task, entry, milestone) {
  const changedAt = dayjs(entry.changedAt);
  const plannedAt = dayjs(task[milestone.dateField]);
  if (!plannedAt.isValid()) return { task, entry, milestone, timing: 'unplanned', days: null };
  const days = plannedAt.startOf('day').diff(changedAt.startOf('day'), 'day');
  return {
    task,
    entry,
    milestone,
    timing: days > 0 ? 'early' : days < 0 ? 'late' : 'onTime',
    days: Math.abs(days),
  };
}

export function taskBoardYearStats(tasks, year = dayjs().year()) {
  const transitions = [];
  const phaseCompletions = [];
  const terminalCompletions = [];

  for (const task of tasks || []) {
    let terminalEntry = null;
    for (const entry of task.statusHistory || []) {
      const changedAt = dayjs(entry.changedAt);
      if (!changedAt.isValid() || changedAt.year() !== year) continue;
      transitions.push({ ...entry, taskId: task.id, requirementName: task.requirementName });

      if (entry.toStatus === TERMINAL_MILESTONE?.status) terminalEntry = entry;
      const milestone = PHASE_MILESTONES.get(entry.toStatus);
      if (milestone) phaseCompletions.push(completionOf(task, entry, milestone));
    }
    if (terminalEntry) terminalCompletions.push(completionOf(task, terminalEntry, TERMINAL_MILESTONE));
  }

  const earlyTasks = terminalCompletions.filter((item) => item.timing === 'early');
  const earlyPhases = phaseCompletions.filter((item) => item.timing === 'early');
  return {
    year,
    transitionCount: transitions.length,
    terminalCompletionCount: terminalCompletions.length,
    earlyTaskCount: earlyTasks.length,
    earlyProjectCount: new Set(earlyTasks.map((item) => item.task.projectName).filter(Boolean)).size,
    onTimeTaskCount: terminalCompletions.filter((item) => item.timing === 'onTime').length,
    lateTaskCount: terminalCompletions.filter((item) => item.timing === 'late').length,
    unplannedTaskCount: terminalCompletions.filter((item) => item.timing === 'unplanned').length,
    earlyTasks,
    phaseCompletionCount: phaseCompletions.length,
    earlyPhaseCount: earlyPhases.length,
    onTimePhaseCount: phaseCompletions.filter((item) => item.timing === 'onTime').length,
    latePhaseCount: phaseCompletions.filter((item) => item.timing === 'late').length,
    unplannedPhaseCount: phaseCompletions.filter((item) => item.timing === 'unplanned').length,
    earlyPhases,
  };
}
