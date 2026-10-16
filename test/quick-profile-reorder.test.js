'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('moveItem 把指定项移到目标位置，没动或越界时原样返回', async () => {
  const { moveItem } = await import('../app/renderer/src/utils/listReorder.mjs');
  const items = ['a', 'b', 'c', 'd'];

  assert.deepEqual(moveItem(items, 0, 2), ['b', 'c', 'a', 'd']);   // 往后拖
  assert.deepEqual(moveItem(items, 3, 1), ['a', 'd', 'b', 'c']);   // 往前拖
  assert.deepEqual(moveItem(items, 0, 3), ['b', 'c', 'd', 'a']);   // 拖到末尾
  assert.deepEqual(items, ['a', 'b', 'c', 'd'], '不得改动入参');

  // 原样返回(同一个引用)，调用方据此跳过预览刷新和写配置
  for (const [from, to] of [[1, 1], [-1, 2], [0, 9], [9, 0]]) {
    assert.equal(moveItem(items, from, to), items, `${from}→${to} 应原样返回`);
  }
  assert.equal(moveItem(items, 1, null), items);
  assert.equal(moveItem(null, 0, 1), null);

  // 逐步拖动(拖拽过程中每次 hover 都移一格)最终等价于一次性移到位
  let stepwise = items;
  for (const to of [1, 2, 3]) stepwise = moveItem(stepwise, to - 1, to);
  assert.deepEqual(stepwise, moveItem(items, 0, 3));
});

test('常用组合支持拖拽排序：预览顺序落盘、不逐帧写配置', () => {
  const source = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  const section = source.slice(
    source.indexOf('function QuickProfileSettings('),
    source.indexOf('function DefaultExecutionConfiguration('),
  );

  assert.match(section, /draggable/, '需要可拖拽手柄');
  // 手柄上不要挂 Tooltip：悬浮气泡会干扰拖拽手感，顺序提示已经写在上方说明文案里
  assert.ok(!/Tooltip/.test(section), '拖拽手柄不得包 Tooltip');
  assert.match(section, /onDragStart=\{\(event\) => startDrag\(event, index\)\}/);
  assert.match(section, /onDragOver=\{\(event\) => hoverRow\(event, index\)\}/);
  assert.match(section, /onDragEnd=\{endDrag\}/);
  // 拖动中只改本地预览，只有收尾才写配置：hoverRow 内不得调用 onChange
  const hoverRow = section.slice(section.indexOf('const hoverRow ='), section.indexOf('const endDrag ='));
  assert.ok(!/onChange\(/.test(hoverRow), '拖动过程中不得逐帧写配置');
  // 落盘用的是预览出来的顺序，不是 drop 命中的那一行
  assert.match(section, /await onChange\(\{ quickProfiles: next \}\)/);
  assert.match(section, /if \(dragFrom\.current === null\) return;/, 'onDrop 与 onDragEnd 重复触发需要收尾保护');
  // 渲染走预览数组，否则拖动时看不到实时换位
  assert.match(section, /const rows = dragPreview \|\| profiles;/);
  assert.match(section, /\{rows\.map\(\(profile, index\) =>/);
});
