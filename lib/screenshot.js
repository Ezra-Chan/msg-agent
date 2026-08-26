'use strict';

// 截图归档:把 subAgent 截的本地 png 拼进 markdown webcli upload 建 JoySpace 文档(图片自动传 CDN)。
// 全程 try/catch,任一步失败返回 null(不阻断主流程,仅无 docLink)。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDoc } = require('./joyspace');

const BROWSER_SCREENSHOT_DIR = path.join(os.tmpdir(), 'msg-agent-browser-screenshots');

// shotPaths: 本地 png 绝对路径数组;title: 文档标题;resultText: subAgent 的文字结果(清理过更好)
// 返回 { link, pageId } 或 null
async function archiveShots({ shotPaths, title, resultText }) {
  const paths = (shotPaths || []).filter((filePath) => {
    try { return fs.existsSync(filePath); } catch (_) { return false; }
  });
  if (!paths.length) return null;
  try {
    // 本地图片路径直接写进 markdown,webcli upload 时会自动上传 CDN并替换路径。
    const imageMarkdown = paths.map((filePath, index) => `### 截图 ${index + 1}\n\n![截图${index + 1}](${filePath})`).join('\n\n');
    const body = `${resultText ? `${resultText}\n\n---\n\n` : ''}## 效果截图\n\n${imageMarkdown}`;
    return await createDoc({ title: (title || '效果截图').slice(0, 60), markdown: body });
  } catch (_) {
    return null;
  } finally {
    for (const filePath of paths) {
      if (path.dirname(path.resolve(filePath)) !== path.resolve(BROWSER_SCREENSHOT_DIR)) continue;
      try { fs.unlinkSync(filePath); } catch (_) {}
    }
  }
}

module.exports = { archiveShots };
