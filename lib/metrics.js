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
  const tokenTotal = events
    .filter((event) => event.event === AUDIT_EVENT.DISPATCH_DONE)
    .reduce((sum, event) => sum + (Number(event.tokensUsed) || 0), 0);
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
  };
}

function getMetrics(periodDays = DEFAULT_PERIOD_DAYS) {
  return calculateMetrics(readAuditEvents(periodDays), periodDays);
}

module.exports = { AUDIT_EVENT, calculateMetrics, getMetrics, readAuditEvents };
