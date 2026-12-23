'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('需求分组右键支持查看需求并展示右侧详情', () => {
  const list = fs.readFileSync('app/renderer/src/components/ConvList.jsx', 'utf8');
  const app = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');

  assert.match(list, /const openRequirementView = useStore\(\(state\) => state\.openRequirementView\)/);
  assert.match(list, /group\.kind === 'requirement'[\s\S]*?label: '查看需求'/);
  assert.match(list, /key === 'viewRequirement'[\s\S]*?openRequirementView\(group\.requirementId\)/);
  assert.match(app, /className="native-workspace requirement-detail-pane"[\s\S]*?<RequirementDetail id=\{requirementViewId\}/);
});

test('打开需求详情时清空当前会话并切换到需求视图', async () => {
  const { useStore } = await import('../app/renderer/src/store.js');
  useStore.setState({
    currentConv: { id: 'conversation-a' },
    currentConvId: 'conversation-a',
    pendingProjectId: 'project-a',
    requirementViewId: null,
  });

  useStore.getState().openRequirementView('requirement-a');

  assert.equal(useStore.getState().requirementViewId, 'requirement-a');
  assert.equal(useStore.getState().currentConv, null);
  assert.equal(useStore.getState().currentConvId, null);
  assert.equal(useStore.getState().pendingProjectId, undefined);
});
