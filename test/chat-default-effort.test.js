'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('新任务优先展示设置中的默认推理强度', () => {
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');

  assert.match(chat, /pendingEffort !== undefined \? pendingEffort : cfg\?\.defaultEffort/);
  assert.match(chat, /effortForEngine\(effEngineSel, currentEffort\) \|\| cliEffort/);
});

test('会话选择器在窄工具栏仍保持可读宽度，并完整展示文字', () => {
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(chat, /<span className="composer-engine-model-trigger">[\s\S]*?<Button[\s\S]*?className="composer-engine-model"/);
  assert.match(styles, /\.composer-toolbar\s*\{[^}]*flex-wrap:\s*wrap;[^}]*\}/);
  // 右侧不能收缩到逐字竖排；空间不足时选择器与发送按钮可各自换行
  assert.match(styles, /\.composer-toolbar__right\s*\{[^}]*flex-wrap:\s*wrap;[^}]*min-width:\s*min\(100%, 240px\);[^}]*\}/);
  assert.match(styles, /\.composer-card \.ant-dropdown-trigger\s*\{[^}]*width:\s*34px;[^}]*flex:\s*0 0 auto;[^}]*\}/);
  assert.match(styles, /\.composer-card \.composer-engine-model-trigger\s*\{[^}]*width:\s*max-content;[^}]*height:\s*auto;[^}]*flex:\s*0 1 auto;[^}]*max-width:\s*100%;[^}]*\}/);
  assert.doesNotMatch(styles, /\.composer-card \.composer-engine-model-trigger\s*\{[^}]*max-width:\s*min\(360px/);
  assert.doesNotMatch(styles, /\.composer-card \.composer-engine-model-trigger\s*\{[^}]*max-width:\s*52vw/);
  assert.match(styles, /\.composer-card \.composer-engine-model\s*\{[^}]*width:\s*max-content;[^}]*max-width:\s*100%;[^}]*height:\s*auto;[^}]*flex:\s*0 1 auto;[^}]*\}/);
  // 文字不再截断：可换行完整展示
  assert.match(styles, /\.composer-engine-model__text\s*\{[^}]*white-space:\s*normal;[^}]*word-break:\s*break-word;[^}]*\}/);
  assert.doesNotMatch(styles, /\.composer-engine-model__text\s*\{[^}]*text-overflow:\s*ellipsis;[^}]*\}/);
});

test('会话选择器右键应用常用组合的引擎、模型和推理强度', () => {
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');

  assert.match(settings, /4 · 常用组合[\s\S]*?添加组合/);
  assert.match(settings, /quickProfiles: profiles\.map\([\s\S]*?engine,[\s\S]*?model: modelForEngine\([\s\S]*?effort: effortForEngine/);
  assert.match(chat, /trigger=\{\['contextMenu'\]\}[\s\S]*?items: quickProfileMenuItems/);
  assert.match(chat, /trigger=\{\['click'\]\}[\s\S]*?items: engineModelMenuItems/);
  assert.match(chat, /async function selectQuickProfile\(key\)[\s\S]*?setPendingEngine\(profile\.engine\);[\s\S]*?setPendingModel\(profile\.model\);[\s\S]*?setPendingEffort\(effort\)/);
  assert.match(chat, /async function selectQuickProfile\(key\)[\s\S]*?setConvEngine\(currentConvId, profile\.engine\);[\s\S]*?setConvModel\(currentConvId, profile\.model \|\| null\);[\s\S]*?setConvEffort\(currentConvId, effort \|\| null\)/);
});
