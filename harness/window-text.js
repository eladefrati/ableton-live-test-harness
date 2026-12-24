"use strict";

// The text in Live's windows, read by a program of its own (this file, run by Node), so that a
// capture that gets stuck can be ended with all it started. The program leads a process group.
// Ending a compile's first process alone leaves the compiler it started running.

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

// A capture of one window took up to 12 s on a loaded Mac (live-notes.md).
const LIMIT_MS = 30000;

// Resolves with the text in all of Live's windows. Rejects with the reader's reason if it
// fails, and when it takes more than `limitMs` from when it is ready to read. The time before
// that isn't counted, since the first read of a version of the helper compiles it. The read is
// ended, and rejects, when `signal`, if given, aborts. It also ends with the process that
// called this. `command` is replaceable for tests.
function windowText({ limitMs = LIMIT_MS, signal, command = [process.execPath, __filename] } = {}) {
  return new Promise((resolve, reject) => {
    const reader = spawn(command[0], command.slice(1), { detached: true, stdio: ["pipe", "pipe", "pipe"] });
    let timer = null;
    let out = "";
    let err = "";
    const settle = (done, value) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stopped);
      done(value);
    };
    const end = (why) => {
      try {
        process.kill(-reader.pid, "SIGKILL");
      } catch {} // it has just ended
      settle(reject, new Error(why));
    };
    const stopped = () => end("stopped");
    reader.on("error", (error) => settle(reject, error));
    reader.stdin.on("error", () => {});
    reader.stdout.on("data", (data) => {
      out += data;
      if (timer === null) timer = setTimeout(() => end(`reading them took more than ${limitMs / 1000} s`), limitMs);
    });
    reader.stderr.on("data", (data) => { err += data; });
    reader.on("close", (code) => {
      if (code === 0) settle(resolve, JSON.parse(out.slice(out.indexOf("\n") + 1)));
      else settle(reject, new Error(err.trim() || `the reader ended with ${code === null ? "a signal" : `status ${code}`}`));
    });
    if (signal?.aborted) stopped();
    else signal?.addEventListener("abort", stopped);
  });
}

// Ends this process and its group when the process that started it ends, however it ends,
// which closes this one's stdin. Only a group this process leads is ended.
function endWithParent() {
  process.stdin.on("end", () => {
    try {
      process.kill(-process.pid, "SIGKILL");
    } catch {
      process.exit(1);
    }
  });
  process.stdin.resume();
  process.stdin.unref?.();
}

async function read() {
  const { liveWindows, captureWindow } = require("./device-ui.js");
  const { run, helperBinary } = require("./tools.js");
  const { tempFolder } = require("./macos.js");
  const helper = await helperBinary(path.join(__dirname, "device-ui.swift"));
  console.log("ready");
  const folder = tempFolder("window-text-");
  try {
    const text = [];
    for (const { id } of await liveWindows()) {
      const image = path.join(folder, `${id}.png`);
      await captureWindow(image, { window: id });
      text.push(...JSON.parse(await run(helper, ["text", image])).lines.map((line) => line.text));
    }
    console.log(JSON.stringify(text.join(" ")));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

if (require.main === module) {
  endWithParent();
  read().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { windowText, endWithParent };
