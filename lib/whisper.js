'use strict';
// 语音转文字:封装 whisper-cli(brew install whisper-cpp)。照 mail-bridge 的 execFile 轻量模式。
// 输入必须是 16kHz mono WAV(前端 recorder.js 已编码好)。中文识别 -l zh。
//
// 模型放 ~/.cache/whisper/ggml-<档>.bin;whisper-cli 由 brew 装到 PATH。

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MODEL_DIR = path.join(os.homedir(), '.cache', 'whisper');

// 找 whisper-cli 可执行:优先 PATH,兜底常见 brew 路径
function whisperBin() {
  const candidates = [
    '/opt/homebrew/bin/whisper-cli',   // Apple Silicon brew
    '/usr/local/bin/whisper-cli',      // Intel brew
    'whisper-cli',                     // PATH
  ];
  for (const c of candidates) {
    if (c.includes('/')) { try { fs.accessSync(c, fs.constants.X_OK); return c; } catch (e) {} }
  }
  return 'whisper-cli';   // 交给 PATH 解析
}

function modelPath(model = 'small') {
  return path.join(MODEL_DIR, `ggml-${model}.bin`);
}

// 检查转写是否就绪:whisper-cli 能跑 + 指定模型文件在
function checkReady(model = 'small') {
  const mp = modelPath(model);
  const modelOk = fs.existsSync(mp) && fs.statSync(mp).size > 1024 * 1024;   // 至少 1MB,防半截文件
  return { ready: modelOk, model, modelPath: mp, bin: whisperBin() };
}

// 转写一个 wav 文件,返回识别文本。失败返回 { ok:false, error }。
// whisper-cli -m 模型 -f wav -l zh -nt(no timestamps) -oj(输出 json) -of 前缀
function transcribe(wavPath, opts = {}) {
  const model = opts.model || 'small';
  const bin = whisperBin();
  const mp = modelPath(model);
  const outPrefix = wavPath.replace(/\.wav$/i, '') + '.out';   // whisper 会写 <前缀>.json

  return new Promise((resolve) => {
    if (!fs.existsSync(mp)) { resolve({ ok: false, error: `whisper 模型缺失: ${mp}` }); return; }
    const args = ['-m', mp, '-f', wavPath, '-l', 'zh', '-nt', '-oj', '-of', outPrefix];
    execFile(bin, args, { timeout: 120000, env: process.env, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      // 优先读 whisper 生成的 JSON(更规整)
      const jsonFile = outPrefix + '.json';
      try {
        if (fs.existsSync(jsonFile)) {
          const j = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
          fs.unlinkSync(jsonFile);
          // whisper.cpp json: { transcription: [{ text }...] } 或 { text }
          const text = extractText(j);
          resolve({ ok: true, text });
          return;
        }
      } catch (e) { /* JSON 读取失败则回落 stdout */ }
      // 回落:从 stdout 抓文本(-nt 模式 stdout 直接是识别结果)
      if (err && !stdout) { resolve({ ok: false, error: (stderr || err.message || '转写失败').slice(0, 200) }); return; }
      const text = String(stdout || '').replace(/\r/g, '').trim();
      resolve({ ok: true, text });
    });
  });
}

// 从 whisper json 各种可能结构里抠出纯文本
function extractText(j) {
  if (!j) return '';
  if (typeof j.text === 'string') return j.text.trim();
  const arr = j.transcription || j.segments || [];
  if (Array.isArray(arr)) return arr.map((s) => (s && (s.text || (s.offsets && s.text))) || '').join('').trim();
  return '';
}

module.exports = { transcribe, checkReady, modelPath, MODEL_DIR };
