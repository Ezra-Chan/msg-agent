'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { dataPath } = require('../../lib/paths');
const STATUSES = require('./statuses.json');
const STATUS = Object.freeze(Object.fromEntries(STATUSES.map((item) => [item.value.toUpperCase(), item.value])));
const PLATFORM_STATUS = Object.freeze({ ONLINE: '已上线', DONE: '已完成', TESTING: '测试中', TEST_DONE: '测试完成', HOLD: '挂起', CANCELED: '已取消', DEVELOPING: '开发中' });
const API_BASE = 'http://xq.5.jd.com/api/xqmgmt/';
const AUTH_FAILURE = new Set([401, 403]);
const SUCCESS_CODES = new Set([0, 200, '0', '200']);
const LOCAL_FIELDS = new Set(['requirementName', 'content', 'projectName', 'versionName', 'systemName', 'mainFunction', 'mainProduct', 'frontendDev', 'backendDev', 'tester', 'workload', 'startDate', 'deadline', 'debugStartDate', 'debugEndDate', 'testStartDate', 'testEndDate', 'releaseDate', 'devStatus', 'progress', 'docLink', 'apiDocLink', 'highFidelityLink', 'remark', 'priority', 'product', 'requirementCode', 'platformId', 'xqLinked', 'xqStatus']);

function sanitizeLocalData(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('本地数据格式不正确');
  if (Buffer.byteLength(JSON.stringify(input)) > 5 * 1024 * 1024) throw new Error('本地数据不能超过 5 MB');
  return Object.fromEntries(Object.entries(input).filter(([key]) => !['__proto__', 'constructor', 'prototype'].includes(key)).map(([key, value]) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('任务数据格式不正确');
    const fields = Object.fromEntries(Object.entries(value).filter(([field, entry]) => LOCAL_FIELDS.has(field) && ['string', 'number', 'boolean'].includes(typeof entry)));
    if (fields.devStatus && !STATUSES.some((item) => item.value === fields.devStatus)) throw new Error('未知任务状态');
    if (fields.progress !== undefined) fields.progress = Math.max(0, Math.min(100, Number(fields.progress) || 0));
    return [key, fields];
  }));
}

function statusFor(platformStatus, startDate) {
  if ([PLATFORM_STATUS.ONLINE, PLATFORM_STATUS.DONE].includes(platformStatus)) return STATUS.ONLINE;
  if (platformStatus === PLATFORM_STATUS.TESTING) return STATUS.TESTING;
  if (platformStatus === PLATFORM_STATUS.TEST_DONE) return STATUS.TEST_DONE;
  if ([PLATFORM_STATUS.HOLD, PLATFORM_STATUS.CANCELED].includes(platformStatus)) return STATUS.ONHOLD;
  if (platformStatus === PLATFORM_STATUS.DEVELOPING) return STATUS.DEV;
  return startDate ? STATUS.TODO : STATUS.PENDING;
}

function dateText(value) { return value ? String(value).slice(0, 10) : ''; }

function scheduleKey(schedule) {
  const system = schedule.systemId || schedule.systemCode || schedule.systemName || '';
  const version = schedule.versionId || schedule.versionName || '';
  return `${system}|${version}`;
}

function ownsRole(role, erp) {
  return role.ownerAccount === erp || role.owners?.some((owner) => owner.account === erp);
}

function userRoles(schedule, erp) {
  const seen = new Set();
  return (schedule.roleItems || []).filter((role) => ownsRole(role, erp)).map((role) => ({
    key: role.roleKey || '',
    name: role.roleName || '',
    start: dateText(role.startDate),
    end: dateText(role.endDate),
    wl: role.workload || 0,
  })).filter((role) => {
    const key = `${role.key}|${role.start}|${role.end}|${role.wl}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((left, right) => String(left.start || '9999').localeCompare(String(right.start || '9999')));
}

function scheduleStartDate(schedule, roles) {
  return roles.find((role) => role.start)?.start
    || dateText(schedule.frontendDevStartDate)
    || dateText(schedule.integrationStartDate)
    || dateText(schedule.testStartDate);
}

function buildTasks({ requirements, mineTasks, schedules, erp, name, localData }) {
  const requirementsById = new Map(requirements.map((item) => [String(item.id), item]));
  const groups = new Map();
  const tasks = [];
  for (const schedule of schedules) {
    const roles = schedule.roleItems || [];
    if (schedule.systemFrontendAccount !== erp && !roles.some((role) => role.ownerAccount === erp || role.owners?.some((owner) => owner.account === erp))) continue;
    const requirementId = String(schedule.requirementId);
    if (!groups.has(requirementId)) groups.set(requirementId, []);
    const group = groups.get(requirementId);
    const existing = group.find((item) => scheduleKey(item) === scheduleKey(schedule));
    if (existing) existing.roleItems = [...(existing.roleItems || []), ...(schedule.roleItems || [])];
    else group.push({ ...schedule, roleItems: [...roles] });
  }
  for (const [requirementId, group] of groups) {
    const requirement = requirementsById.get(requirementId) || {};
    const releases = Object.fromEntries((requirement.versionSchedulePlans || []).map((item) => [item.versionId, item.scheduledOnlineTime]));
    const legacyOrder = [...group].sort((left, right) => String(releases[left.versionId] || left.plannedOnlineDate || '9999').localeCompare(String(releases[right.versionId] || right.plannedOnlineDate || '9999')));
    const legacyIndexes = new Map(legacyOrder.map((schedule, index) => [schedule, index]));
    const ids = new Map(legacyOrder.map((schedule, index) => [schedule, group.length > 1 ? `sched_${requirementId}_${index}` : `sched_${requirementId}`]));
    const metadata = new Map(group.map((schedule) => {
      const myRoles = userRoles(schedule, erp);
      return [schedule, { myRoles, sortStartDate: scheduleStartDate(schedule, myRoles) }];
    }));
    group.sort((left, right) => {
      const byStart = String(metadata.get(left).sortStartDate || '9999').localeCompare(String(metadata.get(right).sortStartDate || '9999'));
      return byStart || legacyIndexes.get(left) - legacyIndexes.get(right);
    });
    group.forEach((schedule) => {
      const { myRoles, sortStartDate } = metadata.get(schedule);
      tasks.push({ id: ids.get(schedule), platformId: requirementId, requirementCode: requirement.sequenceNumber ? `${requirement.requirementYear || new Date().getFullYear()}-${requirement.sequenceNumber}` : '', requirementName: requirement.name || schedule.requirementName || '', projectName: requirement.projectName || '', versionName: schedule.versionName || '', systemName: schedule.systemName || '', mainFunction: schedule.mainFunction || '', frontendDev: schedule.systemFrontendDev || '', backendDev: schedule.systemDevLeader || '', tester: schedule.systemTestLeader || '', mainProduct: requirement.mainDev || '', workload: schedule.frontendDevWorkload || 0, startDate: dateText(schedule.frontendDevStartDate), deadline: dateText(schedule.frontendDevEndDate), debugStartDate: dateText(schedule.integrationStartDate), debugEndDate: dateText(schedule.integrationEndDate), testStartDate: dateText(schedule.testStartDate), testEndDate: dateText(schedule.testEndDate), releaseDate: dateText(releases[schedule.versionId] || schedule.plannedOnlineDate), sortStartDate, myRoles, xqStatus: requirement.status || '' });
    });
  }
  for (const task of mineTasks) {
    if (groups.has(String(task.requirementId || task.id))) continue;
    tasks.push({ ...task, id: String(task.id), requirementName: task.requirementName || task.content || '', requirementCode: task.sequenceNumber ? `${task.requirementYear || new Date().getFullYear()}-${task.sequenceNumber}` : '', frontendDev: name, workload: task.plannedDays || 0, startDate: dateText(task.startDate), deadline: dateText(task.deadline), xqStatus: task.requirementStatus || '' });
  }
  for (const [id, fields] of Object.entries(localData)) {
    if (id.startsWith('custom_')) tasks.push({ ...fields, id, requirementName: fields.requirementName || fields.content || '', frontendDev: name, isCustom: true });
  }
  const scheduleGroups = new Map();
  tasks.forEach((task) => {
    if (!String(task.id).startsWith('sched_')) return;
    const gid = String(task.platformId);
    if (!scheduleGroups.has(gid)) scheduleGroups.set(gid, []);
    scheduleGroups.get(gid).push(task);
  });
  scheduleGroups.forEach((items, gid) => items.forEach((task, sysIdx) => {
    Object.assign(task, { gid, sysIdx, sysCount: items.length });
  }));
  return tasks.map((task) => ({ ...task, devStatus: statusFor(task.xqStatus, task.startDate), progress: statusFor(task.xqStatus, task.startDate) === STATUS.ONLINE ? 100 : 0, ...localData[task.id] }));
}

class TaskBoardService {
  constructor(auth, directory = dataPath('task-board')) { this.auth = auth; this.directory = directory; }
  async identity(expectedErp) {
    const status = await this.auth.getStatus();
    if (!status.loggedIn) throw new Error('产品尚未登录，请在设置中登录');
    const user = status.userInfo;
    if (!user?.erp) throw new Error('当前登录资料缺少 ERP 账号，无法安全查询个人任务');
    if (expectedErp && user.erp !== expectedErp) throw new Error('登录账号已切换，请刷新看板后重试');
    return user;
  }
  file(erp) { return path.join(this.directory, `${crypto.createHash('sha256').update(erp).digest('hex')}.json`); }
  read(erp) {
    try { return sanitizeLocalData(JSON.parse(fs.readFileSync(this.file(erp), 'utf8'))); }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  }
  async save({ erp, localData }) {
    await this.identity(erp);
    const data = sanitizeLocalData(localData);
    fs.mkdirSync(this.directory, { recursive: true });
    const target = this.file(erp);
    fs.writeFileSync(`${target}.tmp`, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(`${target}.tmp`, target);
    return data;
  }
  async request(endpoint, params = {}) {
    const url = new URL(endpoint, API_BASE);
    url.search = new URLSearchParams(params).toString();
    const response = await this.auth.authSession.fetch(url.href, { credentials: 'include', redirect: 'manual', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, signal: AbortSignal.timeout(30000) });
    if (AUTH_FAILURE.has(response.status) || (response.status >= 300 && response.status < 400)) throw new Error('需求平台登录已失效，请重新登录产品');
    if (!response.ok) throw new Error(`需求平台请求失败（${response.status}）`);
    const payload = await response.json();
    if (payload.success === false || (payload.code !== undefined && !SUCCESS_CODES.has(payload.code))) throw new Error(payload.message || payload.msg || '需求平台返回错误');
    if (payload.data === undefined) throw new Error('需求平台返回了无法识别的数据');
    return payload.data;
  }
  async load() {
    const user = await this.identity();
    const localData = this.read(user.erp);
    const [userRequirements, requirements, mineTasks] = await Promise.all([this.request('value-dashboard-user-requirements', { account: user.erp }), this.request('requirements'), this.request('requirement-tasks', { mine: 1 })]);
    if (![userRequirements, requirements, mineTasks].every(Array.isArray)) throw new Error('需求平台列表格式不正确');
    const requirementsById = new Map(requirements.map((item) => [String(item.id), item]));
    const projects = new Map();
    for (const item of userRequirements) {
      const requirement = requirementsById.get(String(item.id));
      if (!requirement?.projectId) continue;
      const projectId = String(requirement.projectId);
      projects.set(projectId, [...(projects.get(projectId) || []), item.id]);
    }
    const schedules = [];
    for (const [projectId, ids] of projects) {
      const result = await this.request('schedule-batch-query', { projectId, requirementIds: ids.join(',') });
      schedules.push(...(result.schedules || []));
    }
    await this.identity(user.erp);
    return { user, localData, tasks: buildTasks({ requirements, mineTasks, schedules, erp: user.erp, name: user.name, localData }) };
  }
}

module.exports = { TaskBoardService, buildTasks, sanitizeLocalData, STATUS };
