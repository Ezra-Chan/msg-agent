'use strict';
// JoySpace + 京东图床封装(纯 HTTP,node 直调)。已实测:
//   图床  POST file-ee.jd.com/file/uploadImg.action  → {code:0, path:"https://..360buyimg.com/..png"}
//   建档  POST apijoyspace.jd.com/v1/pages           → {status:'success', data:{id, ...}}
// 鉴权走 lib/jd-auth 的 cookie。任一失败抛错,由上层 screenshot.archiveShots 统一降级。

const fs = require('fs');
const { readSso, cookieHeader } = require('./jd-auth');

// 归档到私人空间的 msg-agent 文件夹(已存在)
const TEAM_ID = '$oovNG6n0wrcVufx2IE36';
const FOLDER_ID = 'gXRFZs7vuzrWr3z1dUBx';

// 上传本地图片,返回可访问 URL(360buyimg CDN)
async function uploadImage(pngPath) {
  const sso = readSso();
  if (!sso) throw new Error('未登录京东(jd-sso 缓存缺失或过期)');
  const buf = fs.readFileSync(pngPath);
  const fd = new FormData();
  fd.append('upload', new Blob([buf], { type: 'image/png' }), 'shot.png');
  fd.append('appId', 'ee');
  fd.append('pin', sso.erp);
  fd.append('clientType', 'mac');
  const r = await fetch('https://file-ee.jd.com/file/uploadImg.action', {
    method: 'POST', body: fd, headers: { Accept: 'image/*', Cookie: cookieHeader(sso) },
  });
  const j = await r.json().catch(() => null);
  if (!j || j.code !== 0 || !j.path) throw new Error(`图床上传失败: ${(j && j.msg) || r.status}`);
  return j.path;
}

// 建 markdown 文档到 msg-agent 文件夹,返回 { pageId, link }
async function createDoc({ title, markdown }) {
  const sso = readSso();
  if (!sso) throw new Error('未登录京东(jd-sso 缓存缺失或过期)');
  const payload = {
    title: title || '未命名', page_type: 13,
    teamId: TEAM_ID, folderId: FOLDER_ID,
    content: [{ value: markdown || '' }], contentType: 'markdown',
  };
  const r = await fetch('https://apijoyspace.jd.com/v1/pages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieHeader(sso) },
    body: JSON.stringify(payload),
  });
  const j = await r.json().catch(() => null);
  const id = j && j.data && j.data.id;
  if (!j || j.status !== 'success' || !id) throw new Error(`JoySpace 建档失败: ${(j && j.message) || r.status}`);
  return { pageId: id, link: `https://joyspace.jd.com/pages/${id}` };
}

module.exports = { uploadImage, createDoc, TEAM_ID, FOLDER_ID };
