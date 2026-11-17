'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { dataPath } = require('../../lib/paths');
const STATUSES = require('./statuses.json');
const TASK_BOARD_FIELDS = require('./fields.json');
const STATUS = Object.freeze(Object.fromEntries(STATUSES.map((item) => [item.value.toUpperCase(), item.value])));
const PLATFORM_STATUS = Object.freeze({ ONLINE: '已上线', DONE: '已完成', TESTING: '测试中', TEST_DONE: '测试完成', HOLD: '挂起', CANCELED: '已取消', DEVELOPING: '开发中' });
const DEVELOPMENT_ROLE_LABELS = Object.freeze({ frontend: '前端', backend: '后端' });
const API_BASE = 'http://xq.5.jd.com/api/xqmgmt/';
const AUTH_FAILURE = new Set([401, 403]);
const SUCCESS_CODES = new Set([0, 200, '0', '200']);
const XQ_SYNC_FIELDS = Object.freeze(['requirementCode', 'requirementName', 'projectName', 'versionName', 'systemName', 'mainFunction', 'mainProduct', 'frontendDev', 'backendDev', 'tester', 'workload', 'startDate', 'deadline', 'debugStartDate', 'debugEndDate', 'testStartDate', 'testEndDate', 'releaseDate', 'xqStatus', 'platformId']);
const LOCAL_FIELDS = new Set(['requirementName', 'content', 'projectName', 'versionName', 'systemName', 'mainFunction', 'mainProduct', 'frontendDev', 'backendDev', 'tester', 'workload', 'startDate', 'deadline', 'debugStartDate', 'debugEndDate', 'testStartDate', 'testEndDate', 'releaseDate', 'devStatus', 'progress', 'docLink', 'apiDocLink', 'highFidelityLink', 'remark', 'priority', 'product', 'requirementCode', 'platformId', 'xqLinked', 'xqStatus']);
const PERSONAL_FIELDS = new Set(TASK_BOARD_FIELDS.personal);
const REQUIREMENT_SHARED_FIELDS = new Set(TASK_BOARD_FIELDS.requirementShared);
const TASK_ROW_FIELDS = new Set(TASK_BOARD_FIELDS.taskRow);
const LINK_FIELDS = new Set(TASK_BOARD_FIELDS.links);
const PRIORITIES = new Set(['P0', 'P1', 'P2', 'P3']);
const REQUIREMENT_DATA_PREFIX = 'requirement:';
const STATUS_HISTORY_FIELD = 'statusHistory';
const MAX_STATUS_HISTORY = 1000;

function sanitizeStatusHistory(input) {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw new Error('个人状态日志格式不正确');
  return input.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('个人状态日志格式不正确');
    const fromStatus = String(entry.fromStatus || '');
    const toStatus = String(entry.toStatus || '');
    const changedAt = new Date(entry.changedAt);
    if (fromStatus && !STATUSES.some((item) => item.value === fromStatus)) throw new Error('个人状态日志包含未知原状态');
    if (!STATUSES.some((item) => item.value === toStatus)) throw new Error('个人状态日志包含未知目标状态');
    if (Number.isNaN(changedAt.getTime())) throw new Error('个人状态日志时间格式不正确');
    return { fromStatus, toStatus, changedAt: changedAt.toISOString() };
  }).slice(-MAX_STATUS_HISTORY);
}

function appendStatusHistory(record, fromStatus, toStatus) {
  const history = sanitizeStatusHistory(record?.[STATUS_HISTORY_FIELD]);
  if (!toStatus || fromStatus === toStatus) return history;
  return [...history, { fromStatus: fromStatus || '', toStatus, changedAt: new Date().toISOString() }].slice(-MAX_STATUS_HISTORY);
}

function requirementDataKey(platformId) {
  return platformId === undefined || platformId === null || platformId === ''
    ? ''
    : `${REQUIREMENT_DATA_PREFIX}${platformId}`;
}

function normalizeLinks(value) {
  const links = String(value || '').split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  if (links.some((item) => !/^https?:\/\//i.test(item))) throw new Error('文档链接只支持 HTTP 或 HTTPS 地址');
  return [...new Set(links)].join('\n');
}

function sanitizePersonalPatch(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('看板更新字段格式不正确');
  const entries = Object.entries(input);
  if (!entries.length) throw new Error('没有可更新的看板字段');
  const forbidden = entries.find(([field]) => !PERSONAL_FIELDS.has(field));
  if (forbidden) throw new Error(`字段 ${forbidden[0]} 来自 XQ 或不在本地字段白名单中，不能写回`);
  const fields = Object.fromEntries(entries.map(([field, rawValue]) => {
    if (!['string', 'number', 'boolean'].includes(typeof rawValue) && rawValue !== null) throw new Error(`字段 ${field} 的值格式不正确`);
    let value = rawValue === null ? '' : rawValue;
    if (LINK_FIELDS.has(field)) value = normalizeLinks(value);
    if (field === 'progress') {
      value = Number(value);
      if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error('进度必须是 0 到 100 的数字');
    }
    if (field === 'devStatus' && value && !STATUSES.some((item) => item.value === value)) throw new Error('未知任务状态');
    if (field === 'priority' && value && !PRIORITIES.has(value)) throw new Error('优先级必须是 P0、P1、P2 或 P3');
    return [field, value];
  }));
  return fields;
}

function personalFieldsOf(input) {
  const fields = Object.fromEntries(Object.entries(input || {}).filter(([field]) => PERSONAL_FIELDS.has(field)));
  if (input?.[STATUS_HISTORY_FIELD]) fields[STATUS_HISTORY_FIELD] = sanitizeStatusHistory(input[STATUS_HISTORY_FIELD]);
  return fields;
}

function requirementFieldsOf(input) {
  return Object.fromEntries(Object.entries(input || {}).filter(([field]) => REQUIREMENT_SHARED_FIELDS.has(field)));
}

function sanitizeLocalData(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('本地数据格式不正确');
  if (Buffer.byteLength(JSON.stringify(input)) > 5 * 1024 * 1024) throw new Error('本地数据不能超过 5 MB');
  return Object.fromEntries(Object.entries(input).filter(([key]) => !['__proto__', 'constructor', 'prototype'].includes(key)).map(([key, value]) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('任务数据格式不正确');
    const fields = Object.fromEntries(Object.entries(value).filter(([field, entry]) => LOCAL_FIELDS.has(field) && ['string', 'number', 'boolean'].includes(typeof entry)));
    if (value[STATUS_HISTORY_FIELD] !== undefined) fields[STATUS_HISTORY_FIELD] = sanitizeStatusHistory(value[STATUS_HISTORY_FIELD]);
    if (fields.devStatus && !STATUSES.some((item) => item.value === fields.devStatus)) throw new Error('未知任务状态');
    if (fields.progress !== undefined) fields.progress = Math.max(0, Math.min(100, Number(fields.progress) || 0));
    return [key, fields];
  }));
}

function sanitizeImportedLocalData(input) {
  const data = sanitizeLocalData(input);
  return Object.fromEntries(Object.entries(data).map(([key, fields]) => {
    if (key.startsWith('custom_')) return [key, fields];
    if (key.startsWith(REQUIREMENT_DATA_PREFIX)) return [key, requirementFieldsOf(fields)];
    return [key, personalFieldsOf(fields)];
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

function parseRequirementCode(value) {
  const text = String(value || '').trim();
  const match = text.match(/^(?:(\d{4})-)?(\d+)$/);
  if (!match) throw new Error('XQ 编码格式不正确，请输入如 2026-1234');
  return { year: match[1] || '', sequence: String(Number(match[2])) };
}

function requirementCodeOf(requirement, fallbackYear = '') {
  if (requirement.sequenceNumber === undefined || requirement.sequenceNumber === null) return '';
  return `${requirement.requirementYear || fallbackYear || new Date().getFullYear()}-${requirement.sequenceNumber}`;
}

function matchesRequirementCode(requirement, query) {
  if (String(Number(requirement.sequenceNumber)) !== query.sequence) return false;
  return !query.year || !requirement.requirementYear || String(requirement.requirementYear) === query.year;
}

function syncedTaskFields(task) {
  return {
    ...Object.fromEntries(XQ_SYNC_FIELDS.map((field) => [field, task[field]]).filter(([, value]) => value !== undefined && value !== null)),
    platformId: String(task.platformId || task.requirementId || task.id),
    xqLinked: true,
  };
}

function syncedRequirementFields(requirement, fallbackYear = '') {
  const releaseDate = (requirement.versionSchedulePlans || []).find((item) => item.scheduledOnlineTime)?.scheduledOnlineTime;
  return {
    platformId: String(requirement.id),
    xqLinked: true,
    requirementCode: requirementCodeOf(requirement, fallbackYear),
    requirementName: requirement.name || '',
    projectName: requirement.projectName || '',
    mainProduct: requirement.mainDev || '',
    tester: requirement.mainTester || '',
    releaseDate: dateText(releaseDate),
    xqStatus: requirement.status || '',
  };
}

function scheduleKey(schedule) {
  const system = schedule.systemId || schedule.systemCode || schedule.systemName || '';
  const version = schedule.versionId || schedule.versionName || '';
  return `${system}|${version}`;
}

function roleList(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object') return [];
  return Object.values(value).filter((role) => role && typeof role === 'object' && !Array.isArray(role));
}

function ownsRole(role, erp) {
  return role.ownerAccount === erp || roleList(role.owners).some((owner) => owner.account === erp);
}

function userRoles(schedule, erp) {
  const seen = new Set();
  return roleList(schedule.roleItems).filter((role) => ownsRole(role, erp)).map((role) => ({
    key: role.roleKey || '',
    name: role.roleName || '',
    start: dateText(role.startDate),
    end: dateText(role.endDate),
    integrationStart: dateText(role.integrationStartDate),
    integrationEnd: dateText(role.integrationEndDate),
    wl: role.workload || 0,
  })).filter((role) => {
    const key = `${role.key}|${role.start}|${role.end}|${role.wl}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((left, right) => String(left.start || '9999').localeCompare(String(right.start || '9999')));
}

function roleIntegrationRange(roles) {
  const starts = roles.map((role) => role.integrationStart).filter(Boolean).sort();
  const ends = roles.map((role) => role.integrationEnd).filter(Boolean).sort();
  return { start: starts[0] || '', end: ends.at(-1) || '' };
}

function scheduleStartDate(schedule, roles) {
  return roles.length ? roles.find((role) => role.start)?.start || '' : dateText(schedule.frontendDevStartDate);
}

function roleGroupsOf(roles) {
  const groups = new Map();
  roles.forEach((role, index) => {
    const key = String(role.key || role.name || `role${index}`).trim();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(role);
  });
  return [...groups].map(([key, items]) => {
    const starts = items.map((role) => role.start).filter(Boolean).sort();
    const ends = items.map((role) => role.end).filter(Boolean).sort();
    return {
      key,
      name: items.find((role) => role.name)?.name || key,
      roles: items,
      start: starts[0] || '',
      end: ends.at(-1) || '',
      workload: items.reduce((total, role) => total + Number(role.wl || 0), 0),
    };
  });
}

// 前后端是两个独立任务，排期要各算各的；联调、测试等阶段角色仍随主任务展示。
function isDevelopmentRole(group) {
  const key = String(group.key || '').trim().toLowerCase();
  if (key) return key.includes('frontend') || key.includes('backend');
  return /前端|后端/.test(group.name || '');
}

function roleSlug(group, index) {
  return String(group.key || '').toLowerCase().replace(/[^a-z0-9]+/g, '') || `role${index + 1}`;
}

function buildTasks({ requirements, mineTasks, schedules, erp, name, localData }) {
  const requirementsById = new Map(requirements.map((item) => [String(item.id), item]));
  const groups = new Map();
  const tasks = [];
  for (const schedule of schedules) {
    const roles = roleList(schedule.roleItems);
    if (schedule.systemFrontendAccount !== erp && !roles.some((role) => ownsRole(role, erp))) continue;
    const requirementId = String(schedule.requirementId);
    if (!groups.has(requirementId)) groups.set(requirementId, []);
    const group = groups.get(requirementId);
    const existing = group.find((item) => scheduleKey(item) === scheduleKey(schedule));
    if (existing) existing.roleItems = [...existing.roleItems, ...roles];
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
    group.forEach((schedule, productIndex) => {
      const { myRoles, sortStartDate } = metadata.get(schedule);
      const roleGroups = roleGroupsOf(myRoles);
      const developmentRoles = roleGroups
        .filter(isDevelopmentRole)
        .sort((left, right) => String(left.start || '9999').localeCompare(String(right.start || '9999')));
      const supportRoles = roleGroups.filter((role) => !isDevelopmentRole(role));
      const split = developmentRoles.length > 1;
      const rows = split ? developmentRoles : [{ key: '', name: '', roles: myRoles, start: '', end: '', workload: 0 }];
      const baseId = ids.get(schedule);
      const usedSlugs = new Set();
      rows.forEach((roleGroup, roleIndex) => {
        let id = baseId;
        if (split) {
          let slug = roleSlug(roleGroup, roleIndex);
          if (usedSlugs.has(slug)) slug = `${slug}${roleIndex + 1}`;
          usedSlugs.add(slug);
          id = `${baseId}_${slug}`;
        }
        const taskRoles = split ? [...roleGroup.roles, ...supportRoles.flatMap((item) => item.roles)] : myRoles;
        tasks.push({
          id,
          legacyId: split ? baseId : '',
          legacyPrimary: split && roleIndex === 0,
          roleName: split ? (DEVELOPMENT_ROLE_LABELS[String(roleGroup.key).toLowerCase()] || roleGroup.name) : '',
          gid: requirementId,
          sysIdx: productIndex,
          sysCount: group.length,
          platformId: requirementId,
          requirementCode: requirement.sequenceNumber ? `${requirement.requirementYear || new Date().getFullYear()}-${requirement.sequenceNumber}` : '',
          requirementName: requirement.name || schedule.requirementName || '',
          projectName: requirement.projectName || '',
          versionName: schedule.versionName || '',
          systemName: schedule.systemName || '',
          mainFunction: schedule.mainFunction || '',
          frontendDev: schedule.systemFrontendDev || '',
          backendDev: schedule.systemDevLeader || '',
          tester: schedule.systemTestLeader || '',
          mainProduct: requirement.mainDev || '',
          workload: split ? roleGroup.workload : myRoles.length ? myRoles.reduce((total, role) => total + Number(role.wl || 0), 0) : schedule.frontendDevWorkload || 0,
          startDate: split ? roleGroup.start : sortStartDate,
          deadline: split ? roleGroup.end : myRoles.length ? myRoles.map((role) => role.end).filter(Boolean).sort().at(-1) || '' : dateText(schedule.frontendDevEndDate),
          debugStartDate: dateText(schedule.integrationStartDate),
          debugEndDate: dateText(schedule.integrationEndDate),
          testStartDate: dateText(schedule.testStartDate),
          testEndDate: dateText(schedule.testEndDate),
          releaseDate: dateText(releases[schedule.versionId] || schedule.plannedOnlineDate),
          sortStartDate: split ? roleGroup.start : sortStartDate,
          myRoles: taskRoles,
          xqStatus: requirement.status || '',
        });
      });
    });
  }
  for (const task of mineTasks) {
    if (task.erp && task.erp !== erp) continue;
    const requirement = requirementsById.get(String(task.requirementId)) || {};
    const content = String(task.content || '').trim();
    const requirementName = String(requirement.name || '').trim();
    if (requirementName && (content === requirementName || content.startsWith(`${requirementName}-`))) continue;
    tasks.push({ id: `xq_task_${task.id}`, platformId: String(task.requirementId || task.id), requirementName: task.content || '', requirementCode: requirementCodeOf(requirement), projectName: task.projectName || requirement.projectName || '', mainProduct: requirement.mainDev || '', tester: requirement.mainTester || '', workload: task.plannedDays || 0, startDate: dateText(task.startDate), deadline: dateText(task.deadline), releaseDate: dateText((requirement.versionSchedulePlans || []).find((item) => item.scheduledOnlineTime)?.scheduledOnlineTime), xqStatus: requirement.status || '' });
  }
  for (const [id, fields] of Object.entries(localData)) {
    if (id.startsWith('custom_')) tasks.push({ ...fields, id, requirementName: fields.requirementName || fields.content || '', isCustom: true });
  }
  for (const task of tasks) {
    if (!String(task.id).startsWith('sched_')) continue;
    const integrationRange = roleIntegrationRange(task.myRoles || []);
    task.debugStartDate = integrationRange.start;
    task.debugEndDate = integrationRange.end;
  }

  return tasks.map((task) => {
    const localFields = task.isCustom ? (localData[task.id] || {}) : personalFieldsOf(localData[task.id]);
    const legacyFields = !task.isCustom && task.legacyId && task.legacyId !== task.id ? personalFieldsOf(localData[task.legacyId]) : {};
    // 旧整行状态日志只归第一行，避免拆分后年度统计把同一次流转算两次
    const inheritedFields = task.legacyPrimary ? legacyFields : Object.fromEntries(Object.entries(legacyFields).filter(([field]) => field !== STATUS_HISTORY_FIELD));
    const merged = {
      ...task,
      devStatus: statusFor(task.xqStatus, task.startDate),
      progress: statusFor(task.xqStatus, task.startDate) === STATUS.ONLINE ? 100 : 0,
      ...inheritedFields,
      ...localFields,
      ...requirementFieldsOf(localData[requirementDataKey(task.platformId)]),
    };
    delete merged.legacyId;
    delete merged.legacyPrimary;
    // 发布日期以 XQ 平台为准，XQ 没有值时才展示本地填写
    if (!task.isCustom) merged.releaseDate = dateText(task.releaseDate) || dateText(localFields.releaseDate) || dateText(legacyFields.releaseDate);
    return merged;
  });
}

function normalizeRequirementCode(value) {
  const match = String(value || '').trim().match(/^(?:\d{4}-)?(\d+)$/);
  return match ? String(Number(match[1])) : '';
}

function migrateLinkedCustomTasks({ requirements, mineTasks, schedules, erp, name, localData }) {
  const customEntries = Object.entries(localData).filter(([id, fields]) => id.startsWith('custom_') && fields.xqLinked);
  if (!customEntries.length) return { localData, changed: false };
  const platformLocalData = Object.fromEntries(Object.entries(localData).filter(([id]) => !id.startsWith('custom_')));
  const platformTasks = buildTasks({ requirements, mineTasks, schedules, erp, name, localData: platformLocalData });
  const next = { ...localData };
  let changed = false;

  for (const [customId, custom] of customEntries) {
    const platformId = String(custom.platformId || '');
    const requirementCode = normalizeRequirementCode(custom.requirementCode);
    const matches = platformTasks.filter((task) => (
      (platformId && String(task.platformId || '') === platformId)
      || (requirementCode && normalizeRequirementCode(task.requirementCode) === requirementCode)
    ));
    if (!matches.length) continue;
    const target = matches.find((task) => task.id.startsWith('xq_task_') && custom.requirementName === task.requirementName) || matches.find((task) => (
      (!custom.systemName || task.systemName === custom.systemName)
      && (!custom.versionName || task.versionName === custom.versionName)
    )) || matches[0];
    const personal = personalFieldsOf(custom);
    const rowFields = Object.fromEntries(Object.entries(personal).filter(([field]) => TASK_ROW_FIELDS.has(field)));
    const sharedFields = Object.fromEntries(Object.entries(personal).filter(([field]) => REQUIREMENT_SHARED_FIELDS.has(field)));
    if (Object.keys(rowFields).length) next[target.id] = { ...rowFields, ...(next[target.id] || {}) };
    if (Object.keys(sharedFields).length) {
      const sharedKey = requirementDataKey(target.platformId);
      next[sharedKey] = { ...sharedFields, ...(next[sharedKey] || {}) };
    }
    delete next[customId];
    changed = true;
  }
  return { localData: next, changed };
}

class TaskBoardService {
  constructor(auth, directory = dataPath('task-board')) {
    this.auth = auth;
    this.directory = directory;
    this.writeQueues = new Map();
    this.cache = null;
  }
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
  write(erp, localData) {
    const data = sanitizeLocalData(localData);
    fs.mkdirSync(this.directory, { recursive: true });
    const target = this.file(erp);
    fs.writeFileSync(`${target}.tmp`, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(`${target}.tmp`, target);
    this.cache = null;
    return data;
  }
  async enqueueWrite(erp, operation) {
    const queueKey = String(erp || '');
    const previous = this.writeQueues.get(queueKey) || Promise.resolve();
    const update = previous.catch(() => {}).then(operation);
    this.writeQueues.set(queueKey, update);
    try { return await update; }
    finally { if (this.writeQueues.get(queueKey) === update) this.writeQueues.delete(queueKey); }
  }
  async save({ erp, localData }) {
    return this.enqueueWrite(erp, async () => {
      const user = await this.identity(erp);
      return this.write(user.erp, localData);
    });
  }
  async upsertCustomTask({ erp, taskId, task }) {
    if (!String(taskId || '').startsWith('custom_')) throw new Error('个人任务 ID 格式不正确');
    return this.enqueueWrite(erp, async () => {
      const user = await this.identity(erp);
      const current = this.read(user.erp);
      const record = sanitizeLocalData({ [taskId]: task })[taskId];
      const existing = current[taskId];
      if (existing) {
        record[STATUS_HISTORY_FIELD] = appendStatusHistory(existing, existing.devStatus || '', record.devStatus || '');
      }
      current[taskId] = record;
      return { erp: user.erp, taskId: String(taskId), localData: this.write(user.erp, current) };
    });
  }
  async deleteCustomTask({ erp, taskId }) {
    if (!String(taskId || '').startsWith('custom_')) throw new Error('只能删除个人任务');
    return this.enqueueWrite(erp, async () => {
      const user = await this.identity(erp);
      const current = this.read(user.erp);
      delete current[taskId];
      return { erp: user.erp, taskId: String(taskId), localData: this.write(user.erp, current) };
    });
  }
  async importLocalData({ erp, localData }) {
    const patch = sanitizeImportedLocalData(localData);
    return this.enqueueWrite(erp, async () => {
      const user = await this.identity(erp);
      const current = this.read(user.erp);
      for (const [key, fields] of Object.entries(patch)) {
        current[key] = { ...(current[key] || {}), ...fields };
      }
      return { erp: user.erp, localData: this.write(user.erp, current) };
    });
  }
  async updateLocalFields({ erp, taskId, platformId, fields }) {
    if (!taskId) throw new Error('缺少要更新的任务 ID');
    const patch = sanitizePersonalPatch(fields);
    return this.enqueueWrite(erp, async () => {
      const user = await this.identity(erp);
      const current = this.read(user.erp);
      const rowFields = Object.fromEntries(Object.entries(patch).filter(([field]) => !REQUIREMENT_SHARED_FIELDS.has(field)));
      const sharedFields = Object.fromEntries(Object.entries(patch).filter(([field]) => REQUIREMENT_SHARED_FIELDS.has(field)));
      const targets = [];
      if (Object.keys(rowFields).length) targets.push([String(taskId), rowFields]);
      if (Object.keys(sharedFields).length) {
        const sharedKey = requirementDataKey(platformId) || String(taskId);
        targets.push([sharedKey, sharedFields]);
      }
      const before = {};
      const after = {};
      for (const [key, targetPatch] of targets) {
        const existing = current[key] || {};
        const nextRecord = { ...existing, ...targetPatch };
        if (Object.hasOwn(targetPatch, 'devStatus')) {
          const cachedStatus = this.cache?.erp === user.erp
            ? this.cache.data.tasks?.find((task) => String(task.id) === String(taskId))?.devStatus
            : '';
          const fromStatus = existing.devStatus || cachedStatus || '';
          nextRecord[STATUS_HISTORY_FIELD] = appendStatusHistory(existing, fromStatus, targetPatch.devStatus);
        }
        for (const [field, value] of Object.entries(targetPatch)) {
          before[field] = existing[field] ?? '';
          after[field] = value;
        }
        current[key] = nextRecord;
      }
      const data = this.write(user.erp, current);
      return { erp: user.erp, taskId: String(taskId), platformId: platformId ? String(platformId) : null, before, after, localData: data };
    });
  }
  async lookupRequirement({ erp, requirementCode }) {
    const user = await this.identity(erp);
    const query = parseRequirementCode(requirementCode);
    const cachedTask = this.cache?.erp === user.erp
      ? this.cache.data.tasks?.find((task) => String(task.id).startsWith('sched_') && matchesRequirementCode({
        sequenceNumber: String(task.requirementCode || '').split('-').at(-1),
        requirementYear: String(task.requirementCode || '').match(/^(\d{4})-/)?.[1],
      }, query))
      : null;
    if (cachedTask) return syncedTaskFields(cachedTask);

    const requirements = await this.request('requirements');
    if (!Array.isArray(requirements)) throw new Error('需求平台列表格式不正确');
    const requirement = requirements
      .filter((item) => matchesRequirementCode(item, query))
      .sort((left, right) => Number(right.requirementYear || 0) - Number(left.requirementYear || 0))[0];
    if (!requirement) throw new Error(`未找到 XQ 需求：${String(requirementCode || '').trim()}`);
    return syncedRequirementFields(requirement, query.year);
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
  async load(options = {}) {
    const user = await this.identity();
    if (!options.force && this.cache?.erp === user.erp && Date.now() - this.cache.savedAt < 5 * 60 * 1000) {
      return { ...this.cache.data, cached: true, cachedAt: new Date(this.cache.savedAt).toISOString() };
    }
    let userRequirements;
    let requirements;
    let mineTasks;
    try {
      [userRequirements, requirements, mineTasks] = await Promise.all([this.request('value-dashboard-user-requirements', { account: user.erp }), this.request('requirements'), this.request('requirement-tasks', { mine: 1 })]);
    } catch (error) {
      if (this.cache?.erp === user.erp) {
        return { ...this.cache.data, cached: true, cachedAt: new Date(this.cache.savedAt).toISOString(), cacheReason: error.message };
      }
      throw error;
    }
    if (![userRequirements, requirements, mineTasks].every(Array.isArray)) throw new Error('需求平台列表格式不正确');
    const requirementIds = [...new Set([...userRequirements.map((item) => item.id), ...mineTasks.map((item) => item.requirementId)].filter(Boolean).map(String))];
    const requirementsById = new Map(requirements.map((item) => [String(item.id), item]));
    const projects = new Map();
    for (const requirementId of requirementIds) {
      const requirement = requirementsById.get(requirementId);
      if (!requirement?.projectId) continue;
      const projectId = String(requirement.projectId);
      projects.set(projectId, [...(projects.get(projectId) || []), requirementId]);
    }
    const schedules = [];
    try {
      for (const [projectId, ids] of projects) {
        const result = await this.request('schedule-batch-query', { projectId, requirementIds: ids.join(',') });
        schedules.push(...(result.schedules || []));
      }
    } catch (error) {
      if (this.cache?.erp === user.erp) {
        return { ...this.cache.data, cached: true, cachedAt: new Date(this.cache.savedAt).toISOString(), cacheReason: error.message };
      }
      throw error;
    }
    try {
      const requirementTasks = [];
      for (let offset = 0; offset < requirementIds.length; offset += 8) {
        requirementTasks.push(...await Promise.all(requirementIds.slice(offset, offset + 8).map(async (requirementId) => {
          const tasks = await this.request('requirement-tasks', { requirementId });
          return tasks == null || (typeof tasks === 'object' && !Array.isArray(tasks) && Object.keys(tasks).length === 0) ? [] : tasks;
        })));
      }
      if (!requirementTasks.every(Array.isArray)) throw new Error('需求平台任务列表格式不正确');
      mineTasks = [...new Map([...mineTasks.filter((task) => !task.erp || task.erp === user.erp), ...requirementTasks.flat().filter((task) => task.erp === user.erp)].map((task) => [String(task.id), task])).values()];
    } catch (error) {
      if (this.cache?.erp === user.erp) return { ...this.cache.data, cached: true, cachedAt: new Date(this.cache.savedAt).toISOString(), cacheReason: error.message };
      throw error;
    }
    await this.identity(user.erp);
    const localData = await this.enqueueWrite(user.erp, async () => {
      const current = this.read(user.erp);
      const migrated = migrateLinkedCustomTasks({ requirements, mineTasks, schedules, erp: user.erp, name: user.name, localData: current });
      return migrated.changed ? this.write(user.erp, migrated.localData) : current;
    });
    const data = { user, localData, tasks: buildTasks({ requirements, mineTasks, schedules, erp: user.erp, name: user.name, localData }) };
    this.cache = { erp: user.erp, savedAt: Date.now(), data };
    return data;
  }
}

module.exports = {
  TaskBoardService,
  buildTasks,
  requirementDataKey,
  sanitizeLocalData,
  sanitizePersonalPatch,
  PERSONAL_FIELDS,
  STATUS,
};
