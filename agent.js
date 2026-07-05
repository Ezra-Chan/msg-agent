#!/usr/bin/env node
'use strict';
const readline = require('readline');
const { processMessage, processChatLog } = require('./lib/pipeline');
const { notifyResult } = require('./lib/notify');

function parseArgs(argv) {
  const opts = { execute: false, yes: false, message: null, notify: false, chat: false };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--execute' || a === '-e') opts.execute = true;
    else if (a === '--yes' || a === '-y') opts.yes = true;
    else if (a === '--notify' || a === '-n') opts.notify = true;
    else if (a === '--chat' || a === '-c') opts.chat = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else rest.push(a);
  }
  if (rest.length) opts.message = rest.join(' ');
  return opts;
}

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    let data = '';
    process.stdin.on('data', (c) => { data += c; });
    process.stdin.on('end', () => resolve(data.trim()));
  });
}

function confirm(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (ans) => { rl.close(); resolve(/^y(es)?$/i.test(ans.trim())); });
  });
}

// 打印路由结果
function printDecision(decision) {
  console.log('路由结果:');
  console.log('  项目:      ', decision.projectId || '(未匹配)');
  if (decision.targetBranch) console.log('  切换分支:  ', decision.targetBranch);
  console.log('  任务类型:  ', decision.taskType);
  console.log('  写操作:    ', decision.isWrite ? '是' : '否');
  console.log('  置信度:    ', decision.confidence);
  console.log('  任务指令:  ', decision.taskDescription);
  if (decision.relatedNote) console.log('  🔗 联动提示:', decision.relatedNote);
  console.log('  理由:      ', decision.reason);
  if (decision._warning) console.log('  ⚠️  警告:  ', decision._warning);
  console.log();
}

const HELP = `消息驱动的多项目自动化 Agent

用法:
  node agent.js "<消息内容>"           # 路由并 dry-run 打印执行计划（默认，不真跑）
  echo "<消息>" | node agent.js         # 从 stdin 读消息
  node agent.js "<消息>" --execute      # 真正拉起 subAgent 执行（写操作会二次确认）
  node agent.js "<消息>" -e -y          # 执行且跳过确认（慎用）

选项:
  -e, --execute   真正执行（默认只 dry-run）
  -y, --yes       跳过写操作二次确认
  -n, --notify    完成后发桌面通知（点击可打开归档）
  -c, --chat      把输入当作聊天记录，先抽取多个任务再逐个处理
  -h, --help      显示帮助

监听模式（自动接入）:
  node watch.js                         # 监听 inbox/ 文件夹，自动处理投递进来的消息`;

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(HELP); return; }

  const message = opts.message || (await readStdin());
  if (!message) { console.error('没有收到消息内容。\n\n' + HELP); process.exit(1); }

  console.log('收到消息:', message);
  console.log('正在路由…\n');

  // 写操作/脚手架的交互确认回调（仅执行模式且未 -y 时生效）
  const onConfirm = (opts.execute && !opts.yes)
    ? async (decision) => {
        const target = decision.scaffoldRule ? decision.scaffoldRule.createIn : decision.project.path;
        const what = decision.scaffoldRule ? '用脚手架创建新应用' : '涉及写操作';
        return confirm(`⚠️  该任务${what}，将在 ${target} 执行。确认继续? (y/N) `);
      }
    : null;

  // 聊天记录模式：先抽取多任务，再逐个处理
  if (opts.chat) {
    console.log('从聊天记录抽取任务中…\n');
    const { tasks, results, error } = await processChatLog(message, {
      execute: opts.execute, allowWrite: true, onConfirm, source: 'cli-chat',
    });
    if (error) { console.error('抽取失败:', error); process.exit(1); }
    if (!tasks.length) { console.log('没从聊天记录里识别出任务。'); return; }
    console.log(`识别出 ${tasks.length} 个任务:`);
    tasks.forEach((t, i) => console.log(`  ${i + 1}. ${t}`));
    console.log();
    results.forEach((r, i) => {
      console.log(`── 任务 ${i + 1} ──`);
      if (r.decision) console.log('  项目:', r.decision.projectId || '(未匹配)', '| 状态:', r.status);
      else console.log('  状态:', r.status);
      if (r.file) console.log('  归档:', r.file);
    });
    if (opts.notify) { try { await notifyResult({ status: 'executed', decision: { taskDescription: `批量处理 ${tasks.length} 个任务` } }, message); } catch (e) {} }
    return;
  }

  const r = await processMessage(message, {
    execute: opts.execute,
    allowWrite: true,
    onConfirm,
    source: 'cli',
  });

  if (r.status === 'route_error') { console.error('路由失败:', r.reason); process.exit(1); }
  printDecision(r.decision);

  switch (r.status) {
    case 'scaffold': {
      const sr = r.decision.scaffoldRule;
      console.log('🆕 识别为「新建应用」:');
      console.log('   类型:    ', sr.name);
      console.log('   创建位置:', sr.createIn);
      console.log('   命令:    ', sr.command);
      console.log('   参考文档:', sr.doc, '\n');
      console.log('[dry-run] 未加 --execute，仅打印计划。');
      console.log(`         如需执行: node agent.js "${message}" --execute`);
      break;
    }
    case 'no_match':
      console.log('未匹配到合适的项目，已停止（请检查 projects.json 描述，或在消息中显式指定项目）。');
      break;
    case 'low_confidence':
      console.log('路由置信度过低（<0.5），出于安全已停止。若确认无误可手动指定项目。');
      break;
    case 'routed_only':
      console.log('[dry-run] 未加 --execute，仅打印计划，不实际执行。');
      console.log(`         如需执行: node agent.js "${message}" --execute`);
      break;
    case 'skipped_write':
      console.log('已取消。');
      break;
    case 'needs_input':
      console.log('🙋 subAgent 需要你拍板才能继续：');
      (r.questions || []).forEach((q, i) => console.log(`  ${i + 1}. ${q}`));
      console.log('\n补充上面的信息后重新发一次即可。');
      if (r.file) console.log('📄 详情已归档:', r.file);
      break;
    case 'executed':
      if (r.prepSteps && r.prepSteps.length) {
        console.log('执行前准备:');
        r.prepSteps.forEach((s) => console.log('  ·', s));
        console.log();
      }
      console.log('=== subAgent 执行结果 ===');
      console.log(r.result);
      console.log('\n(权限模式:', r.permissionMode || 'n/a', '| session:', r.sessionId || 'n/a', ')');
      if (r.file) console.log('\n📄 结果已归档:', r.file);
      break;
    case 'dispatch_error':
      console.error('执行失败:', r.reason);
      if (opts.notify) { try { await notifyResult(r, message); } catch (e) {} }
      process.exit(1);
  }

  // 结果回传（CLI 需 --notify 开启）
  if (opts.notify) { try { await notifyResult(r, message); } catch (e) {} }
}

main();

