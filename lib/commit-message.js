'use strict';

const git = require('./git-info');
const { PERMISSION_MODE } = require('./permissions');

const MAX_DIFF_CHARS = 60000;

function normalizeCommitMessage(value) {
  const text = String(value || '')
    .replace(/^```(?:text)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const line = text.split(/\r?\n/).map((item) => item.trim()).find(Boolean) || '';
  return line.replace(/^(?:提交信息|commit message)\s*[:：]\s*/i, '').replace(/^['"“”]|['"“”]$/g, '').slice(0, 100);
}

async function collectChanges(cwd) {
  const info = await git.gitInfo(cwd);
  if (!info.isRepo) return { ok: false, error: '当前目录不是 Git 仓库' };
  if (!info.stagedFiles.length) return { ok: false, error: '请先暂存需要提交的改动' };

  let remaining = MAX_DIFF_CHARS;
  const sections = [];
  for (const file of info.stagedFiles) {
    if (remaining <= 0) break;
    const diff = await git.gitStagedFileDiff(cwd, file.path, file.oldPath);
    const section = `文件：${file.path}（${file.status}，+${file.added}/-${file.deleted}）\n${diff || '(无文本差异)'}`;
    const sliced = section.slice(0, remaining);
    sections.push(sliced);
    remaining -= sliced.length;
  }
  return { ok: true, info, diff: sections.join('\n\n') };
}

async function generateCommitMessage(cwd, options = {}) {
  if (typeof options.callEngine !== 'function') throw new Error('缺少提交信息生成器');
  const changes = await collectChanges(cwd);
  if (!changes.ok) return changes;
  const prompt = `请根据以下 Git 改动生成一条简洁、准确的中文提交信息。

要求：
1. 只输出一行提交信息，不要解释、不要 Markdown、不要引号。
2. 使用 Conventional Commits 格式，例如 fix: 修复登录状态同步。
3. 描述整体目的，不要逐个罗列文件，控制在 72 个中文字符以内。

${changes.diff}`;
  const result = await options.callEngine(options.engine, prompt, {
    cwd,
    model: options.model || null,
    effort: options.effort || 'low',
    permissionMode: PERMISSION_MODE.READ_ONLY,
    allowedTools: [],
    disallowedTools: ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'],
    timeoutMs: 120000,
  });
  const message = normalizeCommitMessage(result?.result);
  return message ? { ok: true, message } : { ok: false, error: '未能生成有效的提交信息' };
}

module.exports = { collectChanges, generateCommitMessage, normalizeCommitMessage };
