export const UPDATE_CHECK_CACHE_KEY = 'lastDailyUpdateCheck';
export const UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000;
export const UPDATE_CHECK_BUCKET_HOURS = 4;

export function localDateKey(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');
}

export function updateCheckPeriodKey(date = new Date(), currentVersion = '') {
  const bucket = Math.floor(date.getHours() / UPDATE_CHECK_BUCKET_HOURS);
  return `${localDateKey(date)}-${bucket}-${currentVersion}`;
}
