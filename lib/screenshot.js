'use strict';
// 截图归档:把 subAgent 截的本地 png 拼进 markdown → webcli upload 建 JoySpace 文档(图片自动传 CDN)。
// 全程 try/catch,任一步失败返回 null(不阻断主流程,仅无 docLink)。

const fs = require('fs');
const { createDoc } = require('./joyspace');

// shotPaths: 本地 png 绝对路径数组;title: 文档标题;resultText: subAgent 的文字结果(清理过更好)
// 返回 { link, pageId } 或 null
async function archiveShots({ shotPaths, title, resultText }) {
  const paths = (shotPaths || []).filter((p) => { try { return fs.existsSync(p); } catch (_) { return false; } });
  if (!paths.length) return null;
  try {
    // 本地图片路径直接写进 markdown,webcli upload 时会自动上传 CDN 并替换路径。
    const imgMd = paths.map((p, i) => `### 截图 ${i + 1}\n\n![截图${i + 1}](${p})`).join('\n\n');
    const body = `${resultText ? resultText + '\n\n---\n\n' : ''}## 效果截图\n\n${imgMd}`;
    const doc = await createDoc({ title: (title || '效果截图').slice(0, 60), markdown: body });
    return doc;
  } catch (e) {
    return null;   // 归档失败不阻断主流程
  }
}

module.exports = { archiveShots };
