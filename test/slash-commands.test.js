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
  assert.match(source, /doSend\(DELIVERY_MODE\.QUEUE, \{ message: argument, skipSlash: true, computerUse: true, slashCommand: SLASH_COMMAND\.COMPUTER \}\)/);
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

test('斜杠命令发起的消息在消息流里带上命令标识', () => {
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const rendererStore = fs.readFileSync('app/renderer/src/store.js', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  const libStore = fs.readFileSync('lib/store.js', 'utf8');

  // /computer 队列项与消息都带 slashCommand
  assert.match(chat, /slashCommand: SLASH_COMMAND\.COMPUTER/);
  assert.match(chat, /slashCommand: options\.slashCommand \|\| null/);
  assert.match(chat, /<SlashCommandTag id=\{slashCommand\}/);
  assert.match(rendererStore, /const slashCommand = options\.slashCommand \|\| null/);
  assert.match(rendererStore, /slashCommand: item\.slashCommand \|\| null/);
  assert.match(main, /slashCommand: normalizeSlashCommandId\(extraOpts\.slashCommand\)/);
  assert.match(libStore, /slashCommand: msg\.slashCommand \|\| null/);

  // /goal /compact /plan /review 这类无任务消息的命令也落一条带命令标识的记录
  assert.match(chat, /recordSlashCommand\(SLASH_COMMAND\.COMPACT/);
  assert.match(chat, /recordSlashCommand\(SLASH_COMMAND\.GOAL/);
  assert.match(main, /'conv:appendSlashCommand'/);
  assert.match(main, /commandOnly: true/);
});

test('每一个斜杠命令都会在消息流里带上工具标识', async () => {
  const { SLASH_COMMANDS, SLASH_COMMAND } = await import('../app/renderer/src/utils/slashCommands.mjs');
  const source = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  for (const command of SLASH_COMMANDS) {
    if (command.id === SLASH_COMMAND.COMPUTER) {
      assert.match(source, /slashCommand: SLASH_COMMAND\.COMPUTER/, 'computer 由真实任务消息承载命令标识');
    } else {
      assert.match(
        source,
        new RegExp(`recordSlashCommand\\(SLASH_COMMAND\\.${command.id.toUpperCase()}`),
        `${command.name} 需要记录命令标识`,
      );
    }
  }
});
