'use strict';
const fs = require('fs');
const { callClaude } = require('./claude');
const { dataPath, codePath } = require('./paths');

// 优先读可写数据目录的注册表(打包后用户可编辑)，否则用包内基线
const REGISTRY_PATH = fs.existsSync(dataPath('projects.json'))
  ? dataPath('projects.json')
  : codePath('projects.json');

function loadRegistry() {
  const raw = fs.readFileSync(REGISTRY_PATH, 'utf8');
  return JSON.parse(raw);
}

function loadProjects() {
  const data = loadRegistry();
  if (!Array.isArray(data.projects) || data.projects.length === 0) {
    throw new Error('projects.json 里没有任何项目，请先补充项目注册表');
  }
  return data.projects;
}

// 从模型输出里稳健地抠出 JSON 对象（容忍前后夹带文字或 ```json 代码块）
function extractJson(text) {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence ? fence[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('模型输出中找不到 JSON:\n' + text.slice(0, 300));
  return JSON.parse(candidate.slice(start, end + 1));
}

function buildPrompt(message, projects) {
  const list = projects.map((p) => {
    let s = `- id: ${p.id}\n  路径: ${p.path}\n  用途: ${p.description}\n  能力: ${(p.capabilities || []).join(', ') || '未知'}\n  关键词: ${(p.keywords || []).join(', ') || '无'}`;
    if (Array.isArray(p.branches) && p.branches.length) {
      s += '\n  ⚠️ 该项目一个分支=一个插件，需按需求切到对应分支：';
      for (const b of p.branches) {
        s += `\n    · 分支「${b.branch}」= ${b.plugin}（${b.description}）关键词: ${(b.keywords || []).join(', ')}`;
      }
    }
    if (Array.isArray(p.related) && p.related.length) {
      s += '\n  🔗 关联项目：' + p.related.map((r) => `${r.id}(${r.relation})`).join('；');
    }
    if (p.inactive) s += '\n  ⏸️ 已搁置/暂不开发';
    return s;
  }).join('\n');

  return `你是一个消息路由器。下面是可选的项目列表，以及一条收到的消息。请判断这条消息应该交给哪个项目处理、属于什么任务、是否涉及写操作。

【项目列表】
${list}

【新建应用规则】
如果消息意图是「新建/创建一个全新的应用」(而不是改动上面已有的项目)：
- 新建【微前端子应用】→ scaffold 填 "micro-frontend"
- 新建【轻应用】→ scaffold 填 "light-app"
- 此时 projectId 填 null(因为是全新项目，还不在列表里)

【收到的消息】
${message}

【要求】
只输出一个 JSON 对象（不要任何多余文字、不要代码块标记），字段如下：
{
  "projectId": "匹配到的项目 id；如果没有任何项目合适，填 null",
  "scaffold": "仅当意图是新建全新应用时填 micro-frontend 或 light-app；否则填 null",
  "targetBranch": "仅当该项目是分支即插件的库(有 branches)时，填需切到的分支名；否则填 null",
  "taskType": "code(改代码) | query(只读查询) | external(操作外部系统) | unknown",
  "taskDescription": "用一句话把这条消息转写成给子 agent 的明确任务指令",
  "isWrite": true/false,   // 是否涉及改文件/提交/发消息等写操作
  "relatedNote": "若目标项目有关联项目(🔗)，且本次改动可能影响到它(如改公共逻辑/后端)，用一句话提示需联动的项目和原因；否则填 null",
  "confidence": 0.0~1.0,   // 你对本次路由的把握
  "reason": "简要说明为什么这样路由"
}`;
}

async function route(message, opts = {}) {
  const projects = loadProjects();
  const prompt = buildPrompt(message, projects);
  const { result } = await callClaude(prompt, {
    jsonOutput: true,
    permissionMode: 'plan',   // 路由本身只读，用 plan 模式禁止任何写动作
    timeoutMs: opts.timeoutMs || 120000,
  });
  const decision = extractJson(result);

  // 校验 projectId 合法性
  const matched = decision.projectId
    ? projects.find((p) => p.id === decision.projectId)
    : null;
  decision.project = matched || null;
  if (decision.projectId && !matched) {
    decision._warning = `模型返回的 projectId "${decision.projectId}" 不在注册表中`;
    decision.projectId = null;
  }

  // 新建应用：附上对应脚手架规则
  if (decision.scaffold) {
    const reg = loadRegistry();
    const rule = reg.scaffolding && reg.scaffolding[decision.scaffold];
    decision.scaffoldRule = rule || null;
    if (!rule) decision._warning = `未知的 scaffold 类型 "${decision.scaffold}"`;
  }
  return decision;
}

module.exports = { route, loadProjects, loadRegistry };
