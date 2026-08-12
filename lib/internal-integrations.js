'use strict';

const platforms = {
  speedloop: {
    name: 'SpeedLoop',
    summary: '京东内部的高性能 Serverless Lua 函数平台。用 Lua 写 Worker 脚本，通过 ctx 对象访问平台能力(db/redis/kafka/jmq/jimdb/jsf/http/cache 等)，Git 同步部署。',
    keyPoints: [
      '目录规范：workers/ 存接口/消费/任务 Worker(.lua)，modules/ 存可复用模块(.lua)。绝不能用 src/controllers/services 混放。',
      'Worker 名称=相对 workers/ 的路径去掉.lua并把/换成. (workers/api/users.lua → api.users)。',
      '三种 Worker：接口(顶层代码+ctx.req/res)、消息消费(on_message)、任务调度(on_task)。后两者无 ctx.req/res。',
      '路由自动注册：接口 Worker 第一行 JSON 注释 -- {"method":"GET","path":"/api/xxx"}，支持 require_sso_auth。注释必须合法 JSON(勿用中文标点)、文件勿存为 UTF-8 BOM。',
      '沙箱限制：禁用 io/os.execute/require/load/_G/debug 等。加载模块用 ctx.require(\'name\')，等待用 ctx.utils.sleep(禁忙等待)，时间用 ctx.utils.now()。',
      '配置(db/redis/kafka 的 config_id)放 ctx.env 环境变量，勿硬编码。',
      '开发手册见项目根目录 speedLoop文档.txt，改动前应参考。',
    ],
  },
};

const integrations = {
  o2: { mode: 'internal', command: 'o2' },
  joyspace: { mode: 'internal', module: './joyspace' },
  speedloop: { mode: 'internal', platform: 'speedloop' },
};

function withInternalIntegrations(registry) {
  return {
    ...registry,
    integrations: { ...integrations, ...(registry.integrations || {}) },
    platforms: { ...platforms, ...(registry.platforms || {}) },
  };
}

module.exports = { integrations, platforms, withInternalIntegrations };
