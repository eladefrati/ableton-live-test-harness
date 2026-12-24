"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { whenSaid } = require("../ready.js");

const start = (t, script) => {
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  return child;
};

test("a program is ready once it has said the pattern, and what it says later still reaches the caller", async (t) => {
  const child = start(t, `process.stdout.write("rea"); setTimeout(() => console.log("dy 7"), 50); setTimeout(() => console.log("later"), 150);`);
  let said = "";
  child.stdout.on("data", (data) => { said += data; });
  assert.equal((await whenSaid(child, /^ready (\d+)$/m))[1], "7");
  await new Promise((resolve) => child.on("close", resolve));
  assert.equal(said, "ready 7\nlater\n");
});

test("only the streams asked for are read for the pattern", async (t) => {
  const child = start(t, `console.error("ready"); setTimeout(() => {}, 300);`);
  await assert.rejects(whenSaid(child, /ready/), /^Error: ready$/, "ended without saying it on stdout");
  const other = start(t, `console.error("ready"); setInterval(() => {}, 1000);`);
  await whenSaid(other, /ready/, { streams: [other.stdout, other.stderr] });
});

test("a program that ends first rejects with the last line it wrote on stderr, or how it ended", async (t) => {
  await assert.rejects(whenSaid(start(t, `console.error("one"); console.error("two"); process.exit(1);`), /ready/), /^Error: two$/);
  await assert.rejects(whenSaid(start(t, `process.exit(3);`), /ready/), /^Error: it ended with status 3$/);
});

test("a program that says nothing in time is ended, and the wait rejects as asked", async (t) => {
  const child = start(t, `setInterval(() => {}, 1000);`);
  const ended = new Promise((resolve) => child.on("exit", (code, signal) => resolve(signal)));
  await assert.rejects(whenSaid(child, /ready/, { ms: 300, late: "not ready" }), /^Error: not ready$/);
  assert.equal(await ended, "SIGTERM");
});
