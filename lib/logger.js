'use strict';
const fs = require('fs');
const path = require('path');
const { dataPath } = require('./paths');

const LOG_DIR = dataPath('logs');

// 追加一条审计日志到 logs/audit-YYYY-MM-DD.jsonl
function audit(event, data) {
  try {
    if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const file = path.join(LOG_DIR, `audit-${day}.jsonl`);
    const line = JSON.stringify({ ts: now.toISOString(), event, ...data }) + '\n';
    fs.appendFileSync(file, line);
  } catch (e) {
    // 日志失败不阻断主流程
    console.error('[logger] 写日志失败:', e.message);
  }
}

module.exports = { audit };
