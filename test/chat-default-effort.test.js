'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('新任务优先展示设置中的默认推理强度', () => {
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');

  assert.match(chat, /pendingEffort !== undefined \? pendingEffort : cfg\?\.defaultEffort/);
  assert.match(chat, /effortForEngine\(effEngineSel, currentEffort\) \|\| cliEffort/);
});

test('会话选择器完全展示文字，空间不足时换行而非截断', () => {
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(chat, /<span className="composer-engine-model-trigger">[\s\S]*?<Button[\s\S]*?className="composer-engine-model"/);
  assert.match(styles, /\.composer-toolbar\s*\{[^}]*flex-wrap:\s*wrap;[^}]*\}/);
  // 选择器不参与收缩，内容多时由工具栏换行让出整行
  assert.match(styles, /\.composer-engine-model-trigger\s*\{[^}]*flex:\s*0 0 auto;[^}]*max-width:\s*100%;[^}]*\}/);
  assert.doesNotMatch(styles, /\.composer-engine-model-trigger\s*\{[^}]*max-width:\s*min\(360px/);
  assert.doesNotMatch(styles, /\.composer-engine-model-trigger\s*\{[^}]*max-width:\s*52vw/);
  assert.match(styles, /\.composer-card \.composer-engine-model\s*\{[^}]*width:\s*max-content;[^}]*max-width:\s*100%;[^}]*\}/);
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
