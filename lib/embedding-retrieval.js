'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const EMBEDDING_TIMEOUT_MS = 5000;

function helperPath() {
  const developmentPath = path.join(__dirname, '..', 'app', 'native', 'bin', 'embedding-helper');
  const packagedPath = process.resourcesPath && path.join(process.resourcesPath, 'embedding-helper');
  if (packagedPath && fs.existsSync(packagedPath)) return packagedPath;
  return developmentPath;
}

function embeddingScores(query, texts, options = {}) {
  if (!query || !Array.isArray(texts) || !texts.length || process.platform !== 'darwin') {
    return Promise.resolve(null);
  }
  const executable = options.executable || helperPath();
  if (!fs.existsSync(executable)) return Promise.resolve(null);

  return new Promise((resolve) => {
    const child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(null);
    }, options.timeoutMs || EMBEDDING_TIMEOUT_MS);

    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.on('error', () => finish(null));
    child.on('close', (code) => {
      if (code !== 0) return finish(null);
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const scores = Array.isArray(parsed.scores) ? parsed.scores : null;
        finish(scores && scores.length === texts.length ? scores : null);
      } catch (error) {
        finish(null);
      }
    });
    child.stdin.on('error', () => finish(null));
    child.stdin.end(JSON.stringify({ query, texts }));
  });
}

module.exports = { embeddingScores, helperPath };
