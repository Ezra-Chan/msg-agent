'use strict';
// 语音转文字:封装 whisper-cli(brew install whisper-cpp)。照 mail-bridge 的 execFile 轻量模式。
// 输入必须是 16kHz mono WAV(前端 recorder.js 已编码好)。中文识别 -l zh。
//
// 模型放 ~/.cache/whisper/ggml-<档>.bin;whisper-cli 由 brew 装到 PATH。

const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { contentLengthFromHeaders, downloadPercent } = require('./download-progress');

const MODEL_DIR = path.join(os.homedir(), '.cache', 'whisper');
// 模型下载源:公司内网 huggingface.co 被墙，用国内镜像 hf-mirror.com(路径一致)
const MODEL_URL = (model) => `https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-${model}.bin`;
// 模型各档大致体积(字节，供进度显示与完整性校验)
const MODEL_MIN_SIZE = { base: 130 * 1024 * 1024, small: 400 * 1024 * 1024, medium: 1.3 * 1024 * 1024 * 1024 };
const INSTALL_PROGRESS = Object.freeze({ STARTING: 0, COMPLETE: 100 });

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

// whisper-cli 是否已安装(brew)
function binExists() {
  for (const c of ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli']) {
    try { fs.accessSync(c, fs.constants.X_OK); return true; } catch (e) {}
  }
  return false;
}

// brew 是否可用
function brewBin() {
  for (const c of ['/opt/homebrew/bin/brew', '/usr/local/bin/brew']) {
    try { fs.accessSync(c, fs.constants.X_OK); return c; } catch (e) {}
  }
  return null;
}

// 检查转写是否就绪:whisper-cli 已装 + 指定模型文件在。返回细分状态供 UI 判断该装什么。
function checkReady(model = 'small') {
  const mp = modelPath(model);
  const bin = binExists();
  const modelOk = fs.existsSync(mp) && fs.statSync(mp).size > 1024 * 1024;   // 至少 1MB,防半截文件
  return { ready: bin && modelOk, binInstalled: bin, modelInstalled: modelOk, model, modelPath: mp, hasBrew: !!brewBin() };
}

// 一键安装:brew install whisper-cpp(缺则装)+ 下载模型(缺则下)。onProgress({ step, percent }) 报告阶段。
// 返回 { ok, error? }。已装的步骤会跳过。
function install(model = 'small', onProgress = () => {}) {
  return new Promise((resolve) => {
    const st = checkReady(model);
    const brew = brewBin();
    const reportProgress = (step, percent, details) => onProgress({ step, percent, ...details });

    const downloadModel = () => {
      if (st.modelInstalled) { reportProgress('模型已就绪', INSTALL_PROGRESS.COMPLETE); return resolve({ ok: true }); }
      let currentDownloadPercent = INSTALL_PROGRESS.STARTING;
      let lastDownloadedBytes = -1;
      let lastTotalBytes = -1;
      reportProgress('下载语音模型中（约 500MB，视网络需数分钟）…', currentDownloadPercent);
      try { fs.mkdirSync(MODEL_DIR, { recursive: true }); } catch (e) {}
      const tmp = mp_tmp(model);
      const headers = `${tmp}.headers`;
      try { fs.unlinkSync(tmp); } catch (_) {}
      try { fs.unlinkSync(headers); } catch (_) {}
      const reportDownload = () => {
        let downloadedBytes = 0;
        let totalBytes = 0;
        try { downloadedBytes = fs.statSync(tmp).size; } catch (_) {}
        try { totalBytes = contentLengthFromHeaders(fs.readFileSync(headers, 'utf8')); } catch (_) {}
        const percent = downloadPercent(downloadedBytes, totalBytes);
        if (percent == null || (downloadedBytes === lastDownloadedBytes && totalBytes === lastTotalBytes)) return;
        currentDownloadPercent = percent;
        lastDownloadedBytes = downloadedBytes;
        lastTotalBytes = totalBytes;
        reportProgress('正在下载语音模型…', percent, {
          downloadName: path.basename(modelPath(model)),
          downloadedBytes,
          totalBytes,
          downloadPercent: percent,
        });
      };
      const curl = spawn('/usr/bin/curl', [
        '-L', '-f', '--retry', '2', '--connect-timeout', '20', '--silent', '--show-error',
        '--dump-header', headers, '-o', tmp, MODEL_URL(model),
      ], { env: process.env });
      const progressTimer = setInterval(reportDownload, 250);
      curl.on('error', (e) => resolve({ ok: false, error: 'curl 启动失败: ' + e.message }));
      curl.on('close', (code) => {
        clearInterval(progressTimer);
        reportDownload();
        try { fs.unlinkSync(headers); } catch (_) {}
        if (code !== 0) { try { fs.unlinkSync(tmp); } catch (e) {} return resolve({ ok: false, error: `模型下载失败(code ${code})，可稍后重试` }); }
        // 校验大小
        let sz = 0; try { sz = fs.statSync(tmp).size; } catch (e) {}
        if (sz < (MODEL_MIN_SIZE[model] || 1024 * 1024) * 0.8) { try { fs.unlinkSync(tmp); } catch (e) {} return resolve({ ok: false, error: '模型文件不完整，请重试' }); }
        try { fs.renameSync(tmp, modelPath(model)); } catch (e) { return resolve({ ok: false, error: '模型落盘失败: ' + e.message }); }
        reportProgress('安装完成', INSTALL_PROGRESS.COMPLETE);
        resolve({ ok: true });
      });
    };

    if (st.binInstalled) { downloadModel(); return; }
    if (!brew) { return resolve({ ok: false, error: '未检测到 Homebrew，请先装 brew 或手动安装 whisper-cpp' }); }
    reportProgress('安装 whisper-cpp（brew）…', INSTALL_PROGRESS.STARTING);
    const bi = spawn(brew, ['install', 'whisper-cpp'], { env: process.env });
    bi.on('error', (e) => resolve({ ok: false, error: 'brew 启动失败: ' + e.message }));
    bi.on('close', (code) => {
      if (code !== 0 && !binExists()) return resolve({ ok: false, error: `whisper-cpp 安装失败(code ${code})` });
      downloadModel();
    });
  });
}

// 模型下载临时文件名
function mp_tmp(model) { return path.join(MODEL_DIR, `ggml-${model}.bin.downloading`); }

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

module.exports = { transcribe, checkReady, install, binExists, modelPath, MODEL_DIR };
