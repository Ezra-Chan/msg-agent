'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { callClaude, usageToContextTokens } = require('./claude');
const { loadRegistry } = require('./router');

// subAgent 一律走 --strict-mcp-config 隔离用户全局的 MCP(否则 6 个全局 server 全量加载，
// 光工具定义就吃掉起点约 19k token，是"没问几句上下文就满"的主因)。这里显式声明本项目真正要用的 server：
// - codegraph：本项目主推的查码工具(mcp__codegraph_*)，只 +3.6k，默认挂
// - chrome-devtools：仅截图任务按需加(定义须与全局一致，用 volta 锁 node 版本，否则 strict 下起不来)
// - joyspace：通用会话按需加
const MCP_DEFS = {
  codegraph: { type: 'stdio', command: 'codegraph', args: ['serve', '--mcp'] },
  'chrome-devtools': { command: 'volta', args: ['run', '--node', '20.20.2', 'npx', '-y', 'chrome-devtools-mcp@latest'] },
  joyspace: { command: 'volta', args: ['run', '--node', '20.20.2', 'npx', '-y', '--registry=http://registry.m.jd.com', '@jd/joyspace-mcp@latest'] },
};

// 检测"工具调用被当纯文本吐出后戛然而止"的退化输出。
// 上下文接近满时，claude 不再真正触发工具，而是把 <function_calls>...</invoke> 这类
// XML 调用标记当普通文本打印出来，然后本轮就结束了——任务其实没执行完、也没有真正的收尾回复。
// 特征：结尾残留 antml/function_calls/invoke/parameter 这类标记(可能未闭合)。命中即认为需要压缩后续跑。
function looksTruncatedByToolText(text) {
  const s = String(text || '').trimEnd();
  if (!s) return false;
  // 只看结尾一小段。退化的本质是"最后一个动作是打印工具调用标记，然后就没了"——
  // 所以只认【以标记结尾】这个信号：正常散文无论怎么讲解 <invoke>，都会用正常文字(句号/说明)收尾，
  // 不会恰好停在标记上。据此几乎零误伤。
  const tail = s.slice(-200);
  // 以 <invoke ...>、</invoke>、<parameter ...>、</parameter>、<function_calls>、</function_calls>
  // (含 antml: 前缀，开/闭标签均可)结尾 → 判为工具调用被吐成文本后中断
  return /<\/?(antml:)?(invoke|function_calls|parameter)\b[^>]*>\s*$/i.test(tail) ||
         /<(antml:)?(invoke|function_calls|parameter)\b[^>]*$/i.test(tail);  // 标签开了一半就断
}

// 流式实时检测:在 assistant 文本块里发现"成型的工具调用标记被当文本吐出"就返回 true。
// 比 looksTruncatedByToolText 更早、更宽松——不必等整轮结束、也不必在结尾:只要文本流里冒出
// <function_calls>/<invoke ...> 这类标记(退化的明确信号),就当场判定,好让上层立刻 abort 止损。
// 用完整开标签(要求有 > 或后跟属性)避免误伤"我会用 <invoke> 调用"这类正常讲解——那种通常成对闭合且被文字包围，
// 而退化是"独立吐出一个开标签就再没有正常收尾"。这里只认 function_calls 开标签或 invoke 开标签(带 name 属性最典型)。
function streamLooksDegraded(text) {
  const s = String(text || '');
  if (!s) return false;
  return /<(antml:)?function_calls>/i.test(s) ||
         /<(antml:)?invoke\b[^>]*name\s*=/i.test(s);
}

// 把任务清单里"未完成"(pending/in_progress)的项渲染成 checklist 文本，注入续跑 prompt。
// 压缩后历史被摘要，模型容易忘记剩什么没做——把清单显式喂回去，让它照着干，别猜。
function renderPendingTodos(items) {
  const pend = (items || []).filter((t) => t.status === 'pending' || t.status === 'in_progress');
  if (!pend.length) return '';
  const lines = pend.map((t) => `- [${t.status === 'in_progress' ? '进行中' : '待办'}] ${t.subject}`);
  return `\n\n以下是之前记录的、尚未完成的任务清单，请照着继续（已完成的不要重做）：\n${lines.join('\n')}`;
}

// 生成一个 shouldStop 探针(供 callClaude 流式逐事件调用)。每轮需独立 new 一个(内含本轮文本累积状态)。
// 返回非空原因即请求 callClaude 当场 SIGKILL 当前轮、优雅收尾，让上层压缩后续跑。两种触发：
//   'degraded'  文本流里冒出成型工具标记(退化的明确信号)——第一时间止损，不等整轮 end_turn 才发现;
//   'ctx-high'  本轮上下文占用超软上限 且 还有未完成任务——预防式:趁没写满先压缩，避免滑向退化。
//               (任务已近收尾/无待办时不触发，避免误杀正常结束。)
function makeStopProbe(todos, softLimit) {
  let curText = '';
  return (evt) => {
    if (!evt || evt.type !== 'assistant' || !evt.message) return null;
    const blocks = Array.isArray(evt.message.content) ? evt.message.content : [];
    for (const b of blocks) if (b && b.type === 'text' && b.text) curText += b.text;
    if (streamLooksDegraded(curText)) return 'degraded';
    const u = evt.message.usage;
    if (u && softLimit) {
      const used = (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
      const hasPending = todos.items.some((t) => t.status === 'pending' || t.status === 'in_progress');
      if (used > softLimit && hasPending) return 'ctx-high';
    }
    return null;
  };
}


// 流式事件 → 前端进度的统一处理器。首轮与续跑共用，保证两者行为一致(实时 token / 任务清单 / 活动明细)。
function makeStreamHandler(todos, recentActs, onStage) {
  return (evt) => {
    if (evt && evt.type === 'assistant' && evt.message && evt.message.usage && onStage) {
      const u = evt.message.usage;
      onStage('usage', { tokensUsed: (Number(u.input_tokens) || 0) + (Number(u.output_tokens) || 0) });
    }
    if (todos.apply(evt) && onStage) onStage('todos', { items: todos.items.slice() });
    const act = describeEvent(evt);
    if (act && onStage) {
      if (act.kind === 'text') onStage('text', { text: act.label });
      else { recentActs.push(act.label); if (recentActs.length > 5) recentActs.shift(); onStage('activity', act); }
    }
  };
}

// 免得它跟续跑的输出拼在一起在界面上显示成一堆乱码 XML。
function stripTruncatedTail(text) {
  const s = String(text || '');
  // 从最后一个 <function_calls> 或 <invoke 开始的内容都视为残缺工具调用，截断掉
  const idxFc = s.search(/<(antml:)?function_calls>/i);
  const idxInv = s.search(/<(antml:)?invoke\b/i);
  const cands = [idxFc, idxInv].filter((i) => i >= 0);
  if (cands.length) return s.slice(0, Math.min(...cands)).trimEnd();
  return s.trimEnd();
}

// 清洗长上下文退化时蹦出的无意义占位词(如凭空出现的 "course"、"课件")。
// 保守清洗，只删几乎不可能是正文的形态，避免误删正常句子(比如任务本身在讲"课件系统")：
//  - 独占一行的 course / 课件(整行仅该词)
//  - 行内被空白包围的孤立英文词 course(词边界，不碰 coursework/discourse；中文"课件"因无词边界不做行内清洗)
function cleanDegradedWords(text) {
  let s = String(text || '');
  if (!s) return s;
  s = s.replace(/^[ \t]*(?:course|课件)[ \t]*\n?/gim, '');   // 独占一行(含该行换行一起删)
  s = s.replace(/(^|\s)course(?=\s|$)/gi, '$1');             // 行内孤立英文词，保留前导空白
  s = s.replace(/[ \t]{2,}/g, ' ');                          // 合并清洗后产生的连续空格
  s = s.replace(/\n{3,}/g, '\n\n');                          // 收敛连续空行
  return s.trimEnd();
}

// 把 claude stream-json 的一行事件转成给用户看的活动进度 {kind, label}。
// 返回 null 表示这条事件不用展示。kind: 'tool'（正在用某工具）| 'text'（agent 阶段性说话）
function describeEvent(evt) {
  if (!evt || !evt.type) return null;
  // assistant 消息：可能含 tool_use（正在调工具）或 text（阶段性回复）
  if (evt.type === 'assistant') {
    const content = (evt.message && evt.message.content) || [];
    for (const c of content) {
      if (c.type === 'tool_use') {
        return { kind: 'tool', label: toolLabel(c.name, c.input || {}) };
      }
    }
    // 只取 text（放在 tool_use 之后判断，优先展示工具动作）。text 不截断——供段级流式完整回复。
    for (const c of content) {
      if (c.type === 'text' && c.text && c.text.trim()) {
        return { kind: 'text', label: c.text.trim() };
      }
    }
  }
  return null;
}

// 任务清单跟踪器：累积 subAgent 的 TaskCreate/TaskUpdate(或一次性 TodoWrite)，维护完整清单。
// 用法：const tt = makeTodoTracker(); tt.apply(evt) 返回 true 表示清单有变化，tt.items 取当前清单。
function makeTodoTracker() {
  const items = [];       // { id, subject, status }  status: pending|in_progress|completed
  let seq = 0;
  return {
    items,
    apply(evt) {
      if (!evt || evt.type !== 'assistant') return false;
      const content = (evt.message && evt.message.content) || [];
      let changed = false;
      for (const c of content) {
        if (c.type !== 'tool_use') continue;
        const inp = c.input || {};
        if (c.name === 'TaskCreate') {
          seq += 1;
          items.push({ id: String(seq), subject: inp.subject || inp.description || `任务${seq}`, status: 'pending' });
          changed = true;
        } else if (c.name === 'TaskUpdate') {
          const it = items.find((x) => x.id === String(inp.taskId));
          if (it) {
            if (inp.status && inp.status !== 'deleted') it.status = inp.status;
            if (inp.status === 'deleted') { const i = items.indexOf(it); if (i >= 0) items.splice(i, 1); }
            if (inp.subject) it.subject = inp.subject;
            changed = true;
          }
        } else if (c.name === 'TodoWrite' && Array.isArray(inp.todos)) {
          // 一次性 todos 数组：整表覆盖
          items.length = 0;
          for (const t of inp.todos) items.push({ id: String(items.length + 1), subject: t.content || t.subject || '', status: t.status || 'pending' });
          changed = true;
        }
      }
      return changed;
    },
  };
}

// 工具名 + 关键参数 → 一句中文进度，如 "编辑 renderer.js"、"执行 npm test"
function toolLabel(name, input) {
  const base = (p) => { try { return String(p).split('/').filter(Boolean).pop() || p; } catch (e) { return p; } };
  switch (name) {
    case 'Read': return `读取 ${base(input.file_path || input.path || '')}`;
    case 'Edit': return `编辑 ${base(input.file_path || '')}`;
    case 'Write': return `写入 ${base(input.file_path || '')}`;
    case 'NotebookEdit': return `编辑 ${base(input.notebook_path || '')}`;
    case 'Bash': {
      const cmd = String(input.command || '').replace(/\s+/g, ' ').trim();
      return `执行 ${cmd.slice(0, 50)}${cmd.length > 50 ? '…' : ''}`;
    }
    case 'Grep': return `搜索 “${String(input.pattern || '').slice(0, 30)}”`;
    case 'Glob': return `查找 ${String(input.pattern || '')}`;
    case 'Task': return `启动子 agent`;
    case 'WebFetch': return `抓取网页`;
    case 'WebSearch': return `联网搜索 “${String(input.query || '').slice(0, 24)}”`;
    case 'TaskCreate': return `新增任务`;
    case 'TaskUpdate': return `更新任务状态`;
    case 'TodoWrite': return `更新任务清单`;
    default: return `调用 ${name}`;
  }
}

// 在目录里跑一条命令，返回 {code, stdout, stderr}
// 双重超时：execFile 自带 timeout + Promise 兜底(防子进程 hang 导致回调不触发)
function run(cmd, args, cwd, timeoutMs = 120000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r) => { if (!settled) { settled = true; resolve(r); } };
    const child = execFile(cmd, args, { cwd, timeout: timeoutMs, env: process.env }, (err, stdout, stderr) => {
      finish({ code: err ? (err.code || 1) : 0, stdout: stdout || '', stderr: stderr || '' });
    });
    // 兜底：超时后强杀并返回，防止永久挂起
    const hard = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) {}
      finish({ code: 124, stdout: '', stderr: `命令超时被强杀(${timeoutMs + 5000}ms): ${cmd}` });
    }, timeoutMs + 5000);
    hard.unref && hard.unref();
  });
}

// 执行前准备工作区：按需切分支 + sync codegraph 索引。
// 返回 { steps: [...], hasCodegraph }。若遇到未提交改动等风险，抛错中止。
// workdir 覆盖 project.path（用于 backup 副本目录）
// onStep(text)：每完成一步实时上报（用于 UI 分阶段进度）
async function prepareWorkspace(project, decision, workdir, onStep) {
  const cwd = workdir || project.path;
  const steps = [];
  const pushStep = (text) => { steps.push(text); if (onStep) { try { onStep(text); } catch (e) {} } };

  // 1. 需要切分支（仅 front-utils 这类分支即插件的库）
  if (decision.targetBranch) {
    const cur = await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
    const curBranch = cur.stdout.trim();
    if (curBranch === decision.targetBranch) {
      pushStep(`已在目标分支「${decision.targetBranch}」，无需切换`);
    } else {
      // 有未提交改动就中止，绝不硬切/stash（用户选择：中止提醒）
      const st = await run('git', ['status', '--porcelain'], cwd);
      if (st.stdout.trim()) {
        throw new Error(
          `目标项目有未提交改动，为避免切分支冲突已中止。\n` +
          `  项目: ${cwd}\n  当前分支: ${curBranch} → 需切到: ${decision.targetBranch}\n` +
          `  请先手动提交或 stash 这些改动，再重试：\n${st.stdout.trim().split('\n').map(l => '    ' + l).join('\n')}`
        );
      }
      const co = await run('git', ['checkout', decision.targetBranch], cwd);
      if (co.code !== 0) {
        throw new Error(`切换分支失败: git checkout ${decision.targetBranch}\n${co.stderr.trim()}`);
      }
      pushStep(`已从「${curBranch}」切换到「${decision.targetBranch}」`);
    }
  }

  // 2. sync codegraph 索引（让图谱对齐当前工作区文件；分支切换后尤其必要）
  const hasCodegraph = fs.existsSync(path.join(cwd, '.codegraph'));
  if (hasCodegraph) {
    const sync = await run('codegraph', ['sync', cwd, '--quiet'], cwd, 90000);
    if (sync.code === 0) {
      pushStep('codegraph 索引已同步到当前文件状态');
    } else {
      // sync 失败不阻断任务，只降级提示（图谱可能略旧）
      pushStep(`⚠️ codegraph sync 失败(不阻断任务，图谱可能略旧): ${sync.stderr.trim().slice(0, 120)}`);
    }
  }

  // 3. 同步 .joycode/{rules,skills} → .claude/，让 subAgent 用上项目自带规则和技能
  if (fs.existsSync(path.join(cwd, '.joycode'))) {
    // 打包后脚本在 asar 内无法直接执行，用 asarUnpack 解包后的真实路径
    const script = require('./paths').codePath('sync-joycode.sh').replace('app.asar', 'app.asar.unpacked');
    const js = await run('bash', [script, cwd], cwd, 60000);
    if (js.code === 0 && /^OK/.test(js.stdout.trim())) {
      pushStep('已同步 .joycode 规则/技能到 .claude');
    }
    // 同步失败不阻断，静默跳过
  }

  return { steps, hasCodegraph };
}

// 在目标项目目录里拉起 subAgent 执行任务（内部实现，无总超时）
// decision: route() 的返回；opts: { permissionMode, timeoutMs, scaffold, workdir }
async function dispatchInner(decision, opts = {}) {
  // 新建应用(脚手架)分支：在 createIn 目录执行创建命令，不走现有项目那套准备流程
  if (opts.scaffold && decision.scaffoldRule) {
    const r = decision.scaffoldRule;
    if (!fs.existsSync(r.createIn)) throw new Error(`脚手架目标目录不存在: ${r.createIn}`);
    const prompt = `${decision.taskDescription}

请用脚手架创建这个新应用：
- 在目录 ${r.createIn} 下创建
- 执行命令：${r.command}
- 参考文档：${r.doc}（可用 WebFetch 读取文档了解 create 的交互参数）

按文档完成创建流程，创建后简要说明生成了什么、目录名是什么。涉及京东内外部系统操作时优先使用 o2。`;
    const scaffoldStage = typeof opts.onStage === 'function' ? opts.onStage : null;
    const res = await callClaude(prompt, {
      cwd: r.createIn,
      model: opts.model || null,
      streamJson: true,
      onEvent: scaffoldStage ? (evt) => {
        const act = describeEvent(evt);
        if (act) scaffoldStage('activity', act);
      } : null,
      permissionMode: 'acceptEdits',
      signal: opts.signal || null,
      timeoutMs: opts.timeoutMs || 600000,
    });
    return {
      scaffold: decision.scaffold,
      cwd: r.createIn,
      permissionMode: 'acceptEdits',
      output: cleanDegradedWords(res.result),
      sessionId: res.sessionId,
      isError: res.isError,
    };
  }

  const project = decision.project;
  if (!project) throw new Error('没有匹配到项目，无法调度');
  // 实际工作目录：opts.workdir(backup 副本) 优先，否则用项目主目录
  const workdir = opts.workdir || project.path;
  if (!fs.existsSync(workdir)) {
    throw new Error(`工作目录不存在: ${workdir}`);
  }

  // 执行前准备：切分支(按需) + sync 索引。有风险会在此抛错中止。
  const onStage = typeof opts.onStage === 'function' ? opts.onStage : null;
  const prep = await prepareWorkspace(project, decision, workdir, (step) => {
    if (onStage) onStage('preparing', { step });
  });

  // 权限策略：
  // - 只读任务(query)：default 模式 + 只读工具白名单(含 codegraph MCP)，能查能读但不能改文件
  // - 写任务(code/external)：acceptEdits 模式，允许改文件；危险 Bash 仍禁
  // headless 下 default 模式遇到未 allow 的工具会自动跳过而非挂起(已实测)
  const READONLY_ALLOWED = [
    'Read', 'Grep', 'Glob',
    'mcp__codegraph',                 // 通配放行整个 codegraph server（只读）
    'Bash(git status:*)', 'Bash(git log:*)', 'Bash(git diff:*)', 'Bash(git branch:*)',
    'Bash(git add:*)', 'Bash(git commit:*)',   // 本地提交(非破坏性；push/reset 仍需写权限)
    'Bash(ls:*)', 'Bash(cat:*)', 'Bash(grep:*)', 'Bash(find:*)', 'Bash(wc:*)',
    'Bash(node -c:*)', 'Bash(node --check:*)',   // 只读：语法自查
    'Bash(codegraph:*)',
  ];
  const WRITE_DISALLOWED = [
    'Bash(rm:*)', 'Bash(git push:*)', 'Bash(git reset:*)', 'Bash(git checkout:*)',
  ];
  // 合并任务：放行 checkout/merge/push(用户已确认要合并到预发)，但仍禁 rm/reset
  const MERGE_DISALLOWED = [
    'Bash(rm:*)', 'Bash(git reset:*)',
  ];

  const allowMerge = !!opts.allowMerge;
  const isReadonly = !decision.isWrite && !allowMerge;   // 合并任务必为写任务
  const permissionMode = opts.permissionMode
    || (isReadonly ? 'default' : 'acceptEdits');
  const bypass = permissionMode === 'bypassPermissions';
  const taskType = String(decision.taskType || '');
  const descText = String(decision.taskDescription || '') + ' ' + taskType;
  // codegraph:只在"看/改代码"(taskType=code 改代码 / query 只读查代码)时挂;纯操作外部系统(external)不挂。
  const wantCodegraph = taskType === 'code' || taskType === 'query';
  // chrome-devtools:改代码任务(code)一律挂(改完常需在浏览器自验/调试);另外命中截图/验证/调试类关键词也挂。
  const wantChrome = taskType === 'code' ||
    /截图|截屏|看效果|看看效果|预览|screenshot|效果图|验证|调试|debug|复现|控制台|报错|跑一下|试一下|测一下/i.test(descText);
  // wantShot 是更窄的"明确要截图/看效果"判断:只有它触发截图引导提示 + 截图专属的长超时(普通 code 任务不该吃这些)。
  const wantShot = /截图|截屏|看效果|看看效果|预览|screenshot|效果图/i.test(descText);
  // joyspace:消息里带 joyspace 链接(joyspace.jd.com)或明确要读写 joyspace/京空间文档时才挂。
  const wantJoyspace = /joyspace\.jd\.com|joyspace|京空间/i.test(descText);
  // MCP 挂载(strict 模式下只有这里声明的才生效)。各自按场景挂 + 调用方显式传入的(优先级最高,覆盖同名)。
  const mcpServers = {
    ...(wantCodegraph ? { codegraph: MCP_DEFS.codegraph } : {}),
    ...(wantChrome ? { 'chrome-devtools': MCP_DEFS['chrome-devtools'] } : {}),
    ...(wantJoyspace ? { joyspace: MCP_DEFS.joyspace } : {}),
    ...(opts.mcpServers || {}),
  };
  const mcpConfig = Object.keys(mcpServers).length ? JSON.stringify({ mcpServers }) : null;
  // 只读白名单:基础 + 各 MCP 按场景 + 调用方额外工具。
  // 写模式 allowedTools=[] 表示"全放行走黑名单",绝不能往里 push(否则退化成只允许这几个)。
  const allowedTools = isReadonly
    ? [...READONLY_ALLOWED,
       ...(wantCodegraph ? ['mcp__codegraph'] : []),
       ...(wantChrome ? ['mcp__chrome-devtools'] : []),
       ...(wantJoyspace ? ['WebFetch', 'mcp__joyspace'] : []),
       ...(opts.extraReadonlyTools || [])]
    : [];
  // bypass 放行一切；合并任务用精简黑名单(仅禁 rm/reset)；否则写任务禁 rm/push/reset/checkout
  const disallowedTools = (isReadonly || bypass) ? [] : (allowMerge ? MERGE_DISALLOWED : WRITE_DISALLOWED);

  // 分支已由 dispatcher 切好，subAgent 无需再切；仅在切了分支时告知它当前在哪个分支
  const branchHint = decision.targetBranch
    ? `\n\n（工作区已切到分支「${decision.targetBranch}」，请勿再切分支。）`
    : '';

  // 新建分支纪律(始终注入)：创建版本分支必须从 origin/master 最新切
  const newBranchHint = `\n\n【新建分支纪律】如果本任务需要新建分支(创建版本分支/切新分支)：`
    + `必须先 \`git fetch origin\`，再从 \`origin/master\` 最新提交切分支(\`git checkout -b <名字> origin/master\`)，`
    + `不要从当前分支或本地可能落后的 master 切。分支命名：需求用 \`feature/需求概述\`、bug 修复用 \`fix/缺陷概述\`，名字只描述本分支目标、不要拼来源分支名。`;

  // 合并任务纪律(用户已确认合并到预发)：分支名从对话/项目记忆判断，受控执行、每步可停
  let devHint = '';
  if (allowMerge) {
    devHint = `\n\n【合并到预发（用户已确认要合并）】功能分支与预发分支名请从本次对话或「本项目历史记忆」判断；若判断不出，用 [[NEEDS_INPUT: 请告诉我要把哪个功能分支合并到哪个预发分支]] 停下问我。确认分支后按顺序执行，任一步骤出问题都停下用 [[NEEDS_INPUT: ...]] 问我，不要自行决断：\n`
      + `1. git checkout <预发分支>（切到预发分支）\n`
      + `2. git merge <功能分支>（合并功能分支）\n`
      + `3. 若有冲突：不要自动解决，用 [[NEEDS_INPUT: 合并 <功能分支> 到 <预发分支> 有冲突，冲突文件：<列出>，请问如何解决]] 停下等我；\n`
      + `4. 若无冲突：先不要 push，用 [[NEEDS_INPUT: 已合并到 <预发分支> 无冲突，确认推送到 origin/<预发分支> 部署预发吗？]] 停下等我确认；\n`
      + `5. 我确认后你才 git push origin <预发分支>。`;
  }

  const codegraphHint = prep.hasCodegraph
    ? '\n\n💡 本项目已建 codegraph 代码图谱且已同步到最新：排查/定位代码时优先用 codegraph 工具(codegraph_context 查任务相关代码、codegraph_trace 追调用链、codegraph_impact 评估改动影响)，比 grep/逐个读文件更快更准。'
    : '';

  // 若项目有 runAccess 规则 / platform 平台，透传说明给 subAgent
  let runAccessHint = '';
  let platformHint = '';
  try {
    const reg = loadRegistry();
    if (project.runAccess && project.runAccess.type) {
      const note = (reg.runAccessTypes && reg.runAccessTypes[project.runAccess.type]) || '';
      if (note) runAccessHint = `\n\n🌐 本项目运行/浏览器验证时的访问规则：${note}`;
    }
    if (project.platform && reg.platforms && reg.platforms[project.platform]) {
      const p = reg.platforms[project.platform];
      const points = (p.keyPoints || []).map((x) => `  - ${x}`).join('\n');
      platformHint = `\n\n🛠️ 本项目基于 ${p.name} 平台开发：${p.summary}\n关键规范：\n${points}`;
    }
  } catch (e) { /* 读注册表失败则跳过提示 */ }

  // 持久化记忆：全局经验 + 本项目知识拼进提示；项目无记忆时提示 subAgent 摸底(E1 冷启动)
  let memoryHint = '';
  try {
    const M = require('./memory');
    const glob = M.readGlobalMemory();
    if (glob) memoryHint += `\n\n🌐 全局经验(跨项目通用，供参考)：\n${glob}`;
    const mem = M.readMemory(project.id);
    if (mem) memoryHint += `\n\n📌 本项目历史记忆(过往任务积累的约定/坑/待办/需求↔分支，供参考)：\n${mem}`;
    else if (!opts.scaffold) memoryHint += `\n\n🆕 这是首次处理本项目、暂无历史记忆。完成任务后，请额外用 [[MEMORY]] 记下本项目的：技术栈、目录结构、启动/构建方式、关键约定，帮后续任务快速上手。`;
  } catch (e) { /* 读记忆失败则跳过 */ }

  // 需求↔分支自主管理(仅写任务且未由上层切分支时)：让 subAgent 从记忆识别/记录需求所在分支，并自主切换
  let reqBranchHint = '';
  if (!isReadonly && !decision.targetBranch) {
    reqBranchHint = `\n\n【需求↔分支(自主管理)】本项目可能同时开发多个需求，各自在不同功能分支上：\n`
      + `1. 若用户本次消息点明了某需求在哪个分支开发(如"在 feature/xxx 上做 YY"、"YY 需求切到 feature/xxx")，改代码前先确认工作区干净(git status)，再 git checkout 到该分支；并在回复末尾用 [[MEMORY:需求| YY 需求对应分支 feature/xxx]] 记下这个对应关系。\n`
      + `2. 若上面「本项目历史记忆」里已有需求↔分支记录、且本次任务匹配其中某个需求，改代码前先 git checkout 到对应分支(同样先确认工作区干净)，不要在错误分支上改。\n`
      + `3. 若无法判断该在哪个分支、或工作区不干净有未提交改动，不要乱切，用 [[NEEDS_INPUT: 说清情况]] 停下问我。`;
  }

  // 附件：把用户选的文件路径列进 prompt，父目录授权给 subAgent(--add-dir)
  // attachments: [{ name, path, size }]（已由上层复制到数据目录副本）
  const attachments = Array.isArray(opts.attachments) ? opts.attachments : [];
  let attachmentHint = '';
  const attachDirs = [];
  if (attachments.length) {
    const lines = attachments.map((a) => `  - ${a.path}`).join('\n');
    attachmentHint = `\n\n📎 用户随本次消息提供了以下文件(图片可直接查看，文本/代码可读取内容)，请结合它们完成任务：\n${lines}`;
    for (const a of attachments) {
      const dir = path.dirname(a.path);
      if (!attachDirs.includes(dir)) attachDirs.push(dir);
    }
  }

  // 截图指令(仅 wantShot):引导 subAgent 用 chrome-devtools 截浏览器效果图并回传本地路径标记
  let shotHint = '';
  if (wantShot) {
    shotHint = `\n\n📸 【用户要看效果截图】请用 chrome-devtools 工具截取页面效果图：
1. 找到本地已运行的 dev server：优先用户消息里给的端口/URL${runAccessHint ? '(或上面的访问规则)' : ''}；没给就探测常见端口(http://localhost 的 8000/8001/8002/8003/8004、vite 项目 3000/3001/3002、超星默认 8081),用 chrome-devtools 打开能访问的那个。
2. 【重要】不要为截图去装依赖或启动大项目的 dev server(太慢);若探测不到任何在跑的服务,就不截图,直接在结果里说明"未探测到本地服务,请先启动 dev server 或告诉我端口",不要卡住。
3. 导航到与本次改动相关的页面 → 用 wait_for 等页面就绪(networkidle)→ take_screenshot 存为绝对路径的 png 文件。
4. 每截一张,单独用一行输出标记:[[SCREENSHOT:/绝对路径/xxx.png]] (我会把它们归档成文档)。可截多张(如改动前后/不同页面)。`;
  }
  const taskPrompt = `${decision.taskDescription}${branchHint}${newBranchHint}${devHint}${codegraphHint}${runAccessHint}${platformHint}${memoryHint}${reqBranchHint}${attachmentHint}${shotHint}

（这是一个自动化子任务，工作目录已切到目标项目。涉及京东内外部系统操作时优先使用 o2。完成后简要说明你做了什么。
只输出与任务直接相关的内容，不要在回复里夹杂无意义的占位词或与任务无关的孤立词语(例如凭空出现的 "course"、"课件" 等)。若一时没有实质内容可说，就直接给结论，宁可简短也不要用无关词填充。
搜索代码时务必用 Grep 工具(基于 ripgrep，自动跳过 node_modules 和 .gitignore)，不要用 Bash 的 grep -r / find 全盘扫描——本项目 node_modules 很大，全盘扫一次要十几秒，多搜几次就会拖到超时。
如果本次发现了值得为后续开发长期记住的知识，在回复末尾单独用一行写 [[MEMORY: ...]]，可多行。按作用域区分：
  · 本项目的接口约定/坑/待办 → [[MEMORY: 一句话]]（或加类别 [[MEMORY:坑| 一句话]]）
  · 跨项目通用的经验(如内网 git 授权、通用框架坑、工具用法) → [[MEMORY:global| 一句话]]
  · 用户的编码风格/技术选型偏好 → [[MEMORY:偏好| 一句话]]
仅记真正跨任务有用的，不要记流水账。
如果遇到必须由用户拍板才能继续的关键决策(需求歧义、多个合理方案难以取舍、可能有破坏性影响需确认)，不要靠猜硬做，在回复末尾单独用一行写：[[NEEDS_INPUT: 一句话说清要用户定什么]]，可多行。
若该决策是从有限几个选项里选一个(如选分支、选方案、是否确认)，请给出选项供用户一键选择。格式：[[NEEDS_INPUT: 问题 | 选项: 选项A | 选项B | 选项C]]。
选项之间用竖线 | 分隔(不要用逗号，选项文本里可以含逗号)。每个选项还可以用 :: 附带一句说明、以及标出推荐项，帮用户判断：
选项名 :: 这个选项的简短说明 :: 推荐 —— 三段用 :: 分隔，说明和「推荐」都是可选的。
例：[[NEEDS_INPUT: 用哪种缓存方案? | 选项: Redis :: 独立服务，重启不丢，适合多实例 :: 推荐 | 内存缓存 :: 零依赖但重启即失 | 文件缓存 :: 简单但并发差]]
只在确有帮助时才写说明；没有把握推荐哪个就不要标「推荐」。）`;

  if (onStage) onStage('subagent_start', { workdir, permissionMode, mode: isReadonly ? 'readonly' : 'write', resumed: !!opts.resumeSessionId });
  // 超时分级：只读任务 10 分钟够；写任务/合并任务在大项目里改代码更慢，给 30 分钟
  const taskTimeout = opts.timeoutMs || (wantShot ? 1800000 : (isReadonly ? 600000 : 1800000));
  // 临近预警：超时前 60 秒推一个 warning，让用户知道快超时了(而非默默跑满才报错)
  let warnTimer = null;
  if (onStage && taskTimeout > 70000) {
    warnTimer = setTimeout(() => {
      onStage('warn', { text: `已运行 ${Math.round((taskTimeout - 60000) / 60000)} 分钟，接近超时上限，仍在执行中…` });
    }, taskTimeout - 60000);
  }
  let res;
  const startTime = Date.now();   // 记任务开始，用于算耗时
  const recentActs = [];   // 保留最近若干条活动，超时/中断时作为“现场”附到错误里
  const todos = makeTodoTracker();   // 累积 subAgent 的任务清单
  const streamHandler = makeStreamHandler(todos, recentActs, onStage);
  // 上下文软上限:超过就预防式压缩(趁没写满先腾空间，避免滑向退化)。窗口未知时用 200k 兜底，取 80%。
  const ctxWindow = 200000;
  const softLimit = Math.floor(ctxWindow * 0.8);
  try {
    res = await callClaude(taskPrompt, {
      cwd: workdir,
      model: opts.model || null,
      mcpConfig,
      streamJson: true,
      onEvent: streamHandler,
      shouldStop: makeStopProbe(todos, softLimit),
      permissionMode,
      allowedTools,
      disallowedTools,
      addDirs: attachDirs,
      resumeSessionId: opts.resumeSessionId || null,
      signal: opts.signal || null,
      timeoutMs: taskTimeout,
    });
  } catch (e) {
    // 超时/中断时，把最后在做的事附到错误信息，方便回溯卡点（abort 是用户主动，也附上便于确认）
    if (recentActs.length) {
      const tail = recentActs.slice(-3).join(' → ');
      e.message = `${e.message}\n最后进行的操作：${tail}`;
    }
    throw e;
  } finally {
    if (warnTimer) clearTimeout(warnTimer);
  }

  // === 上下文写满导致的"假结束"自愈：检测→压缩→续跑 ===
  // 两条触发路径都会进这个循环：
  //   (a) 主动止损——首轮 shouldStop 探针在"文本冒出工具标记(退化)"或"上下文超软上限且有未完成任务"时
  //       当场 SIGKILL，callClaude 优雅返回 res.stopped='degraded'|'ctx-high'；
  //   (b) 兜底——探针没逮住、整轮 end_turn 结束后 res.result 结尾仍残留工具标记(looksTruncatedByToolText)。
  // 命中即 /compact 压缩上下文，再带"未完成清单"--resume 续跑，最多重试 2 轮。
  let extraTokens = 0;
  let selfHealed = 0;
  const MAX_HEAL = 2;
  while ((res.stopped || looksTruncatedByToolText(res.result)) && res.sessionId && selfHealed < MAX_HEAL && !(opts.signal && opts.signal.aborted)) {
    selfHealed++;
    const reason = res.stopped === 'ctx-high' ? '上下文接近写满(预防式压缩)'
                 : res.stopped === 'degraded' ? '检测到输出退化(工具调用被当文本吐出)'
                 : '上下文写满、任务被中断';
    if (onStage) {
      const note = `⚙️ ${reason}，正在自动压缩上下文后续跑(第 ${selfHealed}/${MAX_HEAL} 次)…`;
      onStage('activity', { kind: 'tool', label: note });
      onStage('text', { text: `\n\n${note}\n\n` });   // 写进正文，回看历史时能看到自愈发生过
    }
    try {
      // 1) 压缩：/compact 把历史压成摘要腾出空间。--fork-session 在压缩点分叉，失败不污染原会话。
      const compacted = await callClaude('/compact', {
        cwd: workdir,
        jsonOutput: true,
        permissionMode: 'default',
        mcpConfig,
        resumeSessionId: res.sessionId,
        forkSession: true,
        signal: opts.signal || null,
        timeoutMs: 180000,
      });
      const nextSess = compacted.sessionId || res.sessionId;
      // 2) 续跑：把"未完成任务清单"显式喂回去(压缩后历史被摘要，别让它猜剩什么没做)，接着干完。
      const contPrompt = `上一轮因为上下文接近写满被中断了，请接着把刚才没完成的任务继续做完。不要重复已完成的步骤。${renderPendingTodos(todos.items)}`;
      const cont = await callClaude(contPrompt, {
        cwd: workdir,
        model: opts.model || null,
        mcpConfig,
        streamJson: true,
        onEvent: streamHandler,
        shouldStop: makeStopProbe(todos, softLimit),
        permissionMode,
        allowedTools,
        disallowedTools,
        addDirs: attachDirs,
        resumeSessionId: nextSess,
        signal: opts.signal || null,
        timeoutMs: taskTimeout,
      });
      extraTokens += usageTotal(cont.usage);
      // 续跑的输出接在原输出后面(去掉原输出末尾的残缺工具标记),用续跑的 session/usage 作为最新态。
      // 保留 cont.stopped：续跑若又被探针止损，while 会再压一轮(直到 MAX_HEAL)。
      res = {
        result: stripTruncatedTail(res.result) + '\n\n' + (cont.result || ''),
        sessionId: cont.sessionId || nextSess,
        isError: cont.isError,
        stopped: cont.stopped || null,
        usage: cont.usage,
        contextWindow: cont.contextWindow || res.contextWindow,
      };
    } catch (healErr) {
      // 自愈失败不阻断：保留已有输出，标注一下让用户知道可手动接续
      if (onStage) onStage('warn', { text: `自动续跑失败(${healErr.message})，已保留现有进度` });
      break;
    }
  }

  return {
    projectId: project.id,
    cwd: workdir,
    isBackup: !!(opts.workdir && opts.workdir !== project.path),
    permissionMode,
    hasCodegraph: prep.hasCodegraph,
    prepSteps: prep.steps,
    output: cleanDegradedWords(stripTruncatedTail(res.result)),
    sessionId: res.sessionId,
    isError: res.isError,
    contextTokens: usageToContextTokens(res.usage),
    contextWindow: res.contextWindow || 200000,
    durationMs: Date.now() - startTime,
    tokensUsed: usageTotal(res.usage) + extraTokens,
    tokenBreakdown: usageBreakdown(res.usage),
  };
}

// 本次任务的增量 token 消耗 = 新输入 + 输出(这道题真正新增的处理量)。
// 不含缓存：cache_creation/cache_read 是系统提示+工具定义等框架开销，几乎固定、与问题无关。
// 完整分解由 usageBreakdown 提供，前端悬浮展示。
function usageTotal(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  return (Number(usage.input_tokens) || 0) + (Number(usage.output_tokens) || 0);
}

// token 分解，供前端悬浮展示
function usageBreakdown(usage) {
  if (!usage || typeof usage !== 'object') return null;
  return {
    input: Number(usage.input_tokens) || 0,
    output: Number(usage.output_tokens) || 0,
    cacheCreate: Number(usage.cache_creation_input_tokens) || 0,
    cacheRead: Number(usage.cache_read_input_tokens) || 0,
  };
}

// 总超时兜底：即使内部某步(subAgent/git/sync)意外挂起，也保证 dispatch 最终返回，
// 避免工作区锁永不释放。需略长于内部 callClaude 超时(只读10分/写18分)，再留准备步骤余量。
function dispatch(decision, opts = {}) {
  // 与 dispatchInner 的 taskTimeout 分级对齐：只读 10 分→总 12 分；写任务 18 分→总 21 分
  const isWriteTask = decision && (decision.isWrite || decision.allowMerge);
  const overallMs = opts.overallTimeoutMs || (isWriteTask ? 1260000 : 720000);
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error(`dispatch 总超时(${Math.round(overallMs / 1000)}s)，已中止以释放工作区`));
    }, overallMs);
    timer.unref && timer.unref();
    dispatchInner(decision, opts).then(
      (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } },
      (e) => { if (!done) { done = true; clearTimeout(timer); reject(e); } }
    );
  });
}

module.exports = { dispatch, prepareWorkspace };
