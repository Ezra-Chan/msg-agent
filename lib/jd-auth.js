'use strict';
// 京东内网鉴权:读 ~/.jd-sso/cache.json(由 o2/jd-sso 登录后写入),供图床/JoySpace 等 HTTP 接口带 cookie。
// cache 结构:{ ssoToken, meToken, erp, name, teamId, expiresAt, ... }

const fs = require('fs');
const os = require('os');
const path = require('path');

const CACHE = path.join(os.homedir(), '.jd-sso', 'cache.json');

// 读登录态。过期或不存在返回 null(调用方据此降级跳过,不阻断主流程)。
function readSso() {
  try {
    const d = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
    if (!d || !d.ssoToken) return null;
    if (d.expiresAt && Date.now() > d.expiresAt) return null;   // 过期
    return d;
  } catch (e) { return null; }
}

// 拼 Cookie 头:图床(file-ee)用 me_token,JoySpace(apijoyspace)用 sso.jd.com;两个都带更保险。
function cookieHeader(sso) {
  const s = sso || readSso();
  if (!s) return '';
  const parts = [];
  if (s.ssoToken) parts.push(`sso.jd.com=${s.ssoToken}`);
  if (s.meToken) parts.push(`me_token=${s.meToken}`);
  return parts.join('; ');
}

module.exports = { readSso, cookieHeader, CACHE };
