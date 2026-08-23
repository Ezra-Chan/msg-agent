'use strict';

const fs = require('fs');
const path = require('path');
const { dataPath } = require('./paths');

const DEFAULT_PERIOD_DAYS = 30;
const AUDIT_EVENT = Object.freeze({
  ROUTED: 'routed',
  ROUTE_CORRECTED: 'route_corrected',
  DISPATCH_START: 'dispatch_start',
  DISPATCH_DONE: 'dispatch_done',
  DISPATCH_ERROR: 'dispatch_error',
  NEEDS_INPUT: 'needs_input',
  REVIEW_DONE: 'review_done',
  MODEL_USAGE: 'model_usage',
});

const EMPTY_TOKEN_USAGE = Object.freeze({
  input: 0,
  cacheCreate: 0,
  cacheRead: 0,
  output: 0,
  total: 0,
});

function readAuditEvents(periodDays = DEFAULT_PERIOD_DAYS) {
  const logsDir = dataPath('logs');
  if (!fs.existsSync(logsDir)) return [];
  const since = Date.now() - Math.max(1, periodDays) * 24 * 60 * 60 * 1000;
  const files = fs.readdirSync(logsDir)
    .filter((name) => /^audit-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
    .sort();
  const events = [];
  for (const name of files) {
    const lines = fs.readFileSync(path.join(logsDir, name), 'utf8').split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line);
        if (!event.ts || new Date(event.ts).getTime() >= since) events.push(event);
      } catch (_) {}
    }
  }
  return events;
}

function ratio(numerator, denominator) {
  return denominator ? Math.round((numerator / denominator) * 1000) / 10 : null;
}

function localDayKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function tokenUsageOf(event) {
  const breakdown = event && event.tokenBreakdown;
  const input = Math.max(0, Number(breakdown && breakdown.input) || 0);
  const cacheCreate = Math.max(0, Number(breakdown && breakdown.cacheCreate) || 0);
  const cacheRead = Math.max(0, Number(breakdown && breakdown.cacheRead) || 0);
  const output = Math.max(0, Number(breakdown && breakdown.output) || 0);
  const calculatedTotal = input + cacheCreate + cacheRead + output;
  return {
    input,
    cacheCreate,
    cacheRead,
    output,
    total: calculatedTotal || Math.max(0, Number(event && event.tokensUsed) || 0),
  };
}

function addTokenUsage(target, usage) {
  for (const key of Object.keys(EMPTY_TOKEN_USAGE)) target[key] += usage[key];
  return target;
}

function calculateTokenMetrics(events, now = new Date()) {
  const usageEvents = events.filter((event) => event.event === AUDIT_EVENT.MODEL_USAGE);
  const legacyEvents = events.filter((event) => event.event === AUDIT_EVENT.DISPATCH_DONE && !event.usageTracked);
  const rows = new Map();

  for (const event of [...usageEvents, ...legacyEvents]) {
    const day = localDayKey(event.ts);
    if (!day) continue;
    const engine = event.engine || 'unknown';
    const model = event.model || (event.event === AUDIT_EVENT.MODEL_USAGE ? '默认模型' : '历史记录（模型未知）');
    const key = `${day}\u0000${engine}\u0000${model}`;
    if (!rows.has(key)) rows.set(key, { day, engine, model, ...EMPTY_TOKEN_USAGE });
    addTokenUsage(rows.get(key), tokenUsageOf(event));
  }

  const dailyModelUsage = [...rows.values()].sort((left, right) => (
    right.day.localeCompare(left.day)
      || right.total - left.total
      || left.model.localeCompare(right.model)
  ));
  const today = localDayKey(now);
  const todayTokenUsage = dailyModelUsage
    .filter((row) => row.day === today)
    .reduce((total, row) => addTokenUsage(total, row), { ...EMPTY_TOKEN_USAGE });

  return { dailyModelUsage, today, todayTokenUsage };
}

function calculateMetrics(events, periodDays = DEFAULT_PERIOD_DAYS) {
  const routed = events.filter((event) => event.event === AUDIT_EVENT.ROUTED && event.decision && event.decision.projectId);
  const corrections = events.filter((event) => event.event === AUDIT_EVENT.ROUTE_CORRECTED);
  const executionEvents = events.filter((event) => event.source !== 'review' && event.source !== 'orchestrate-review');
  const dispatchStarts = executionEvents.filter((event) => event.event === AUDIT_EVENT.DISPATCH_START);
  const dispatchDone = executionEvents.filter((event) => event.event === AUDIT_EVENT.DISPATCH_DONE && !event.isError);
  const dispatchErrors = executionEvents.filter((event) => event.event === AUDIT_EVENT.DISPATCH_ERROR);
  const needsInput = executionEvents.filter((event) => event.event === AUDIT_EVENT.NEEDS_INPUT);
  const failedReviews = executionEvents.filter((event) => event.event === AUDIT_EVENT.REVIEW_DONE && event.passed === false);
  const firstPassSuccess = Math.max(0, dispatchDone.length - needsInput.length - failedReviews.length);
  const completedTotal = dispatchDone.length + dispatchErrors.length;
  const tokenMetrics = calculateTokenMetrics(events);
  const tokenTotal = tokenMetrics.dailyModelUsage.reduce((sum, row) => sum + row.total, 0);
  const projectCounts = new Map();
  for (const event of dispatchStarts) {
    if (!event.projectId || event.projectId === '__general__') continue;
    projectCounts.set(event.projectId, (projectCounts.get(event.projectId) || 0) + 1);
  }
  const projectHeat = [...projectCounts.entries()]
    .map(([projectId, count]) => ({ projectId, count }))
    .sort((left, right) => right.count - left.count || left.projectId.localeCompare(right.projectId))
    .slice(0, 10);

  return {
    periodDays,
    routeAccuracy: ratio(Math.max(0, routed.length - corrections.length), routed.length),
    firstPassSuccessRate: ratio(firstPassSuccess, completedTotal),
    needsInputRate: ratio(needsInput.length, dispatchStarts.length),
    tokenTotal,
    routedCount: routed.length,
    completedCount: dispatchDone.length,
    needsInputCount: needsInput.length,
    projectHeat,
    ...tokenMetrics,
  };
}

function getMetrics(periodDays = DEFAULT_PERIOD_DAYS) {
  return calculateMetrics(readAuditEvents(periodDays), periodDays);
}

module.exports = { AUDIT_EVENT, calculateMetrics, calculateTokenMetrics, getMetrics, readAuditEvents };
