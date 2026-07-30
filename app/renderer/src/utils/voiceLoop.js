// 语音闭环控制器(模块级单例):录音→转写→(闭环时)连续听写+检测"发送"词立即发。
// 手动麦克风(MicButton)和自动闭环(speakTask 念完)共用这里,保证同一时刻只有一路在录。

import { createRecorder } from './recorder.js';
import { useStore } from '../store.js';

let recorder = null;
let listeners = new Set();   // 状态变化订阅者(UI 用):fn(state)
let state = 'idle';          // idle | recording | transcribing

function setState(s) { state = s; listeners.forEach((fn) => { try { fn(s); } catch (e) {} }); }
export function getState() { return state; }
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function isBusy() { return state !== 'idle'; }

// 手动模式:点击开始,再次点击 finishRecording 结束并转写。
export async function startRecording({ auto = false, silenceSec = 3, onResult = null } = {}) {
  if (isBusy()) return null;
  try {
    recorder = createRecorder({
      silenceMs: Math.max(1000, silenceSec * 1000),
      silenceThreshold: 0.02,
      onSilence: auto ? () => { finishRecording(onResult); } : null,
    });
    await recorder.start();
    setState('recording');
    return recorder;
  } catch (e) { setState('idle'); recorder = null; throw e; }
}

// 手动模式:结束录音并转写。返回识别文本(空串=没录到/失败)。
export async function finishRecording(onResult = null) {
  const rec = recorder;
  if (!rec || state !== 'recording') return '';
  setState('transcribing');
  recorder = null;
  let res = null;
  try { res = await rec.stop(); } catch (e) {}
  if (!res || !res.base64) { setState('idle'); if (onResult) onResult(''); return ''; }
  let text = '';
  try {
    const r = await window.agent.transcribeAudio({ data: res.base64 });
    if (r && r.ok) text = r.text || '';
  } catch (e) {}
  setState('idle');
  if (onResult) onResult(text);
  return text;
}

export function cancelRecording() {
  if (recorder) { try { recorder.cancel(); } catch (e) {} recorder = null; }
  setState('idle');
}

// 转写单段 base64 音频 → 文字(经主进程 whisper + 纠正)
async function transcribeSeg(base64) {
  try {
    const r = await window.agent.transcribeAudio({ data: base64 });
    return (r && r.ok) ? (r.text || '') : '';
  } catch (e) { return ''; }
}

// 闭环入口:agent 念完后调这里,进入【连续听写】。
// 停顿 pauseSec → 把这一段转文字追加进输入框,继续听;
// 说到 sendWord → 立即发送并停止;闲置 idleSec 无新语音 → 停止监听。
// spokenText: 刚念出的文本,用于回声过滤(麦克风可能录到扬声器的 say 声)。
export async function runLoopTurn(voiceCfg, spokenText = '') {
  if (!voiceCfg || !voiceCfg.enabled || !voiceCfg.loop) { console.log('[voiceLoop] 跳过:闭环未开'); return; }
  if (isBusy()) { console.log('[voiceLoop] 跳过:正忙', state); return; }
  const sendWord = voiceCfg.sendWord || '发送';
  const pauseSec = voiceCfg.pauseSec || 3;
  const idleSec = voiceCfg.idleSec || 5;
  const sendRe = new RegExp(`[，。,\\.\\s]*${escapeReg(sendWord)}[!！。.\\s]*$`);
  console.log('[voiceLoop] 念完→连续听写,pause=', pauseSec, 'idle=', idleSec, 'sendWord=', sendWord);

  const stopAll = () => {
    if (recorder) { try { recorder.stop(); } catch (e) {} recorder = null; }
    setState('idle');
    console.log('[voiceLoop] 监听结束');
  };

  try {
    recorder = createRecorder({
      silenceThreshold: 0.02,
      pauseMs: pauseSec * 1000,
      idleMs: idleSec * 1000,
      onSegment: async (base64) => {
        const raw = await transcribeSeg(base64);
        const t = String(raw || '').trim();
        console.log('[voiceLoop] 分段转写=', JSON.stringify(t));
        if (!t) return;
        if (isEcho(t, spokenText)) { console.log('[voiceLoop] 回声,丢弃'); return; }
        const store = useStore.getState();
        if (sendRe.test(t)) {
          // 命中发送词:去掉发送词,连同已填内容立即发送,并停止监听
          const body = t.replace(sendRe, '').trim();
          const prev = store.getInputValue();
          const joined = [prev, body].filter(Boolean).join(' ').trim();
          console.log('[voiceLoop] 命中发送词→立即发送:', JSON.stringify(joined));
          stopAll();
          if (joined) store.setInputValue(joined, true);
        } else {
          // 普通段:追加进输入框,继续听
          const prev = store.getInputValue();
          store.setInputValue(prev ? `${prev} ${t}` : t);
        }
      },
      onIdle: () => { console.log('[voiceLoop] 闲置超时'); stopAll(); },
    });
    await recorder.start();
    setState('recording');
  } catch (e) {
    console.log('[voiceLoop] 录音异常:', e && e.message);
    setState('idle'); recorder = null;
  }
}

// 回声判定:转写文本与刚念文本按字符集重合度判断。重合超 60% 视为回声。
function isEcho(heard, spoken) {
  const s = String(spoken || '').replace(/[\s，。,.!！?？…]/g, '');
  const h = String(heard || '').replace(/[\s，。,.!！?？…]/g, '');
  if (s.length < 4 || h.length < 4) return false;
  const setS = new Set(s);
  let common = 0;
  for (const ch of new Set(h)) if (setS.has(ch)) common++;
  return common / new Set(h).size >= 0.6;
}

function escapeReg(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
