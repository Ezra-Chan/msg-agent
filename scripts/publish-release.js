#!/usr/bin/env node
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { compareVersions, parseVersion } = require('../lib/updater');

const root = path.join(__dirname, '..');
const apiRoot = 'https://coding.jd.com/webapi/projects/chenxin559/msg-agent';
const releasePage = 'http://xingyun.jd.com/codingRoot/chenxin559/msg-agent/releases/';
const version = require('../package.json').version;
const tagName = `v${version}`;

function step(current, total, text) {
  const width = 20;
  const complete = Math.round((current / total) * width);
  console.log(`[${'='.repeat(complete)}${' '.repeat(width - complete)}] ${current}/${total} ${text}`);
}

function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function readSsoToken() {
  if (process.env.JD_SSO_TOKEN) return process.env.JD_SSO_TOKEN;
  try {
    const cache = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.jd-sso', 'cache.json'), 'utf8'));
    if (cache.ssoToken && (!cache.expiresAt || cache.expiresAt > Date.now())) return cache.ssoToken;
  } catch (_) {}
  throw new Error('缺少有效京东登录态，请先执行 jd_sso_login，或设置 JD_SSO_TOKEN');
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    redirect: 'follow',
    headers: {
      Accept: 'application/json',
      Cookie: `sso.jd.com=${readSsoToken()}`,
      ...(options.headers || {}),
    },
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`发行版接口返回 ${response.status}：${detail}`);
  }
  return response;
}

function parseArguments() {
  const notesIndex = process.argv.indexOf('--notes-file');
  return {
    prerelease: process.argv.includes('--pre'),
    notesFile: notesIndex >= 0 ? process.argv[notesIndex + 1] : '',
  };
}

function validateRepository() {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`package.json 版本号不符合语义化版本：${version}`);
  if (git(['branch', '--show-current']) !== 'main') throw new Error('只能从 main 分支发布');
  if (git(['status', '--porcelain'])) throw new Error('工作区不干净，请先提交版本号和本次发行内容');
  git(['fetch', 'origin', 'main']);
  git(['fetch', 'origin', '--tags']);
  if (git(['rev-parse', 'HEAD']) !== git(['rev-parse', 'origin/main'])) throw new Error('本地 main 与 origin/main 不一致，请先同步并推送');
}

function findArtifacts() {
  const releaseDir = path.join(root, 'dist-app', 'release');
  if (!fs.existsSync(releaseDir)) return [];
  const prefix = `msg-agent-${version}-`;
  const files = fs.readdirSync(releaseDir)
    .filter((name) => name.startsWith(prefix) && (name.endsWith('.zip') || name.endsWith('.exe')))
    .map((name) => path.join(releaseDir, name));
  for (const file of files) {
    if (!fs.existsSync(`${file}.sha256`)) throw new Error(`缺少校验文件：${path.basename(file)}.sha256`);
  }
  if (files.length === 0) throw new Error(`未找到 ${version} 的发行产物，请先执行 npm run release:build`);
  return files.flatMap((file) => [file, `${file}.sha256`]);
}

function selectPreviousReleaseTag(tags, currentVersion) {
  return tags
    .filter((tag) => {
      const parsed = parseVersion(tag);
      return parsed && !parsed.prerelease && compareVersions(parsed.value, currentVersion) < 0;
    })
    .sort((left, right) => compareVersions(right, left))[0] || '';
}

function releaseNotes(notesFile) {
  if (notesFile) return fs.readFileSync(path.resolve(notesFile), 'utf8').trim();
  let previousTag = '';
  try {
    previousTag = selectPreviousReleaseTag(git(['tag', '--list', 'v*']).split('\n').filter(Boolean), version);
  } catch (_) {}
  const range = previousTag ? `${previousTag}..HEAD` : 'HEAD';
  const commits = git(['log', range, '--pretty=format:- %s']);
  return commits || `发布 ${tagName}`;
}

async function uploadArtifacts(files) {
  const form = new FormData();
  for (const file of files) {
    form.append('files', await fs.openAsBlob(file, { type: 'application/octet-stream' }), path.basename(file));
  }
  const response = await request(`${apiRoot}/releases/binaries`, { method: 'POST', body: form });
  const uploaded = await response.json();
  if (!Array.isArray(uploaded) || uploaded.length !== files.length) throw new Error('发行产物上传结果不完整');
  return uploaded;
}

async function ensureReleaseAbsent() {
  const response = await request(`${apiRoot}/releases?keyword=${encodeURIComponent(tagName)}&per_page=20&page=1`);
  const releases = await response.json();
  if (Array.isArray(releases) && releases.some((release) => release.tagName === tagName)) {
    throw new Error(`${tagName} 已存在，请提升 package.json 版本号后重试`);
  }
}

async function publishRelease(uploaded, options) {
  const response = await request(`${apiRoot}/releases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tagName,
      ref: git(['rev-parse', 'HEAD']),
      releaseTitle: `msg-agent ${tagName}`,
      description: releaseNotes(options.notesFile),
      status: 'FORMAL',
      preFlag: options.prerelease ? 'PRE' : 'NOT_PRE',
      linkIds: uploaded.map((file) => file.id),
    }),
  });
  return response.json();
}

async function main() {
  const options = parseArguments();
  step(1, 4, '校验 main 分支、版本号和远端状态');
  validateRepository();
  await ensureReleaseAbsent();
  step(2, 4, '检查发行产物和 SHA-256 校验文件');
  const artifacts = findArtifacts();
  step(3, 4, `上传 ${artifacts.length} 个文件`);
  const uploaded = await uploadArtifacts(artifacts);
  step(4, 4, `创建${options.prerelease ? '预' : '正式'}发行版 ${tagName}`);
  await publishRelease(uploaded, options);
  console.log(`发行完成：${releasePage}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`发行失败：${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { selectPreviousReleaseTag };
