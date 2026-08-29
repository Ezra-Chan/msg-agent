'use strict';

const { existsSync } = require('fs');
const { spawn } = require('child_process');
const path = require('path');
const { isModifierShortcut, shortcutForModifierTap } = require('../lib/modifier-shortcuts');

function createModifierShortcutMonitor({ app, onTrigger }) {
  let child = null;
  let configuredShortcut = '';

  function helperPath() {
    if (app.isPackaged) return path.join(process.resourcesPath, 'modifier-shortcut-helper');
    return path.join(__dirname, 'native', 'bin', 'modifier-shortcut-helper');
  }

  function stop() {
    if (child && !child.killed) child.kill();
    child = null;
  }

  function start() {
    const executable = helperPath();
    if (!existsSync(executable)) return false;

    const helper = spawn(executable, [], { stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    child = helper;
    helper.stdout.setEncoding('utf8');
    helper.stdout.on('data', (chunk) => {
      output += chunk;
      let newlineIndex = output.indexOf('\n');
      while (newlineIndex >= 0) {
        const line = output.slice(0, newlineIndex);
        output = output.slice(newlineIndex + 1);
        try {
          const event = JSON.parse(line);
          const shortcut = shortcutForModifierTap(event.modifier, event.count);
          if (shortcut && shortcut === configuredShortcut) onTrigger();
        } catch (_) {}
        newlineIndex = output.indexOf('\n');
      }
    });
    helper.once('error', () => {
      if (child === helper) child = null;
    });
    helper.once('exit', () => {
      if (child === helper) child = null;
    });
    return true;
  }

  function setShortcut(shortcut) {
    const nextShortcut = isModifierShortcut(shortcut) ? shortcut : '';
    if (nextShortcut === configuredShortcut && (!nextShortcut || child)) return true;
    configuredShortcut = nextShortcut;
    stop();
    return !configuredShortcut || start();
  }

  return { destroy: stop, setShortcut };
}

module.exports = { createModifierShortcutMonitor };
