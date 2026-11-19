'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-memory-requirement-'));
process.env.MSG_AGENT_DATA = dataDir;
const memory = require('../lib/memory');

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test('需求记忆同时包含项目公共约定和需求专属决策', () => {
  memory.appendMemory('project-a', 'pnpm 约定', null, '约定');
  memory.appendMemory('requirement-a', '退款导出决策', null, '决策');

  const context = memory.readMemoryContext('requirement-a', 'pnpm 退款导出', 'project-a');
  assert.match(context.project, /pnpm/);
  assert.match(context.project, /退款导出/);
  assert.ok(context.project.indexOf('pnpm') < context.project.indexOf('退款导出'));
});
