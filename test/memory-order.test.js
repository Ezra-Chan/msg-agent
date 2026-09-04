"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  GLOBAL_FILE,
  PREF_FILE,
  ROUTING_FILE,
  compareMemoryNames,
} = require("../lib/memory");

test("全局记忆和用户偏好始终排在项目记忆前", () => {
  const names = [
    "new-project",
    PREF_FILE,
    "another-project",
    ROUTING_FILE,
    GLOBAL_FILE,
  ];
  assert.deepEqual(names.sort(compareMemoryNames), [
    GLOBAL_FILE,
    PREF_FILE,
    ROUTING_FILE,
    "another-project",
    "new-project",
  ]);
});
