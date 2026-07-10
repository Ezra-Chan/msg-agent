'use strict';
// 语音播报(TTS)：封装 macOS `say` 命令。零依赖(系统自带 /usr/bin/say)。
// 供主进程在 agent 出结果时念出来。支持打断(开麦前/新播报前 kill 掉正在念的)。
//
// 用法：speak('要念的话', { rate, voice }) → Promise，念完 resolve；被 stop 打断则 resolve(false)。

const { spawn } = require('child_process');

const SAY = '/usr/bin/say';
let current = null;   // 当前正在念的 say 子进程(同一时刻只念一个)

// 打断正在进行的播报
function stop() {
  if (current) {
    try { current.kill('SIGTERM'); } catch (e) {}
    current = null;
  }
}

// 念一段话。rate: 每分钟词数(say -r，默认 200，越大越快)；voice: 嗓音名(不传用系统默认)。
// 返回 Promise<boolean>：正常念完 true；被 stop 打断 false；出错也 resolve(false) 不 reject(播报失败不该阻断主流程)。
function speak(text, opts = {}) {
  const clean = String(text || '').trim();
  if (!clean) return Promise.resolve(false);

  stop();   // 新播报前先掐掉旧的，避免重叠念

  const { rate = 200, voice = null } = opts;
  const args = [];
  if (voice) args.push('-v', voice);
  if (rate) args.push('-r', String(rate));

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(SAY, args, { env: process.env });
    } catch (e) { return resolve(false); }
    current = child;

    // 文本从 stdin 喂进去，避免超长文本撑爆参数
    try { child.stdin.write(clean); child.stdin.end(); } catch (e) {}

    child.on('error', () => { if (current === child) current = null; resolve(false); });
    child.on('close', (code) => {
      const wasCurrent = current === child;
      if (wasCurrent) current = null;
      // 被 stop kill(code=null/SIGTERM) 或已被顶替 → false；正常退出 → true
      resolve(wasCurrent && code === 0);
    });
  });
}

// say 系统自带，恒可用(留接口对齐 whisper.checkReady 风格)
function isReady() { return true; }

module.exports = { speak, stop, isReady };
