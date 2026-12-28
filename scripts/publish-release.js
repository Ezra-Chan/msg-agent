#!/usr/bin/env node
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { compareVersions, parseVersion } = require('../lib/updater');

const root = path.join(__dirname, '..');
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

function parseGithubRepo(remoteUrl) {
  const value = String(remoteUrl || '').trim();
  const match = value.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
  if (!match) throw new Error(`无法从 git remote 解析 GitHub 仓库：${value}`);
  return { owner: match[1], repo: match[2] };
}

function resolveRepository() {
  return parseGithubRepo(git(['remote', 'get-url', 'origin']));
}

function readGithubToken() {
  if (process.env.GITHUB_TOKEN && process.env.GITHUB_TOKEN.trim()) return process.env.GITHUB_TOKEN.trim();
  if (process.env.GH_TOKEN && process.env.GH_TOKEN.trim()) return process.env.GH_TOKEN.trim();
  try {
    const output = execFileSync('git', ['credential', 'fill'], {
      cwd: root,
      input: 'protocol=https\nhost=github.com\n\n',
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const line = output.split(/\r?\n/).find((item) => item.startsWith('password='));
    const token = line ? line.slice('password='.length).trim() : '';
    if (token) return token;
  } catch (_) {}
  throw new Error('缺少 GitHub 访问凭据：请设置 GITHUB_TOKEN，或先通过 git 凭据登录 GitHub');
}

function githubHeaders(token, extra = {}) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'User-Agent': 'msg-agent-release',
    'X-GitHub-Api-Version': '2022-11-28',
    ...extra,
  };
}

async function githubRequest(url, token, options = {}) {
  const response = await fetch(url, { ...options, headers: githubHeaders(token, options.headers) });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`GitHub API 返回 ${response.status}：${detail}`);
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

async function ensureReleaseAbsent(repo, token) {
  const response = await fetch(`https://api.github.com/repos/${repo.owner}/${repo.repo}/releases/tags/${encodeURIComponent(tagName)}`, {
    headers: githubHeaders(token),
  });
  if (response.status === 404) return;
  if (response.ok) throw new Error(`${tagName} 已存在，请提升 package.json 版本号后重试`);
  const detail = (await response.text()).slice(0, 500);
  throw new Error(`检查发行版失败（${response.status}）：${detail}`);
}

async function createRelease(repo, token, options) {
  const response = await githubRequest(`https://api.github.com/repos/${repo.owner}/${repo.repo}/releases`, token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tag_name: tagName,
      target_commitish: git(['rev-parse', 'HEAD']),
      name: `msg-agent ${tagName}`,
      body: releaseNotes(options.notesFile),
      draft: false,
      prerelease: options.prerelease,
    }),
  });
  return response.json();
}

async function uploadArtifacts(repo, token, releaseId, files) {
  const uploaded = [];
  for (const file of files) {
    const name = path.basename(file);
    const blob = await fs.openAsBlob(file, { type: 'application/octet-stream' });
    const response = await githubRequest(
      `https://uploads.github.com/repos/${repo.owner}/${repo.repo}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`,
      token,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: blob,
      },
    );
    uploaded.push(await response.json());
  }
  return uploaded;
}

async function main() {
  const options = parseArguments();
  const repo = resolveRepository();
  const token = readGithubToken();
  step(1, 4, `校验 main 分支、版本号和远端状态（${repo.owner}/${repo.repo}）`);
  validateRepository();
  await ensureReleaseAbsent(repo, token);
  step(2, 4, '检查发行产物和 SHA-256 校验文件');
  const artifacts = findArtifacts();
  step(3, 4, `创建${options.prerelease ? '预' : '正式'}发行版 ${tagName}`);
  const release = await createRelease(repo, token, options);
  try {
    step(4, 4, `上传 ${artifacts.length} 个文件`);
    const uploaded = await uploadArtifacts(repo, token, release.id, artifacts);
    if (uploaded.length !== artifacts.length) throw new Error('发行产物上传结果不完整');
  } catch (error) {
    // 上传失败时撤掉刚创建的发行版，避免留下缺少安装包的半成品
    await fetch(`https://api.github.com/repos/${repo.owner}/${repo.repo}/releases/${release.id}`, {
      method: 'DELETE',
      headers: githubHeaders(token),
    }).catch(() => {});
    throw error;
  }
  console.log(`发行完成：${release.html_url || `https://github.com/${repo.owner}/${repo.repo}/releases/tag/${tagName}`}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`发行失败：${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { parseGithubRepo, selectPreviousReleaseTag };
