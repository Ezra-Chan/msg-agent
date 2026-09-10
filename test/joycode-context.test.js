'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { buildJoyCodeHint, prepareWorkspace } = require('../lib/dispatcher');

test('.joycode 规则与技能通过上下文注入，不创建引擎目录', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-joycode-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.joycode', 'rules'), { recursive: true });
  fs.mkdirSync(path.join(root, '.joycode', 'skills', 'review'), { recursive: true });
  fs.writeFileSync(path.join(root, '.joycode', 'rules', 'project.md'), '# 项目规则\n');
  fs.writeFileSync(path.join(root, '.joycode', 'skills', 'review', 'SKILL.md'), '# 验收技能\n');

  const hint = buildJoyCodeHint(root);
  assert.match(hint, /\.joycode\/rules\/project\.md/);
  assert.match(hint, /\.joycode\/skills\/review\/SKILL\.md/);

  await prepareWorkspace({ path: root }, {}, root);
  assert.equal(fs.existsSync(path.join(root, '.claude')), false);
  assert.equal(fs.existsSync(path.join(root, '.codex')), false);
});
