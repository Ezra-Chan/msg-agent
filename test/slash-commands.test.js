'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

test('斜杠命令按前缀补全并解析参数', async () => {
  const { matchingSlashCommands, parseSlashCommand, SLASH_COMMAND } = await import('../app/renderer/src/utils/slashCommands.mjs');

  assert.deepEqual(matchingSlashCommands('/go').map((item) => item.name), ['/goal']);
  assert.deepEqual(matchingSlashCommands('/compu').map((item) => item.name), ['/computer']);
  assert.equal(parseSlashCommand('/compact').command.id, SLASH_COMMAND.COMPACT);
  assert.equal(parseSlashCommand('/computer 打开备忘录新建一条').command.id, SLASH_COMMAND.COMPUTER);
  assert.equal(parseSlashCommand('/computer 打开备忘录新建一条').argument, '打开备忘录新建一条');
  assert.equal(parseSlashCommand('/goal 完成终端保活').argument, '完成终端保活');
  assert.equal(parseSlashCommand('/unknown'), null);
  assert.equal(parseSlashCommand('普通消息'), null);
});

test('斜杠命令在普通消息提交前分发到功能接口', () => {
  const source = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  assert.ok(source.indexOf('parseSlashCommand(msg)') < source.indexOf('submitMessage(cid'));
  assert.match(source, /compactConversation\(currentConvId\)/);
  assert.match(source, /selectPermissionMode\(nextMode, false\)/);
  assert.match(source, /runTaskReview\(currentConvId, target\.id\)/);
  assert.match(source, /setConversationGoal\(currentConvId,/);
  assert.match(source, /computerUse: true/);
});

test('斜杠命令 /computer 引导开启电脑操作后再执行', () => {
  const source = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  assert.match(source, /command\.id === SLASH_COMMAND\.COMPUTER/);
  assert.match(source, /setConfig\(\{\s*computerUse/);
  assert.match(source, /doSend\(DELIVERY_MODE\.QUEUE, \{ message: argument, skipSlash: true, computerUse: true \}\)/);
  assert.match(source, /options\.computerUse === true/);
  assert.match(source, /command\.id !== SLASH_COMMAND\.COMPUTER \|\| IS_MAC/);
});

test('斜杠命令菜单点击输入区外部后关闭', () => {
  const source = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  assert.match(source, /document\.addEventListener\('pointerdown', handlePointerDown, true\)/);
  assert.match(source, /composerElement\?\.contains\(event\.target\)/);
  assert.match(source, /slashMenuRef\.current\?\.contains\(event\.target\)/);
  assert.match(source, /setDismissedSlashValue\(inputValue\)/);
});
