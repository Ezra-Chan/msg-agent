'use strict';

const TASK_TYPE = Object.freeze({
  CHAT: 'chat',
  CODE: 'code',
  QUERY: 'query',
  EXTERNAL: 'external',
  UNKNOWN: 'unknown',
});

function resolveFollowUpTaskType(lastAgentMessage) {
  return lastAgentMessage?.decision?.taskType || TASK_TYPE.CHAT;
}

function isProjectTurnWrite(message) {
  const text = String(message || '').trim();
  if (/只读|仅(?:查|看|读|分析|解释|询问)/.test(text)) return false;
  if (/[？?]$|[吗呢么]$/.test(text)) return false;
  const actionableText = text.replace(/(?:不要|无需|不用|不必|暂不|别)(?:再|去)?(?:修复|修改|改动|调整|删除|移除|提交|推送|写入|改)/g, '');
  if (/^(?:(?:请)?(?:帮我|麻烦)?(?:把|将|去)?|继续)(?:修复|修改|改动|调整|实现|新增|添加|删除|移除|改成|改为|提交|推送|合并|更新|编写|补充|优化)/.test(actionableText)) return true;
  if (/为什么|为何|怎么|如何|是否|是不是|有没有|能不能|哪里|哪些|什么|还是/.test(text)) {
    return /[，。,；;\n](?:请|帮我|麻烦|顺便|然后|再|直接)?(?:把|将|去)?(?:修复|修改|调整|实现|新增|添加|删除|移除|提交|推送|更新)/.test(actionableText);
  }
  if (/(?:并|然后|再|顺便|直接|但是|但|而是|之后)(?:直接|把|将|去|要|也)?(?:修复|修改|改动|调整|实现|新增|添加|删除|移除|改成|改为|提交|推送|合并|更新|编写|补充|优化)/.test(actionableText)) return true;
  if (/^(?:(?:请|帮我|麻烦|给我)(?:先)?(?:查|看|读|检查|分析|解释|说明|核对|对比|评估|梳理|列出|总结|介绍|问)|(?:先|继续)?(?:查|看|读|检查|分析|解释|说明|核对|对比|评估|梳理|列出|总结|介绍|问)|为什么|为何|怎么|如何|是否|是不是|有没有|能不能|哪里|哪些|什么|现在是什么)/.test(text)) return false;
  if (actionableText !== text) return false;
  return true;
}

module.exports = { TASK_TYPE, resolveFollowUpTaskType, isProjectTurnWrite };
