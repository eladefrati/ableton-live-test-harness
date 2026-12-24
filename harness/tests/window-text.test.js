"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { windowText } = require("../window-text.js");
const { tempFolder } = require("./temp-folder.js");

const MODULE = require.resolve("../window-text.js");

// A stand-in for the program that reads the windows: a Node script, run by Node, that starts a
// program of its own, as a compile does, notes both processes, and then does what `body` says.
function fakeReader(t, body) {
  const folder = tempFolder(t);
  const file = path.join(folder, "reader.js");
  const pids = path.join(folder, "pids");
  fs.writeFileSync(file, `const { endWithParent } = require(${JSON.stringify(MODULE)});
endWithParent();
const child = require("node:child_process").spawn("sleep", ["60"], { stdio: "ignore" });
require("node:fs").writeFileSync(${JSON.stringify(pids)}, process.pid + " " + child.pid);
${body}
`);
  const running = () => fs.readFileSync(pids, "utf8").split(" ").map(Number).filter((pid) => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  });
  t.after(() => { if (fs.existsSync(pids)) for (const pid of running()) process.kill(pid, "SIGKILL"); });
  return { command: [process.execPath, file], file, pids, running };
}

async function until(what, holds) {
  for (const end = Date.now() + 10000; !holds(); await new Promise((resolve) => setTimeout(resolve, 20))) {
    assert.ok(Date.now() < end, `timed out waiting until ${what}`);
  }
}

test("windowText resolves with the text the reader gives after it says it is ready", async (t) => {
  const reader = fakeReader(t, 'console.log("ready"); console.log(JSON.stringify("some text")); child.kill(); process.stdin.destroy();');
  assert.equal(await windowText({ command: reader.command }), "some text");
});

test("windowText rejects with the reader's reason when it fails", async (t) => {
  const reader = fakeReader(t, 'console.log("ready"); console.error("no picture"); child.kill(); process.exit(1);');
  await assert.rejects(windowText({ command: reader.command }), { message: "no picture" });
});

test("windowText ends a stuck read at its limit, with what the reader started", async (t) => {
  const reader = fakeReader(t, 'console.log("ready"); setInterval(() => {}, 1000);');
  await assert.rejects(windowText({ command: reader.command, limitMs: 200 }), /took more than 0.2 s/);
  await until("both have ended", () => reader.running().length === 0);
});

test("windowText doesn't count the time before the reader is ready, when it may be compiling, and ends it when stopped", async (t) => {
  const reader = fakeReader(t, "setInterval(() => {}, 1000);");
  const stopping = new AbortController();
  const read = windowText({ command: reader.command, limitMs: 200, signal: stopping.signal }).then(() => "read", (error) => error.message);
  await until("the reader runs", () => fs.existsSync(reader.pids) && reader.running().length === 2);
  assert.equal(await Promise.race([read, new Promise((resolve) => setTimeout(() => resolve("still reading"), 600))]), "still reading");
  stopping.abort();
  assert.equal(await read, "stopped");
  await until("both have ended", () => reader.running().length === 0);
});

test("a stuck read ends, with what the reader started, when the run that asked for it is killed", async (t) => {
  const reader = fakeReader(t, "setInterval(() => {}, 1000);");
  const run = spawn(process.execPath, ["-e", `require(${JSON.stringify(MODULE)}).windowText({ command: ${JSON.stringify(reader.command)} })`], { stdio: "ignore" });
  t.after(() => run.kill("SIGKILL"));
  await until("the reader runs", () => fs.existsSync(reader.pids) && reader.running().length === 2);
  run.kill("SIGKILL");
  await until("both have ended", () => reader.running().length === 0);
});
