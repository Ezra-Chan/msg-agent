'use strict';

const fs = require('fs');
const path = require('path');

const CONFIG_FILE = '.msgagent.json';
const CONFIG_VERSION = 1;
const PROJECT_FIELDS = [
  'id', 'name', 'description', 'keywords', 'capabilities', 'frequent',
  'inactive', 'runAccess', 'platform', 'related', 'branches', 'selfDev',
];

function configPath(projectPath) {
  return path.join(projectPath, CONFIG_FILE);
}

function projectSection(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return {};
  if (config.project && typeof config.project === 'object' && !Array.isArray(config.project)) return config.project;
  const project = {};
  for (const field of PROJECT_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(config, field)) project[field] = config[field];
  }
  return project;
}

function readProjectConfig(projectPath) {
  const file = configPath(projectPath);
  if (!fs.existsSync(file)) return { file, config: null, project: null, error: null };
  try {
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { file, config, project: projectSection(config), error: null };
  } catch (error) {
    return { file, config: null, project: null, error: error.message };
  }
}

function writeProjectConfig(projectPath, project, extras = {}) {
  const file = configPath(projectPath);
  const current = readProjectConfig(projectPath);
  const config = { ...(current.config || {}), ...extras, version: CONFIG_VERSION, project };
  for (const field of PROJECT_FIELDS) delete config[field];
  const tempFile = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tempFile, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  fs.renameSync(tempFile, file);
  return file;
}

function projectFields(project) {
  const picked = {};
  for (const field of PROJECT_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(project, field)) picked[field] = project[field];
  }
  return picked;
}

module.exports = { CONFIG_FILE, PROJECT_FIELDS, configPath, projectFields, readProjectConfig, writeProjectConfig };
