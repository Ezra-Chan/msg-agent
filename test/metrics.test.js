'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { calculateMetrics } = require('../lib/metrics');

test('按天和模型汇总四类 Token，并计算当天所有模型总量', () => {
  const now = new Date();
  const ts = now.toISOString();
  const metrics = calculateMetrics([
    {
      ts,
      event: 'model_usage',
      engine: 'claude',
      model: 'claude-opus',
      tokenBreakdown: { input: 10, cacheCreate: 20, cacheRead: 30, output: 5 },
      tokensUsed: 65,
    },
    {
      ts,
      event: 'model_usage',
      engine: 'claude',
      model: 'claude-opus',
      tokenBreakdown: { input: 2, cacheCreate: 3, cacheRead: 4, output: 1 },
      tokensUsed: 10,
    },
    {
      ts,
      event: 'model_usage',
      engine: 'codex',
      model: 'gpt-5',
      tokenBreakdown: { input: 7, cacheCreate: 0, cacheRead: 8, output: 9 },
      tokensUsed: 24,
    },
    {
      ts,
      event: 'dispatch_done',
      usageTracked: true,
      tokensUsed: 65,
      tokenBreakdown: { input: 10, cacheCreate: 20, cacheRead: 30, output: 5 },
    },
  ], 30);

  assert.equal(metrics.dailyModelUsage.length, 2);
  assert.deepEqual(metrics.dailyModelUsage.find((row) => row.model === 'claude-opus'), {
    day: metrics.today,
    engine: 'claude',
    model: 'claude-opus',
    input: 12,
    cacheCreate: 23,
    cacheRead: 34,
    output: 6,
    total: 75,
  });
  assert.deepEqual(metrics.todayTokenUsage, {
    input: 19,
    cacheCreate: 23,
    cacheRead: 42,
    output: 15,
    total: 99,
  });
  assert.equal(metrics.tokenTotal, 99);
});

test('旧审计日志保留总量并归入模型未知', () => {
  const metrics = calculateMetrics([{
    ts: new Date().toISOString(),
    event: 'dispatch_done',
    tokensUsed: 12,
    tokenBreakdown: { input: 5, cacheRead: 4, output: 3 },
  }], 30);

  assert.equal(metrics.dailyModelUsage[0].model, '历史记录（模型未知）');
  assert.equal(metrics.dailyModelUsage[0].total, 12);
});
