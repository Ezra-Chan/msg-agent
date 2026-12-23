'use strict';

const fs = require('node:fs');
const path = require('node:path');

function normalizeDrafts(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const result = {};
  for (const [convId, draft] of Object.entries(input)) {
    if (typeof draft !== 'string' || draft === '') continue;
    result[String(convId)] = draft;
  }
  return result;
}

class ComposerDrafts {
  constructor(file) {
    this.file = file;
  }

  load() {
    try {
      if (!fs.existsSync(this.file)) return {};
      return normalizeDrafts(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch (_) {
      return {};
    }
  }

  save(drafts) {
    const normalized = normalizeDrafts(drafts);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    const descriptor = fs.openSync(temporary, 'w', 0o600);
    try {
      fs.writeFileSync(descriptor, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    fs.renameSync(temporary, this.file);
    try {
      const directory = fs.openSync(path.dirname(this.file), 'r');
      try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
    } catch (_) {}
    return normalized;
  }
}

module.exports = { ComposerDrafts, normalizeDrafts };
