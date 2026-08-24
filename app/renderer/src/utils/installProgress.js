import { fmtSize } from './format.js';

export function installPercent(progress) {
  if (Number.isFinite(progress?.downloadedBytes) && Number.isFinite(progress?.totalBytes) && progress.totalBytes > 0) {
    return Math.max(0, Math.min(100, Math.round((progress.downloadedBytes / progress.totalBytes) * 100)));
  }
  return Number.isFinite(progress?.percent) ? progress.percent : 0;
}

export function downloadDetail(progress) {
  if (!Number.isFinite(progress?.downloadedBytes) || !Number.isFinite(progress?.totalBytes) || progress.totalBytes <= 0) return '';
  const name = progress.downloadName ? `当前文件：${progress.downloadName} · ` : '';
  return `${name}${fmtSize(progress.downloadedBytes)} / ${fmtSize(progress.totalBytes)}`;
}
