'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { resolveExistingPath } = require('../app/file-ipc');

test('会话过程和执行结果中的文件路径可定位到系统文件夹', () => {
  const taskCard = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const appSource = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');
  const openLinkSource = fs.readFileSync('app/renderer/src/utils/openLink.js', 'utf8');
  const markdown = fs.readFileSync('app/renderer/src/utils/markdown.js', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const fileIpc = fs.readFileSync('app/file-ipc.js', 'utf8');
  assert.match(markdown, /export function isLocalPath/);
  assert.match(markdown, /RELATIVE_LOCAL_PATH_PATTERN/);
  assert.match(markdown, /inline-code\$\{pathClass\}/);
  assert.match(markdown, /local-path-candidate/);
  assert.match(taskCard, /pathExists\(node\.textContent/);
  assert.match(taskCard, /classList\.toggle\('local-path'/);
  assert.match(taskCard, /code\.inline-code\.local-path/);
  assert.match(styles, /\.local-path:hover/);
  assert.doesNotMatch(styles, /\.inline-code:hover/);
  assert.match(taskCard, /window\.agent\.revealPath\(filePath, workdir/);
  assert.match(taskCard, /const href = a\.dataset\.href;[\s\S]*?isLocalPath\(href\)[\s\S]*?pathExists\?\.\(target\.path, workdir/);
  assert.match(taskCard, /const href = a\.dataset\.href;[\s\S]*?window\.agent\?\.revealPath\?\.\(href, workdir/);
  assert.match(taskCard, /workspaceInfo\(currentConvId\)/);
  assert.match(taskCard, /if \(\(e\.metaKey \|\| e\.ctrlKey\) && convId\) \{[\s\S]*?code-workspace:reveal-file/);
  assert.match(taskCard, /code-workspace:reveal-file/);
  assert.match(taskCard, /dataset\.editorOpenable/);
  assert.match(taskCard, /result\?\.editorOpenable === true/);
  assert.match(taskCard, /PLAIN_LOCAL_PATH_PATTERN/);
  assert.match(taskCard, /plain-local-path local-path-candidate/);
  assert.match(taskCard, /querySelectorAll\('\.local-path-candidate'\)/);
  assert.match(taskCard, /const observer = new MutationObserver\(refreshPaths\)/);
  assert.match(taskCard, /observer\.observe\(container, \{ childList: true, subtree: true \}\)/);
  assert.doesNotMatch(taskCard, /observer\.observe\(container, \{[^}]*attributes: true/);
  assert.match(taskCard, /requestAnimationFrame\(\(\) => \{[\s\S]*?verifyLocalPaths/);
  assert.match(taskCard, /msg\?\.originalResult,[\s\S]*?msg\?\.repairResult,[\s\S]*?msg\?\.result,[\s\S]*?resultExpanded,[\s\S]*?taskWorkdir/);
  assert.match(fileIpc, /const workspacePath = insideWorkspace/);
  assert.match(fileIpc, /editorOpenable: !!workspacePath && isFileOpenable/);
  assert.match(preload, /pathExists: \(file, workdir\) => ipcRenderer\.invoke\('path:exists'/);
  assert.match(fileIpc, /fs\.statSync\(resolvedPath\)\.isDirectory\(\)/);
  assert.match(fileIpc, /shell\.showItemInFolder\(resolvedPath\)/);
  assert.match(appSource, /window\.addEventListener\('app:open-link', openLink\)/);
  assert.match(appSource, /shouldUseBuiltInBrowser\(url, browserEnabled\)/);
  assert.match(appSource, /await newWebTab\(false, url\)/);
  assert.match(appSource, /if \(result\?\.ok\) return/);
  assert.match(appSource, /await window\.agent\?\.openExternal\?\.\(url\)/);
  assert.match(openLinkSource, /app:open-link/);
});

test('网页链接按内置浏览器开关分流', async () => {
  const source = fs.readFileSync('app/renderer/src/utils/openLink.js', 'utf8');
  const links = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  assert.equal(links.shouldUseBuiltInBrowser('https://example.com', true), true);
  assert.equal(links.shouldUseBuiltInBrowser('http://example.com', true), true);
  assert.equal(links.shouldUseBuiltInBrowser('https://example.com', false), false);
  assert.equal(links.shouldUseBuiltInBrowser('ftp://example.com/file.zip', true), false);
});

test('无扩展名相对目录按工作目录确认后才显示点击态', async () => {
  const markdownSource = fs.readFileSync('app/renderer/src/utils/markdown.js', 'utf8');
  const markdown = await import(`data:text/javascript;base64,${Buffer.from(markdownSource).toString('base64')}`);
  assert.equal(markdown.isLocalPath('app/renderer'), true);
  assert.equal(markdown.isLocalPath('/Users/example/msg-agent/app/renderer/src/components/TaskCard.jsx:759'), true);
  assert.equal(markdown.isLocalPath('lib/joyanywhere/worker.js:117'), true);
  assert.equal(markdown.isLocalPath('dist-app/release/msg-agent-1.2.0-mac-arm64.zip'), true);
  assert.equal(markdown.isLocalPath('/Users/example/msg-agent/README.md:1'), true);
  assert.equal(markdown.isLocalPath('accepted / duplicate / rejected'), false);
  assert.equal(markdown.isLocalPath('272/272'), false);
  assert.match(
    markdown.mdBlock('[README](/Users/example/msg-agent/README.md:1)'),
    /<a href="\/Users\/example\/msg-agent\/README\.md:1" class="md-link" data-href="\/Users\/example\/msg-agent\/README\.md:1">README<\/a>/,
  );
  assert.match(
    markdown.mdBlock(markdown.enhanceMarkdownLocalPaths('文件：/Users/example/msg-agent/app/renderer/src/components/TaskCard.jsx:759')),
    /inline-code local-path-candidate/,
  );
  assert.equal(
    markdown.enhanceMarkdownLocalPaths('已有：`/Users/example/msg-agent/app/renderer/src/components/TaskCard.jsx:759`'),
    '已有：`/Users/example/msg-agent/app/renderer/src/components/TaskCard.jsx:759`',
  );
  assert.match(markdown.mdInline('`app/renderer`'), /local-path-candidate/);
  assert.match(markdown.mdInline('`\/Users\/example\/msg-agent\/app\/renderer\/src\/components\/TaskCard.jsx:759`'), /local-path-candidate/);
  assert.match(markdown.mdBlock('[下载](ftp://example.com/file.zip)'), /class="md-link"/);
  assert.match(
    markdown.mdBlock('下载地址：https://example.com/file.zip'),
    /<a href="https:\/\/example\.com\/file\.zip" class="md-link" data-href="https:\/\/example\.com\/file\.zip">/,
  );
  assert.match(markdown.mdBlock('FTP：ftp://example.com/file.zip。'), /data-href="ftp:\/\/example\.com\/file\.zip"/);
  assert.doesNotMatch(markdown.mdBlock('`https://example.com/file.zip`'), /class="md-link"/);
  assert.equal((markdown.mdBlock('[官网](https://example.com)').match(/class="md-link"/g) || []).length, 1);
  assert.doesNotMatch(markdown.mdInline('`app/renderer`'), /class="inline-code local-path"/);

  const app = { getPath: () => process.cwd() };
  assert.equal(resolveExistingPath(app, 'app/renderer', process.cwd()), path.join(process.cwd(), 'app/renderer'));
  assert.equal(resolveExistingPath(app, 'lib/joyanywhere/worker.js:117', process.cwd()), path.join(process.cwd(), 'lib/joyanywhere/worker.js'));
  assert.equal(resolveExistingPath(app, path.join(process.cwd(), 'dist-app/preview/missing.zip'), process.cwd()), null);
  assert.equal(resolveExistingPath(app, 'accepted/duplicate/rejected', process.cwd()), null);
});
