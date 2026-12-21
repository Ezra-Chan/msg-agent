'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { normalizeReasoningEffort } = require('./reasoning-effort');
const { MULTI_AGENT_MODE } = require('./multi-agent-mode');

const CLI_DEFAULT_REASONING_EFFORT = Object.freeze({
  claude: 'high',
  codex: 'medium',
  joycode: 'medium',
  codebuddy: 'medium',
});

function parseRootTomlString(content, key) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^\\s*${escapedKey}\\s*=\\s*["']([^"']+)["']\\s*(?:#.*)?$`);
  for (const line of String(content || '').split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) break;
    const match = line.match(pattern);
    if (match) return match[1].trim();
  }
  return '';
}

function effectiveEffort(engine, configuredEffort) {
  const normalized = String(configuredEffort || '').toLowerCase().trim();
  if (!normalized || normalized === 'auto') return CLI_DEFAULT_REASONING_EFFORT[engine] || '';
  return normalizeReasoningEffort(engine, normalized) || CLI_DEFAULT_REASONING_EFFORT[engine] || '';
}

function parseCodexDefaults(content, engine = 'codex') {
  const configuredEffort = parseRootTomlString(content, 'model_reasoning_effort');
  const ultra = configuredEffort.toLowerCase() === MULTI_AGENT_MODE.ULTRA;
  return {
    model: parseRootTomlString(content, 'model'),
    effort: ultra && configuredEffort.toLowerCase() === MULTI_AGENT_MODE.ULTRA
      ? 'max'
      : effectiveEffort(engine, configuredEffort),
    multiAgentMode: ultra ? MULTI_AGENT_MODE.ULTRA : null,
  };
}

function parseClaudeDefaults(content, env = process.env) {
  let settings = {};
  try { settings = JSON.parse(content || '{}'); } catch {}
  return {
    model: typeof settings.model === 'string' ? settings.model.trim() : '',
    effort: effectiveEffort('claude', env.CLAUDE_CODE_EFFORT_LEVEL || settings.effortLevel),
  };
}

function parseCodebuddyDefaults(content) {
  let settings = {};
  try { settings = JSON.parse(content || '{}'); } catch {}
  return {
    model: typeof settings.model === 'string' ? settings.model.trim() : '',
    effort: effectiveEffort('codebuddy', settings.effort || settings.effortLevel),
  };
}

function readText(filePath) {
  try { return fs.readFileSync(filePath, 'utf8'); } catch { return ''; }
}

function readCliDefaults({ homeDir = os.homedir(), env = process.env } = {}) {
  const codexHome = env.CODEX_HOME || path.join(homeDir, '.codex');
  const claudeHome = env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude');
  const joycodeHome = env.JOYCODE_HOME || path.join(homeDir, '.joycode');
  const codebuddyHome = env.CODEBUDDY_CONFIG_DIR || path.join(homeDir, '.codebuddy');
  return {
    claude: parseClaudeDefaults(readText(path.join(claudeHome, 'settings.json')), env),
    codex: parseCodexDefaults(readText(path.join(codexHome, 'config.toml'))),
    // ~/.joycode/config.toml 可能不存在(仅登录过 TUI)，readText 返回空串时全部走默认值
    joycode: parseCodexDefaults(readText(path.join(joycodeHome, 'config.toml')), 'joycode'),
    codebuddy: parseCodebuddyDefaults(readText(path.join(codebuddyHome, 'settings.json'))),
  };
}

module.exports = {
  CLI_DEFAULT_REASONING_EFFORT,
  effectiveEffort,
  parseClaudeDefaults,
  parseCodebuddyDefaults,
  parseCodexDefaults,
  parseRootTomlString,
  readCliDefaults,
};
