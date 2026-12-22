"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const HARNESS = path.join(__dirname, "..");

// Requires inside functions count too, since a cycle hidden that way comes back when one is
// moved to the top.
test("no harness module requires itself through the modules it requires", () => {
  const files = fs.readdirSync(HARNESS).filter((name) => name.endsWith(".js"));
  const requires = new Map(files.map((name) => [name,
    [...fs.readFileSync(path.join(HARNESS, name), "utf8").matchAll(/\brequire\("\.\/([^"/]+\.js)"\)/g)].map(([, required]) => required)]));
  const cycles = [];
  const follow = (name, from) => {
    if (from.includes(name)) {
      if (from[0] === name) cycles.push([...from, name].join(" -> "));
      return;
    }
    for (const required of requires.get(name) ?? []) follow(required, [...from, name]);
  };
  for (const name of files) follow(name, []);
  assert.deepEqual(cycles, []);
});
