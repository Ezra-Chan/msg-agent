// 前端录音器:getUserMedia 采音 → 累积 PCM → stop 时重采样到 16kHz mono → 编码 WAV Blob。
// whisper.cpp 只吃 16kHz mono WAV,所以在浏览器侧直接编码,免装 ffmpeg。
// 用 ScriptProcessorNode(兼容性好，Electron/Chromium 都支持)。

const TARGET_RATE = 16000;

// Float32 PCM 重采样到 16kHz(线性插值，够 whisper 用)
function resampleTo16k(input, inputRate) {
  if (inputRate === TARGET_RATE) return input;
  const ratio = inputRate / TARGET_RATE;
  const outLen = Math.round(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const idx = i * ratio;
    const i0 = Math.floor(idx);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = idx - i0;
    out[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return out;
}

// Float32 [-1,1] → 16-bit PCM WAV(单声道 16kHz)
function encodeWav(samples) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);        // fmt chunk size
  view.setUint16(20, 1, true);         // PCM
  view.setUint16(22, 1, true);         // mono
  view.setUint32(24, TARGET_RATE, true);
  view.setUint32(28, TARGET_RATE * 2, true); // byte rate
  view.setUint16(32, 2, true);         // block align
  view.setUint16(34, 16, true);        // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let off = 44;
  for (let i = 0; i < samples.length; i++, off += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([view], { type: 'audio/wav' });
}

// 计算一帧的音量(RMS)，供静音检测用
function rms(frame) {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}

// 创建录音器。两种模式:
//  - 一次性(onSilence):检测到"说完"就停(手动麦克风用)。
//  - 连续分段(onSegment+onIdle):停顿 pauseMs 把这一段交付并继续录;闲置 idleMs 无新人声则通知退出。
// opts: { onLevel, onSilence, onSegment, onIdle, silenceMs, pauseMs, idleMs, silenceThreshold }
export function createRecorder(opts = {}) {
  const {
    onLevel = null, onSilence = null, onSegment = null, onIdle = null,
    silenceMs = 2000, pauseMs = 3000, idleMs = 5000, silenceThreshold = 0.02,
  } = opts;
  let stream = null, ctx = null, source = null, processor = null;
  let chunks = [];        // 当前段的 Float32Array[]
  let inputRate = 44100;
  let silenceStart = 0;   // 连续静音起点(0=当前有声)
  let hasSpoken = false;  // 当前段是否检测到过人声
  let idleStart = 0;      // 连续分段模式:交付一段后的闲置计时起点
  let running = false;
  const continuous = !!onSegment;   // 有 onSegment = 连续分段模式

  async function start() {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    inputRate = ctx.sampleRate;
    source = ctx.createMediaStreamSource(stream);
    processor = ctx.createScriptProcessor(4096, 1, 1);
    chunks = [];
    silenceStart = 0; hasSpoken = false; idleStart = 0;
    running = true;

    processor.onaudioprocess = (e) => {
      if (!running) return;
      const data = e.inputBuffer.getChannelData(0);
      chunks.push(new Float32Array(data));
      const level = rms(data);
      if (onLevel) onLevel(level);
      const now = ctx.currentTime * 1000;

      if (continuous) {
        // 连续分段:人声→重置计时;停顿 pauseMs 且本段有话→交付这一段;之后持续静音 idleMs→退出
        if (level >= silenceThreshold) {
          hasSpoken = true; silenceStart = 0; idleStart = 0;
        } else {
          if (hasSpoken) {   // 本段说过话,数停顿
            if (!silenceStart) silenceStart = now;
            else if (now - silenceStart >= pauseMs) { flushSegment(); idleStart = now; }
          } else {           // 本段还没说话,数闲置
            if (!idleStart) idleStart = now;
            else if (now - idleStart >= idleMs) { running = false; if (onIdle) onIdle(); }
          }
        }
      } else if (onSilence) {
        // 一次性:说过话后的持续静音 → 结束
        if (level >= silenceThreshold) { hasSpoken = true; silenceStart = 0; }
        else if (hasSpoken) {
          if (!silenceStart) silenceStart = now;
          else if (now - silenceStart >= silenceMs) { silenceStart = 0; onSilence(); }
        }
      }
    };
    source.connect(processor);
    processor.connect(ctx.destination);
  }

  // 连续模式:把当前缓冲编成一段交付给 onSegment,然后清空缓冲继续录
  async function flushSegment() {
    if (!hasSpoken) { chunks = []; silenceStart = 0; return; }
    const seg = chunks; chunks = []; silenceStart = 0; hasSpoken = false;
    const total = seg.reduce((n, c) => n + c.length, 0);
    if (!total) return;
    const merged = new Float32Array(total);
    let off = 0; for (const c of seg) { merged.set(c, off); off += c.length; }
    const resampled = resampleTo16k(merged, inputRate);
    const base64 = await blobToBase64(encodeWav(resampled));
    if (onSegment) onSegment(base64);
  }

  // 停止录音，返回 { wav, base64, durationSec, hasSpoken }。空录音/全程无人声返回 null(避免 whisper 幻觉)。
  async function stop() {
    running = false;
    try { if (processor) processor.disconnect(); } catch (e) {}
    try { if (source) source.disconnect(); } catch (e) {}
    try { if (stream) stream.getTracks().forEach((t) => t.stop()); } catch (e) {}

    const total = chunks.reduce((n, c) => n + c.length, 0);
    if (!total || !hasSpoken) { try { if (ctx) await ctx.close(); } catch (e) {} return null; }
    const merged = new Float32Array(total);
    let off = 0;
    for (const c of chunks) { merged.set(c, off); off += c.length; }
    const durationSec = total / inputRate;
    const resampled = resampleTo16k(merged, inputRate);
    try { if (ctx) await ctx.close(); } catch (e) {}

    const wav = encodeWav(resampled);
    const base64 = await blobToBase64(wav);
    return { wav, base64, durationSec, hasSpoken };
  }

  function cancel() {
    running = false;
    try { if (processor) processor.disconnect(); } catch (e) {}
    try { if (source) source.disconnect(); } catch (e) {}
    try { if (stream) stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    try { if (ctx) ctx.close(); } catch (e) {}
    chunks = [];
  }

  return { start, stop, cancel, isRunning: () => running };
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onloadend = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}
