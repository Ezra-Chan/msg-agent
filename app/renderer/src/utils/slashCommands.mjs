export const SLASH_COMMAND = Object.freeze({
  GOAL: 'goal',
  PLAN: 'plan',
  COMPUTER: 'computer',
  REVIEW: 'review',
  COMPACT: 'compact',
});

export const SLASH_COMMANDS = Object.freeze([
  { id: SLASH_COMMAND.GOAL, name: '/goal', description: '设置一个持续目标', acceptsArgument: true },
  { id: SLASH_COMMAND.PLAN, name: '/plan', description: '切换只读规划模式' },
  { id: SLASH_COMMAND.COMPUTER, name: '/computer', description: '操作桌面应用：点按、输入、滚动', acceptsArgument: true },
  { id: SLASH_COMMAND.REVIEW, name: '/review', description: '验收最近完成的任务' },
  { id: SLASH_COMMAND.COMPACT, name: '/compact', description: '压缩当前会话上下文' },
]);

export function matchingSlashCommands(value) {
  const match = String(value || '').match(/^\/[^\s]*$/);
  if (!match) return [];
  const query = match[0].toLowerCase();
  return SLASH_COMMANDS.filter((command) => command.name.startsWith(query) && command.name !== query);
}

export function parseSlashCommand(value) {
  const match = String(value || '').trim().match(/^\/([a-z-]+)(?:\s+([\s\S]*))?$/i);
  if (!match) return null;
  const command = SLASH_COMMANDS.find((item) => item.id === match[1].toLowerCase());
  return command ? { command, argument: String(match[2] || '').trim() } : null;
}
