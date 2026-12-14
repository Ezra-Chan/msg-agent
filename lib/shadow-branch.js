'use strict';

// 需求工作区使用影子分支 msg-agent/<真实分支>：工作树检出影子分支，真实分支不被工作树占用，
// 用户可以在 SourceTree 等工具里自由检出、切换真实分支。
const SHADOW_PREFIX = 'msg-agent/';
const shadowBranch = (branch) => `${SHADOW_PREFIX}${branch}`;
const isShadowBranch = (branch) => typeof branch === 'string' && branch.startsWith(SHADOW_PREFIX);
const realBranch = (branch) => (isShadowBranch(branch) ? branch.slice(SHADOW_PREFIX.length) : branch);

module.exports = { SHADOW_PREFIX, isShadowBranch, realBranch, shadowBranch };
