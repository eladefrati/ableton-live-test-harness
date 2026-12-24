"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { valueOnceNear } = require("../checks/editor-guards.js");

// A value that reads `values` in turn, then its last one again and again.
function reader(values) {
  let reads = 0;
  const read = async () => values[Math.min(reads++, values.length - 1)];
  return { read, reads: () => reads };
}

test("a drag's value is read until it is the one wanted, and no longer", async () => {
  const late = reader([0.5, 0.5, 0.7145458459854126, 0.9]);
  assert.equal(await valueOnceNear(late.read, 0.7145, 2000, 5), 0.7145458459854126);
  assert.equal(late.reads(), 3);
  const atOnce = reader([0.7145]);
  assert.equal(await valueOnceNear(atOnce.read, 0.7145, 2000, 5), 0.7145);
  assert.equal(atOnce.reads(), 1);
});

test("a value that never comes is given up on after the wait, with the last value read", async () => {
  const never = reader([0.5]);
  const started = Date.now();
  assert.equal(await valueOnceNear(never.read, 0.7145, 100, 10), 0.5);
  const took = Date.now() - started;
  assert.ok(took >= 100 && took < 2000, `took ${took} ms`);
  assert.ok(never.reads() > 2, `read ${never.reads()} times`);
});
