'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mock } = require('node:test');

const { route, extractTasks } = require('../lib/router');
const dispatcher = require('../lib/dispatcher');
const projectsStore = require('../lib/projects-store');

test.afterEach(() => mock.restoreAll());

test('路由模型返回错误时不把空文本当作 JSON 解析', async () => {
  mock.method(projectsStore, 'loadResolvedRegistry', () => ({ projects: [{ id: 'project-a' }] }));
  mock.method(dispatcher, 'callEngine', async () => ({ isError: true, result: 'JoyCode 网关 1032：HTTP调用异常' }));

  await assert.rejects(route('现在是什么版本', { engine: 'claude' }), /路由模型执行失败：JoyCode 网关 1032：HTTP调用异常/);
});

test('路由模型静默返回空内容时报告真实原因', async () => {
  mock.method(projectsStore, 'loadResolvedRegistry', () => ({ projects: [{ id: 'project-a' }] }));
  mock.method(dispatcher, 'callEngine', async () => ({ isError: false, result: '' }));

  await assert.rejects(route('现在是什么版本', { engine: 'claude' }), /路由模型未返回内容/);
});

test('路由和任务提取默认沿用引擎空闲超时，不强制覆盖为 120 秒', async () => {
  mock.method(projectsStore, 'loadResolvedRegistry', () => ({ projects: [{ id: 'project-a' }] }));
  const timeouts = [];
  mock.method(dispatcher, 'callEngine', async (_engine, prompt, options) => {
    timeouts.push(options.timeoutMs);
    return { result: prompt.includes('聊天记录') ? '[]' : '{"projectId":null}' };
  });

  await route('现在是什么版本', { engine: 'claude' });
  await extractTasks('检查版本', { engine: 'claude' });

  assert.deepEqual(timeouts, [undefined, undefined]);
});

test('路由和任务提取仍支持调用方显式指定空闲超时', async () => {
  mock.method(projectsStore, 'loadResolvedRegistry', () => ({ projects: [{ id: 'project-a' }] }));
  const timeouts = [];
  mock.method(dispatcher, 'callEngine', async (_engine, prompt, options) => {
    timeouts.push(options.timeoutMs);
    return { result: prompt.includes('聊天记录') ? '[]' : '{"projectId":null}' };
  });

  await route('现在是什么版本', { engine: 'claude', timeoutMs: 30000 });
  await extractTasks('检查版本', { engine: 'claude', timeoutMs: 45000 });

  assert.deepEqual(timeouts, [30000, 45000]);
});
