'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { looksLikeActionPreamble } = require('../lib/task-completion');

test('识别只描述下一步、尚未开始执行的回复', () => {
  assert.equal(looksLikeActionPreamble('我先核对分支与工作区，并结合截图定位“自动停掉”的触发链路。'), true);
  assert.equal(looksLikeActionPreamble('我会先检查相关代码，再定位异常结束的原因。'), true);
  assert.equal(looksLikeActionPreamble('我会按功能链路审查现有实现，对照阶段、版本与安全边界逐项给出满足度和证据。'), true);
  assert.equal(looksLikeActionPreamble('我将结合现有测试逐项核对实现情况。'), true);
  assert.equal(looksLikeActionPreamble("I'll first inspect the execution path and trace the completion handling."), true);
  assert.equal(looksLikeActionPreamble('Let me inspect the repository and trace the completion flow.'), true);
});

test('完成结果和待确认回复不会被误判为准备说明', () => {
  assert.equal(looksLikeActionPreamble('已定位问题并完成修复，所有测试通过。'), false);
  assert.equal(looksLikeActionPreamble('我先检查了配置，确认当前设置正确，不需要修改。'), false);
  assert.equal(looksLikeActionPreamble('我已审查现有实现，结论是当前方案满足要求。'), false);
  assert.equal(looksLikeActionPreamble('[[NEEDS_INPUT: 是否继续修改？ | 选项: 继续 | 停止]]'), false);
  assert.equal(looksLikeActionPreamble('- 检查完成\n- 测试通过'), false);
});
