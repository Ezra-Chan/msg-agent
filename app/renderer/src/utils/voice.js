// 语音播报(前端侧):把任务结果转成适合"念"的纯文本,按配置决定念不念,调主进程 say。
// 阶段1 只做播报;阶段2+ 的录音/闭环另建 recorder.js / useVoiceLoop.js。

// 念之前把结果清理成口语文本:去掉内部标记、markdown 符号、多余空白,截断到 maxChars。
function toSpeech(text, maxChars = 180) {
  let t = String(text || '')
    .replace(/\[\[NEEDS_INPUT:[\s\S]*?\]\]/g, '')   // needs_input 标记(另行拼)
    .replace(/\[\[MEMORY:[\s\S]*?\]\]/g, '')          // 记忆标记
    .replace(/```[\s\S]*?```/g, '（代码块略）')        // 代码块不念
    .replace(/`([^`]+)`/g, '$1')                       // 行内代码去反引号
    .replace(/[*_#>~|]/g, '')                          // markdown 符号
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')           // 链接只留文字
    .replace(/\n{2,}/g, '。')                          // 空行当句断
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > maxChars) {
    // 尽量在句号处截断,更自然
    const cut = t.slice(0, maxChars);
    const lastStop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('!'), cut.lastIndexOf('?'));
    t = (lastStop > maxChars * 0.5 ? cut.slice(0, lastStop + 1) : cut) + '……';
  }
  return t;
}

// 把 needs_input 的 questions 拼成"问题+选项"的口播文本
function questionsToSpeech(questions) {
  if (!Array.isArray(questions) || !questions.length) return '';
  return questions.map((q, i) => {
    const text = typeof q === 'string' ? q : (q.text || '');
    const opts = (q && Array.isArray(q.options)) ? q.options : [];
    const labels = opts.map((o) => (typeof o === 'string' ? o : o.label)).filter(Boolean);
    const optPart = labels.length ? `选项有：${labels.join('、')}。` : '';
    const num = questions.length > 1 ? `问题${i + 1}：` : '';
    return `${num}${text}。${optPart}`;
  }).join(' ');
}

// 根据 task:done 的数据 d(status/result/questions) 和 voice 配置,决定念什么、念不念。
// 返回将要念的文本(空串=不念)。
function speechForTask(d, voiceCfg) {
  if (!voiceCfg || !voiceCfg.enabled) return '';
  const scope = voiceCfg.scope || 'result';
  const status = d.status;

  // needs_input:任何 scope 都念(要用户拍板,最该提醒)
  if (status === 'needs_input') {
    return questionsToSpeech(d.questions) || toSpeech(d.result, voiceCfg.maxChars);
  }
  // 仅需拍板模式:非 needs_input 不念
  if (scope === 'needs') return '';

  // 闲聊只在 all 模式念
  if (status === 'chat') return scope === 'all' ? toSpeech(d.result, voiceCfg.maxChars) : '';
  // 记忆入库:all 模式给个简短确认
  if (status === 'memory_saved') return scope === 'all' ? '已记住。' : '';

  // 执行完成 / 其它有结果的:result 和 all 模式都念
  if (d.result) return toSpeech(d.result, voiceCfg.maxChars);

  // 无结果的失败态:all 模式念个提示
  if (scope === 'all' && (status === 'dispatch_error' || status === 'route_error')) return '任务执行失败。';
  return '';
}

// 触发播报(调主进程 say)。失败静默,不阻断。念完若开了闭环则自动开麦听下一句。
async function speakTask(d, voiceCfg) {
  const text = speechForTask(d, voiceCfg);
  if (!text || !window.agent) return;
  try {
    await window.agent.speak({ text, rate: voiceCfg.rate || 200, voiceName: voiceCfg.voiceName || '' });
  } catch (e) { /* 播报失败不影响主流程 */ }
  // 全自动闭环:念完自动开麦听用户回复(仅闭环开启时)
  if (voiceCfg.loop) {
    // say 进程结束 ≠ 声音播完,系统音频缓冲还会响一会儿;等一小段再开麦,避免把自己念的声音录进去
    await new Promise((r) => setTimeout(r, 500));
    try {
      const { runLoopTurn } = await import('./voiceLoop.js');
      runLoopTurn(voiceCfg, text);   // 把刚念的文本传下去做回声过滤
    } catch (e) {}
  }
}

export { toSpeech, questionsToSpeech, speechForTask, speakTask };
