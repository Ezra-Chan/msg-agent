'use strict';

const path = require('path');

function downloadPercent(downloadedBytes, totalBytes) {
  if (!Number.isFinite(downloadedBytes) || !Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)));
}

function downloadName(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    return path.basename(decodeURIComponent(new URL(raw).pathname));
  } catch (_) {
    return path.basename(raw);
  }
}

function createPipDownloadTracker(onProgress) {
  let buffer = '';
  let currentName = '';
  let lastProgress = null;

  const emitLine = (line) => {
    const clean = String(line || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').trim();
    if (!clean) return;

    const downloading = clean.match(/^Downloading\s+(\S+)/i);
    if (downloading) currentName = downloadName(downloading[1]);

    const raw = clean.match(/\bProgress\s+(\d+)\s+of\s+(\d+)\b/i);
    if (!raw) return;
    const downloadedBytes = Number(raw[1]);
    const totalBytes = Number(raw[2]);
    const percent = downloadPercent(downloadedBytes, totalBytes);
    if (percent == null) return;

    const progress = { downloadName: currentName, downloadedBytes, totalBytes, downloadPercent: percent };
    if (lastProgress
      && progress.downloadName === lastProgress.downloadName
      && progress.downloadedBytes === lastProgress.downloadedBytes
      && progress.totalBytes === lastProgress.totalBytes) return;
    lastProgress = progress;
    onProgress?.(progress);
  };

  return (output) => {
    buffer += String(output || '').replace(/\r/g, '\n');
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    lines.forEach(emitLine);
    return lastProgress;
  };
}

function contentLengthFromHeaders(headers) {
  let contentLength = 0;
  for (const match of String(headers || '').matchAll(/^content-length:\s*(\d+)\s*$/gim)) {
    contentLength = Number(match[1]) || contentLength;
  }
  return contentLength;
}

module.exports = { contentLengthFromHeaders, createPipDownloadTracker, downloadPercent };
