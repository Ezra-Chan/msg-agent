'use strict';
// 已删除插件（邮件桥接 / 语音）的升级残留清理。
// 老版本用户升级后，config.json 里还留着 mailBridge / voice，数据目录里还有邮件会话指针与掉线标记，
// 临时目录里还有录音文件。新版代码已不认这些数据，升级后首次启动统一清掉，之后靠标记文件跳过。
// 语音模型也一并删（~/.cache/whisper/ggml-*.bin，约 500MB）；brew 装的 whisper-cpp 命令与
// pipx 装的 jdmail 属于用户环境，保留不动。

const fs = require('fs');
const os = require('os');
const path = require('path');

const REMOVED_CONFIG_KEYS = Object.freeze(['mailBridge', 'voice']);
const LEGACY_DATA_FILES = Object.freeze(['mail-threads.json', '.mail-offline-opened']);
const LEGACY_TEMP_FILE = /^msgagent-rec-\d+\.(?:wav|out\.json)$/;
// 旧语音插件下载/使用的 whisper 模型（含下到一半的 .downloading 残留）；同目录的其它文件不动
const LEGACY_MODEL_FILE = /^ggml-.+\.bin(?:\.downloading)?$/;
const WHISPER_MODEL_DIR = path.join(os.homedir(), '.cache', 'whisper');
const MARKER_FILE = '.removed-plugins-cleanup';
const CLEANUP_VERSION = 2;

// 从配置对象里摘掉已删除插件的键（loadConfig / saveConfig 都会走一遍，避免旧键被重新写回）
function stripRemovedConfigKeys(target) {
  if (!target || typeof target !== 'object') return false;
  let changed = false;
  for (const key of REMOVED_CONFIG_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(target, key)) continue;
    delete target[key];
    changed = true;
  }
  return changed;
}

// 原地改 config.json：只删旧键，其余内容与顺序保持原样，不套默认值
function pruneConfigFile(file) {
  try {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!stripRemovedConfigKeys(stored)) return false;
    fs.writeFileSync(file, JSON.stringify(stored, null, 2) + '\n');
    return true;
  } catch (error) {
    return false;
  }
}

function removeFile(file) {
  try {
    fs.unlinkSync(file);
    return true;
  } catch (error) {
    return false;
  }
}

function removeTempRecordings(tmpDir) {
  let names = [];
  try {
    names = fs.readdirSync(tmpDir);
  } catch (error) {
    return [];
  }
  return names
    .filter((name) => LEGACY_TEMP_FILE.test(name))
    .map((name) => path.join(tmpDir, name))
    .filter((file) => removeFile(file));
}

// 删旧语音插件下载的 whisper 模型；目录清空后连目录一起去掉（非空则 rmdir 失败，正好保留）
function removeWhisperModels(modelDir) {
  let names = [];
  try {
    names = fs.readdirSync(modelDir);
  } catch (error) {
    return [];
  }
  const removed = names
    .filter((name) => LEGACY_MODEL_FILE.test(name))
    .map((name) => path.join(modelDir, name))
    .filter((file) => removeFile(file));
  if (removed.length) {
    try {
      fs.rmdirSync(modelDir);
    } catch (error) {
      // 目录里还有别的东西，保留
    }
  }
  return removed;
}

// 标记文件记录已清理到的版本；旧标记（无 version 或版本更低）会再清一次，补齐新增的清理项
function cleanupDone(markerFile) {
  if (!markerFile) return false;
  try {
    if (!fs.existsSync(markerFile)) return false;
    const done = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
    return Number(done && done.version) >= CLEANUP_VERSION;
  } catch (error) {
    return false;
  }
}

// 一次性清理。dataDirs：可能写过残留的目录（打包版=userData，开发版=仓库根）；
// configFile：config.json；markerFile：清理标记；whisperModelDir：旧语音模型目录。
function runRemovedPluginCleanup({ dataDirs = [], tmpDir = os.tmpdir(), configFile = '', markerFile = '', whisperModelDir = WHISPER_MODEL_DIR } = {}) {
  if (cleanupDone(markerFile)) return { ran: false, removed: [] };
  const removed = [];
  if (configFile && pruneConfigFile(configFile)) removed.push(configFile);
  for (const dir of dataDirs) {
    for (const name of LEGACY_DATA_FILES) {
      const file = path.join(dir, name);
      if (removeFile(file)) removed.push(file);
    }
  }
  removed.push(...removeTempRecordings(tmpDir));
  removed.push(...removeWhisperModels(whisperModelDir));
  if (markerFile) {
    try {
      fs.writeFileSync(markerFile, JSON.stringify({ version: CLEANUP_VERSION, at: Date.now() }, null, 2) + '\n');
    } catch (error) {
      // 标记写不进去最多下次再清一遍，不影响结果
    }
  }
  return { ran: true, removed };
}

module.exports = {
  REMOVED_CONFIG_KEYS,
  LEGACY_DATA_FILES,
  LEGACY_MODEL_FILE,
  WHISPER_MODEL_DIR,
  MARKER_FILE,
  CLEANUP_VERSION,
  stripRemovedConfigKeys,
  runRemovedPluginCleanup,
  pruneConfigFile,
  removeTempRecordings,
  removeWhisperModels,
  cleanupDone,
};
