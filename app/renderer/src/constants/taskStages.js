import stages from '../../../../lib/task-stages.json' with { type: 'json' };

export const TASK_STAGE = Object.freeze(stages);

const PROGRESS_STAGES = new Set([
  TASK_STAGE.ACTIVITY,
  TASK_STAGE.TEXT,
  TASK_STAGE.SESSION,
  TASK_STAGE.USAGE,
  TASK_STAGE.WARN,
  TASK_STAGE.TODOS,
  TASK_STAGE.MEMORY_HIT,
  TASK_STAGE.WORKER,
]);

export function advanceTaskStage(currentStage, stage) {
  return PROGRESS_STAGES.has(stage) ? currentStage : stage;
}
