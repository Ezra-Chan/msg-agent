'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { dataPath } = require('../../lib/paths');
const { isWebUrl } = require('./browser-url');
const LIBRARY_LIMIT = 5000;
const CLOSED_LIMIT = 50;
const IMPORT_LIMIT = 10 * 1024 * 1024;
const LIBRARY_ACTION = Object.freeze({ ADD: 'add', REMOVE: 'remove', CLEAR_HISTORY: 'clearHistory', REMOVE_HISTORY: 'removeHistory', CLEAR_CLOSED: 'clearClosed' });

function decodeHtml(value) {
  const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  return value.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (match, entity) => {
    if (entity.startsWith('#')) {
      const number = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : '';
    }
    return entities[entity.toLowerCase()] || match;
  });
}

function parseBookmarkHtml(html) {
  const bookmarks = [];
  const folders = [];
  let pendingFolder = '';
  for (const match of html.matchAll(/<H3\b[^>]*>([\s\S]*?)<\/H3>|<DL\b[^>]*>|<\/DL>|<A\b([^>]*)>([\s\S]*?)<\/A>/gi)) {
    if (match[1] !== undefined) pendingFolder = decodeHtml(match[1].replace(/<[^>]*>/g, ''));
    else if (/^<DL/i.test(match[0])) { folders.push(pendingFolder); pendingFolder = ''; }
    else if (/^<\/DL/i.test(match[0])) folders.pop();
    else {
      const href = match[2].match(/\bHREF\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const url = decodeHtml(href?.[1] || href?.[2] || '');
      if (isWebUrl(url)) bookmarks.push({ url, title: decodeHtml(match[3].replace(/<[^>]*>/g, '')), folder: folders.filter(Boolean).join('/') });
    }
  }
  return bookmarks;
}

function flattenChromeBookmarks(roots) {
  const result = [];
  const visit = (node, folders) => {
    if (node.type === 'url' && isWebUrl(node.url)) result.push({ url: node.url, title: node.name || node.url, folder: folders.join('/') });
    if (Array.isArray(node.children)) for (const child of node.children) visit(child, node.name ? [...folders, node.name] : folders);
  };
  for (const root of Object.values(roots || {})) visit(root, []);
  return result;
}

function chromeDirectory() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library/Application Support/Google/Chrome');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/User Data');
  return path.join(os.homedir(), '.config/google-chrome');
}

class BrowserLibrary {
  constructor(file = dataPath('browser-library.json')) {
    this.file = file;
    this.data = { bookmarks: [], history: [], recentlyClosed: [], openTabs: [] };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(file, 'utf8'))); }
    catch (error) { if (error.code !== 'ENOENT') this.error = '浏览器资料读取失败；请备份原文件后重试'; }
  }
  get() { return { ...this.data, error: this.error }; }
  save() {
    if (this.error) throw new Error(this.error);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(`${this.file}.tmp`, this.file);
  }
  visit({ url, title }) {
    if (!isWebUrl(url)) return;
    this.data.history.unshift({ id: crypto.randomUUID(), url, title: title || url, visitedAt: Date.now() });
    this.data.history = this.data.history.slice(0, LIBRARY_LIMIT);
    this.save();
  }
  closed(tab) {
    if (!isWebUrl(tab.url)) return;
    this.data.recentlyClosed.unshift({ id: crypto.randomUUID(), url: tab.url, title: tab.title || tab.url, closedAt: Date.now() });
    this.data.recentlyClosed = this.data.recentlyClosed.slice(0, CLOSED_LIMIT);
    this.save();
  }
  remember(tabs) {
    const next = tabs.filter((tab) => !tab.incognito && !tab.appPreview && isWebUrl(tab.url)).map(({ url, title }) => ({ url, title }));
    if (JSON.stringify(next) === JSON.stringify(this.data.openTabs)) return;
    this.data.openTabs = next;
    this.save();
  }
  import(bookmarks) {
    if (!Array.isArray(bookmarks) || bookmarks.length > LIBRARY_LIMIT) throw new Error('书签格式不正确或超过 5000 条');
    let added = 0;
    const next = [...this.data.bookmarks];
    for (const item of bookmarks) {
      if (!isWebUrl(item.url)) continue;
      const url = new URL(item.url).href;
      const folder = String(item.folder || '').slice(0, 500);
      if (next.some((existing) => existing.url === url && existing.folder === folder)) continue;
      if (next.length >= LIBRARY_LIMIT) throw new Error('书签最多保存 5000 条');
      next.push({ id: crypto.randomUUID(), url, title: String(item.title || url).slice(0, 500), folder });
      added += 1;
    }
    this.data.bookmarks = next;
    this.save();
    return { added, skipped: bookmarks.length - added, ...this.get() };
  }
  update({ action, item, id }) {
    if (action === LIBRARY_ACTION.ADD) {
      if (!isWebUrl(item?.url)) throw new Error('仅支持收藏 HTTP/HTTPS 网页');
      if (id) this.data.bookmarks = this.data.bookmarks.filter((bookmark) => bookmark.id !== id);
      return this.import([item]);
    }
    if (action === LIBRARY_ACTION.REMOVE) this.data.bookmarks = this.data.bookmarks.filter((bookmark) => bookmark.id !== id);
    else if (action === LIBRARY_ACTION.REMOVE_HISTORY) this.data.history = this.data.history.filter((entry) => entry.id !== id);
    else if (action === LIBRARY_ACTION.CLEAR_HISTORY) { this.data.history = []; this.data.recentlyClosed = []; }
    else if (action === LIBRARY_ACTION.CLEAR_CLOSED) this.data.recentlyClosed = [];
    else throw new Error('未知浏览器资料操作');
    this.save();
    return this.get();
  }
  profiles() {
    const directory = chromeDirectory();
    if (!fs.existsSync(directory)) return [];
    let names = {};
    try { names = JSON.parse(fs.readFileSync(path.join(directory, 'Local State'), 'utf8')).profile?.info_cache || {}; } catch (_) {}
    return fs.readdirSync(directory).filter((name) => /^(Default|Profile \d+)$/.test(name) && fs.existsSync(path.join(directory, name, 'Bookmarks'))).map((id) => ({ id, name: names[id]?.name || id }));
  }
  readChrome(profileId) {
    if (!this.profiles().some((profile) => profile.id === profileId)) throw new Error('Chrome 配置不存在');
    const file = path.join(chromeDirectory(), profileId, 'Bookmarks');
    if (fs.statSync(file).size > IMPORT_LIMIT) throw new Error('书签文件超过 10 MB');
    return flattenChromeBookmarks(JSON.parse(fs.readFileSync(file, 'utf8')).roots);
  }
}

module.exports = { BrowserLibrary, parseBookmarkHtml, flattenChromeBookmarks, LIBRARY_ACTION, IMPORT_LIMIT };
