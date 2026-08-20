#!/usr/bin/env node
'use strict';

const { discoverProjects } = require('../lib/project-discovery');

const rootPath = process.argv[2];
if (!rootPath) {
  console.error('用法: node scripts/discover-projects.js <项目父目录>');
  process.exit(1);
}

const result = discoverProjects(rootPath);
console.log(JSON.stringify(result, null, 2));
if (!result.ok) process.exit(1);
