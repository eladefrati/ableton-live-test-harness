#!/usr/bin/env node
"use strict";

// Checks video.js and its helper in Live (ADR-0016), with Live playing, so its window changes:
// each case records Live's window, the display or a window of the check's own, and what it must
// show is in the README's entry for this check. A video must be playable, as long as asked
// within a tolerance, and have a frame at each time checked, and the frames of one that moved
// must each differ from the one before (timesIn, frames). Leaves the transport stopped.
//
//   node harness/checks/video-record.js [--out <folder>]
//
// Without --out the videos and frames go to a temp folder, deleted at the end. Takes about
// 4 minutes.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { connect } = require("../live.js");
const mac = require("../macos.js");
const { liveMainWindow, openPluginWindow } = require("../device-ui.js");
const { float } = require("../osc.js");
const { recordVideo, runVideoCommand, videoFrame } = require("../video.js");
const { CAPTURES } = require("../captures.js");
const { whenSaid } = require("../ready.js");
const tools = require("../tools.js");

const CLI = path.join(__dirname, "..", "cli.js");
const HELPER = path.join(__dirname, "..", "video.swift");
const TARGET = path.join(__dirname, "pointer-target.swift");
// Its `text` reads the text in a picture.
const TEXT_READER = path.join(__dirname, "..", "device-ui.swift");
const VIDEO = path.join(__dirname, "..", "video.js");
const WINDOW = path.join(__dirname, "recorded-window.swift");
// A recording stops within this of when it was asked to (the helper says it started 0.3 to
// 0.5 s after it ran, and the length counts from there).
const TOLERANCE_S = 0.6;

const PLUGIN_TRACK = "video-record plug-in";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const near = (actual, expected) => Math.abs(actual - expected) <= TOLERANCE_S;

// Rejects with `message` if `promise` hasn't settled within `ms`; its timer goes either way.
function within(promise, ms, message) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// The times to compare the frames of a video `seconds` long at: each whole second until its last
// second, and every 0.25 s in that one, so a video that froze only there fails too, unless it
// froze in its last 0.5 s.
function timesIn(seconds) {
  const times = [];
  for (let at = 1; at <= seconds - 1.25; at++) times.push(at);
  return [...times, ...[1, 0.75, 0.5, 0.25].map((left) => Number((seconds - left).toFixed(2)))];
}

// Waits up to `ms` for `fn` to resolve, trying again every 250 ms; rejects with its last error.
async function retry(fn, ms) {
  const until = Date.now() + ms;
  for (;;) {
    try {
      return await fn();
    } catch (error) {
      if (Date.now() > until) throw error;
      await sleep(250);
    }
  }
}

// Saves the frames at `times` and says what they are. Live plays while the check records, and
// its position changes many times a second, so each frame differs from the one before. Two
// the same are a video that froze between them, as one does while the display sleeps.
// `still` is for a video of something that doesn't move.
async function frames(file, times, { still = false } = {}) {
  const saved = [];
  let before;
  for (const at of times) {
    const frame = await videoFrame(file, at, file.replace(/\.mov$/, `-${at}s.png`));
    const hash = crypto.createHash("sha256").update(fs.readFileSync(frame.file)).digest("hex");
    if (!still && before && hash === before.hash) throw new Error(`The frames at ${before.at} and ${at} s are the same: the video froze`);
    before = { at, hash };
    saved.push(`${path.basename(frame.file)} ${frame.w}x${frame.h}`);
  }
  return saved.join(", ");
}

// Runs Node with `args`, its output collected; resolves, once it has said `line` on stdout or
// stderr (at once without one), with the process, `ended`, which resolves with its exit and
// output once its output has closed, and `exited`, which resolves with its exit and the output
// so far as it exits. A video helper it started holds its stderr, so `ended` waits for that
// helper too. `detached` gives it a process group of its own, as a terminal's job has.
async function node(args, line, { detached = false } = {}) {
  const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"], detached });
  let [out, err] = ["", ""];
  child.stdout.on("data", (data) => { out += data; });
  child.stderr.on("data", (data) => { err += data; });
  const ended = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal, out, err })));
  const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal, out, err })));
  if (line) {
    await whenSaid(child, new RegExp(line), { streams: [child.stdout, child.stderr] })
      .catch((error) => { throw new Error(`It ended before it said "${line}": ${error.message}`); });
  }
  return { child, ended, exited };
}

// Runs `fn`, which captures, and adds to what it resolves with, or to its error, how many
// captures macOS was told had started meanwhile and how many of those had stopped. One it isn't
// told of stays on a list of its own, and makes every later capture slower until its recording
// service is ended (live-notes.md), so fewer stops than starts is a failure.
async function allStopped(fn) {
  const log = spawn("/usr/bin/log", ["stream", "--level", "info", "--style", "compact", "--predicate",
    'process == "replayd" AND eventMessage CONTAINS "updateScreenCaptureDidStart"'], { stdio: ["ignore", "pipe", "ignore"] });
  let said = "";
  log.stdout.on("data", (data) => { said += data; });
  const count = (started) => said.split(`hasStarted=${started}`).length - 1;
  try {
    // It says nothing until it has a line to show. Were it late, it would count no start, or fewer
    // starts than stops, which fail below.
    await sleep(2000);
    const [result, error] = await fn().then((value) => [value, null], (e) => [null, e]);
    // The last stop comes just after its recorder has ended.
    await retry(async () => { if (count(1) !== count(0)) throw new Error("not yet"); }, 5000).catch(() => {});
    const counted = `${count(1)} captures started, ${count(0)} stopped`;
    if (error) throw new Error(`${error.message}; ${counted}`);
    if (count(1) === 0 || count(0) !== count(1)) throw new Error(`${counted}; ${result}`);
    return `${counted}; ${result}`;
  } finally {
    log.kill();
  }
}

// Records a window that closes 2 s in to `name` in `folder`. With `stopped`, the helper is told to
// stop as the window closes, before it can have seen it close. The result must say that the
// recording ended early.
async function recordClosingWindow(folder, name, { stopped = false } = {}) {
  // A window of the check's own, which it can close. The helper records any window by id.
  const helper = await tools.helperBinary(HELPER);
  const file = path.join(folder, name);
  fs.rmSync(file, { force: true });
  const target = spawn(await tools.helperBinary(TARGET), ["200", "200", "300", "200"], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    const [line] = await whenSaid(target, /^\{.*\}$/m);
    const shown = JSON.parse(line);
    const { child, ended } = await node(["-e", `
      const { spawn } = require("node:child_process");
      const helper = spawn(${JSON.stringify(helper)}, ["record", ${JSON.stringify(file)}, "window", "${shown.window}", "10"], { stdio: ["ignore", "pipe", "inherit"] });
      helper.stdout.pipe(process.stdout);
      process.on("SIGUSR1", () => helper.kill("SIGINT"));
      helper.on("close", (code) => { process.exitCode = code; });`], "recording");
    await sleep(2000);
    target.kill("SIGTERM");
    if (stopped) {
      await new Promise((resolve) => target.on("exit", resolve));
      child.kill("SIGUSR1");
    }
    const { code, out } = await within(ended, 15000, "The recording went on 15 s after its window closed").catch((error) => {
      child.kill("SIGINT");
      throw error;
    });
    if (code !== 0) throw new Error(`The helper ended with status ${code}`);
    const result = JSON.parse(out.trim().split("\n").pop());
    if (!result.early) throw new Error(`The result doesn't say the recording ended early: ${JSON.stringify(result)}`);
    if (!near(result.seconds, 2)) throw new Error(`The video is ${result.seconds} s long`);
    return `${result.seconds.toFixed(2)} s, early: ${result.early}; ${await frames(file, [1], { still: true })}`;
  } finally {
    target.kill("SIGTERM");
  }
}

// Shows recorded-window.swift's green window, 400 x 300 points, with `flags`, and runs `fn` with its
// id and a call that tells it one of its commands and resolves once it has done it.
async function withGreenWindow(flags, fn) {
  const target = spawn(await tools.helperBinary(WINDOW), ["200", "200", "400", "300", ...flags], { stdio: ["pipe", "pipe", "pipe"] });
  try {
    const [line] = await whenSaid(target, /^\{.*\}$/m);
    const tell = async (command) => {
      const done = whenSaid(target, /^done$/m);
      target.stdin.write(`${command}\n`);
      await done;
    };
    return await fn(JSON.parse(line).window, tell);
  } finally {
    target.kill("SIGKILL");
  }
}

// Records the window `id` to `name` in `folder` with the helper `helper` for up to `seconds`, and
// runs `during` once it records. Resolves with the result, its file added.
async function recordWith(helper, folder, name, id, seconds, during = async () => {}) {
  const file = path.join(folder, name);
  fs.rmSync(file, { force: true });
  const { child, ended } = await node(["-e", `
    const helper = require("node:child_process").spawn(process.argv[1], process.argv.slice(2), { stdio: ["ignore", "inherit", "inherit"] });
    helper.on("close", (code) => { process.exitCode = code; });`, helper, "record", file, "window", String(id), String(seconds)], "recording");
  await during();
  const { code, out, err } = await within(ended, (seconds + 15) * 1000, "The recording didn't end").catch((error) => {
    child.kill("SIGKILL");
    throw error;
  });
  if (code !== 0) throw new Error(`The helper ended with status ${code}: ${err.trim()}`);
  return { file, ...JSON.parse(out.trim().split("\n").pop()) };
}

// The mean colour of a frame, [red, green, blue], 0 to 255.
async function meanColour(file, at) {
  const frame = await videoFrame(file, at, file.replace(/\.mov$/, `-${at}s.png`));
  const bmp = `${frame.file}.bmp`;
  await tools.run("sips", ["-z", "1", "1", "-s", "format", "bmp", frame.file, "--out", bmp]);
  const bytes = fs.readFileSync(bmp);
  const pixel = bytes.readUInt32LE(10);
  return { frame, colour: [bytes[pixel + 2], bytes[pixel + 1], bytes[pixel]] };
}

// A copy of the helper, `name`, with `from`, which its source has once, replaced by `to`.
async function changedHelper(folder, name, from, to) {
  const parts = fs.readFileSync(HELPER, "utf8").split(from);
  if (parts.length !== 2) throw new Error(`video.swift has no single "${from}" to change`);
  const source = path.join(folder, `${name}.swift`);
  fs.writeFileSync(source, parts.join(to));
  try {
    return await tools.helperBinary(source);
  } finally {
    fs.rmSync(source);
  }
}

// Records Live's main window for 1 s with a copy of the helper, `name`, that ignores `signal`,
// one of the two a stop waits for. It must end about 10 s after the stop, saying `reason`. The
// time counts from when it says it records, since the start before that has no such limit.
async function recordIgnoring(folder, name, signal, reason) {
  const helper = await changedHelper(folder, name, signal, "");
  const { id } = await liveMainWindow();
  const launched = Date.now();
  let recording;
  const error = await tools.run(helper, ["record", path.join(folder, `${name}.mov`), "window", String(id), "1"], {
    started: (child) => child.stdout.once("data", () => { recording = Date.now(); }),
  }).then(() => null, (e) => e);
  const seconds = (Date.now() - recording) / 1000;
  if (!error) throw new Error("The helper ended with status 0");
  if (error.cause.code !== 1 || !error.stderr.includes(reason)) throw new Error(`The helper ended with status ${error.cause.code} and said: ${error.stderr.trim()}`);
  if (!(seconds <= 15)) throw new Error(`The helper took ${seconds.toFixed(1)} s to end once it recorded`);
  return `recorded ${((recording - launched) / 1000).toFixed(1)} s after its launch, ended ${seconds.toFixed(1)} s later: ${error.stderr.trim()}`;
}

// Opens AUDelay's own window on a track of the check's, with Live in front, and runs `fn` with
// where the window is, the PluginWindow to move it by, and a call that sets Dry/Wet Mix, 0 to 1,
// whose slider and number the window shows. The track goes afterwards, and the app that was in
// front comes back.
async function withPluginWindow(live, fn) {
  const front = await mac.frontmostApp().catch(() => null);
  const track = await live.createAudioTrack(PLUGIN_TRACK);
  try {
    const device = await live.loadDevice(track, "Plug-Ins", "AUv2/Apple/AUDelay");
    const plugin = await openPluginWindow(live, { track, device });
    // Parameter 1 is Dry/Wet Mix.
    const setMix = (value) => live.send("/live/device/set/parameter/value", track, device, 1, float(value));
    return await fn(await plugin.locate(), plugin, setMix);
  } finally {
    await live.deleteTracks([PLUGIN_TRACK], track);
    if (front) await mac.giveBackFront(front).catch(() => {});
  }
}

const CASES = [
  {
    name: "Live's main window, for 4 s",
    async run(folder) {
      const window = await liveMainWindow();
      const file = path.join(folder, "window.mov");
      fs.rmSync(file, { force: true });
      const result = await (await recordVideo(file, { seconds: 4 })).done();
      if (!near(result.seconds, 4)) throw new Error(`The video is ${result.seconds} s long`);
      const frame = await videoFrame(file, 1, path.join(folder, "window-1s.png"));
      // Its picture is the window's, at the display's scale.
      if (Math.abs(frame.w / frame.h - window.w / window.h) > 0.01 || frame.w % window.w !== 0) {
        throw new Error(`A frame is ${frame.w}x${frame.h} pixels, the window ${window.w}x${window.h} points`);
      }
      // And it says so, as a still does: 72 dpi for each pixel per point.
      const dpi = Number((await tools.run("sips", ["-g", "dpiWidth", frame.file])).match(/dpiWidth: ([\d.]+)/)[1]);
      if (Math.round(dpi) !== 72 * (frame.w / window.w)) throw new Error(`A frame of ${frame.w / window.w} pixels per point says ${dpi} dpi`);
      return `${result.seconds.toFixed(2)} s, ${result.bytes} bytes; ${await frames(file, timesIn(result.seconds))}`;
    },
  },
  {
    name: "the main display, for 4 s, with Live in front",
    async run(folder) {
      const file = path.join(folder, "screen.mov");
      fs.rmSync(file, { force: true });
      // What moves on the display is Live playing. Another app over it could leave a still
      // picture, which would fail the frames below.
      const front = await mac.frontmostApp().catch(() => null);
      await mac.activate();
      let result;
      try {
        result = await (await recordVideo(file, { screen: true, seconds: 4 })).done();
      } finally {
        if (front) await mac.giveBackFront(front).catch(() => {});
      }
      if (!near(result.seconds, 4)) throw new Error(`The video is ${result.seconds} s long`);
      return `${result.seconds.toFixed(2)} s, ${result.bytes} bytes; ${await frames(file, timesIn(result.seconds))}`;
    },
  },
  {
    name: "around a command that runs 3 s and exits 3",
    async run(folder) {
      const file = path.join(folder, "command.mov");
      fs.rmSync(file, { force: true });
      const result = await runVideoCommand({ file, command: [process.execPath, "-e", "setTimeout(() => process.exit(3), 3000)"] });
      if (result.status !== 3) throw new Error(`The command's status came back as ${result.status}`);
      // The recording starts before the command and stops after it.
      if (result.seconds < 3 || result.seconds > 3 + 2 * TOLERANCE_S) throw new Error(`The video is ${result.seconds} s long`);
      return `${result.seconds.toFixed(2)} s; ${await frames(file, timesIn(result.seconds))}`;
    },
  },
  ...[
    ["Live's main window, stopped as soon as it records", "at-once.mov", async (file) => (await recordVideo(file)).stop()],
    ["the main display, stopped as soon as it records", "at-once-screen.mov", async (file) => (await recordVideo(file, { screen: true })).stop()],
    ["around a command that ends at once", "at-once-command.mov", (file) => runVideoCommand({ file, command: ["/usr/bin/true"] })],
  ].map(([name, video, record]) => ({
    name,
    async run(folder) {
      const file = path.join(folder, video);
      fs.rmSync(file, { force: true });
      const result = await record(file);
      if (result.error) throw new Error(result.error);
      if (result.early) throw new Error(`The result says it ended early: ${result.early}`);
      if (!near(result.seconds, 0)) throw new Error(`The video is ${result.seconds} s long`);
      return `${result.seconds.toFixed(2)} s; ${await frames(file, [0])}`;
    },
  })),
  {
    name: "a stop held for a stream that never says it captures",
    run: (folder) => recordIgnoring(folder, "video-never-captures", "self.capturing = true", "the stream never said that it captures"),
  },
  {
    name: "a stop held for a first picture that never comes",
    run: (folder) => recordIgnoring(folder, "video-no-picture", "self.pictured = true", "no picture came"),
  },
  {
    name: "Ctrl-C 2 s into a recording around a command that takes 1 s to clean up and exits 5",
    async run(folder) {
      const file = path.join(folder, "ctrl-c.mov");
      const counted = path.join(folder, "ctrl-c-signals.json");
      const started = path.join(folder, "ctrl-c-command.pid");
      fs.rmSync(file, { force: true });
      fs.rmSync(counted, { force: true });
      fs.rmSync(started, { force: true });
      const command = `require("node:fs").writeFileSync(${JSON.stringify(started)}, String(process.pid));
        let n = 0; process.on("SIGINT", () => { if (n++ === 0) setTimeout(() => {
        require("node:fs").writeFileSync(${JSON.stringify(counted)}, JSON.stringify(n)); process.exit(5); }, 1000); });
        setInterval(() => {}, 1000);`;
      // A group of its own, as a terminal's foreground job. Ctrl-C signals the whole group.
      const { child, ended } = await node([CLI, "video", file, "--", process.execPath, "-e", command], "recording ", { detached: true });
      let out;
      try {
        await sleep(2000);
        process.kill(-child.pid, "SIGINT");
        const run = await within(ended, 15000, "cli.js was still running 15 s after Ctrl-C: its command didn't end");
        out = run.out;
        if (run.code !== 5) throw new Error(`cli.js ended with ${run.signal ?? `status ${run.code}`}, not the command's 5: ${run.err.trim()}`);
      } finally {
        // cli.js, and the command, which has a group of its own; the recording ends with cli.js.
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
        try { process.kill(-Number(fs.readFileSync(started, "utf8")), "SIGKILL"); } catch {}
      }
      const signals = JSON.parse(fs.readFileSync(counted, "utf8"));
      if (signals !== 1) throw new Error(`The command got ${signals} SIGINTs`);
      const result = JSON.parse(out.trim().split("\n").pop());
      // 2 s before Ctrl-C and 1 s of the command's clean-up, which the video must include.
      if (result.seconds < 3 - TOLERANCE_S) throw new Error(`The video is ${result.seconds} s long: it ended before the command`);
      return `${result.seconds.toFixed(2)} s, the command got 1 SIGINT; ${await frames(file, timesIn(result.seconds))}`;
    },
  },
  {
    name: "cli.js video stopped by SIGTERM after 3 s",
    async run(folder) {
      const file = path.join(folder, "sigterm.mov");
      fs.rmSync(file, { force: true });
      const { child, ended } = await node([CLI, "video", file], "recording ");
      let run;
      try {
        await sleep(3000);
        child.kill("SIGTERM");
        // The helper finishes the file within 10 s of being told to stop.
        run = await within(ended, 30000, "cli.js video was still running 30 s after SIGTERM");
      } finally {
        // cli.js and its recording, if anything above failed before they ended.
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGINT");
      }
      const { code, signal, out, err } = run;
      if (code !== 0) throw new Error(`cli.js ended with ${signal ?? `status ${code}`}: ${err.trim()}`);
      const result = JSON.parse(out.trim().split("\n").pop());
      if (!near(result.seconds, 3)) throw new Error(`The video is ${result.seconds} s long`);
      return `${result.seconds.toFixed(2)} s; ${await frames(file, timesIn(result.seconds))}`;
    },
  },
  {
    name: "cli.js video whose run's stderr closes 2 s in, as an ssh session's does when it ends",
    async run(folder) {
      const file = path.join(folder, "closed-stderr.mov");
      fs.rmSync(file, { force: true });
      const { child, ended } = await node([CLI, "video", file, "--seconds", "30"], "recording ");
      try {
        await sleep(2000);
        child.stderr.destroy();
        const { code, out } = await within(ended, 10000, "The recording went on 10 s after its run's stderr closed");
        if (code !== 0) throw new Error(`cli.js ended with status ${code}`);
        const result = JSON.parse(out.trim().split("\n").pop());
        if (!near(result.seconds, 2)) throw new Error(`The video is ${result.seconds} s long`);
        return `${result.seconds.toFixed(2)} s; ${await frames(file, timesIn(result.seconds))}`;
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGINT");
      }
    },
  },
  {
    name: "a plug-in's own window, for 4 s, with a parameter changed after 2 s",
    run: (folder, live) => withPluginWindow(live, async (window, plugin, setMix) => {
      const file = path.join(folder, "plugin-window.mov");
      fs.rmSync(file, { force: true });
      setMix(0.2);
      await live.sync();
      const video = await recordVideo(file, { window: window.id, seconds: 4 });
      await sleep(2000);
      setMix(0.8);
      const result = await video.done();
      if (result.early) throw new Error(`The result says it ended early: ${result.early}`);
      if (!near(result.seconds, 4)) throw new Error(`The video is ${result.seconds} s long`);
      // Read, since two frames of a picture that stands still can differ in how they were encoded.
      const reader = await tools.helperBinary(TEXT_READER);
      const said = [];
      for (const [at, mix] of [[1, "20.0"], [3.5, "80.0"]]) {
        const frame = await videoFrame(file, at, file.replace(/\.mov$/, `-${at}s.png`));
        const shown = JSON.parse(await tools.run(reader, ["text", frame.file])).lines.map((line) => line.text);
        if (!shown.some((text) => text.startsWith(mix))) throw new Error(`The frame at ${at} s doesn't show Dry/Wet Mix at ${mix}: ${shown.join(" | ")}`);
        said.push(`${mix} % at ${at} s in ${path.basename(frame.file)}`);
      }
      return `${result.seconds.toFixed(2)} s; ${said.join(", ")}`;
    }),
  },
  {
    name: "a plug-in's own window that Live hides in the last second of a video, which must count as frozen",
    run: (folder, live) => withPluginWindow(live, async (window, plugin, setMix) => {
      const file = path.join(folder, "plugin-hidden.mov");
      fs.rmSync(file, { force: true });
      // Goes round in 1.85 s, so that the frames compared before the last second differ.
      let step = 0;
      const moving = setInterval(() => setMix((step++ % 37) / 37), 50);
      const video = await recordVideo(file, { window: window.id, seconds: 4 }).catch((error) => {
        clearInterval(moving);
        throw error;
      });
      // Live hides it about 0.5 s after another app is told to come to the front, and the video
      // is black from then on.
      await sleep(2600);
      await tools.run("osascript", ["-e", 'tell application "Finder" to activate']);
      const result = await video.done().finally(() => clearInterval(moving));
      const times = timesIn(result.seconds);
      const froze = await frames(file, times).then(() => null, (error) => error.message);
      if (!froze) throw new Error(`The frames at ${times.join(", ")} s all differ, though the picture stood still`);
      const from = /^The frames at ([\d.]+) and [\d.]+ s are the same: the video froze$/.exec(froze)?.[1];
      if (!(Number(from) >= result.seconds - 1.01)) throw new Error(froze);
      return `${result.seconds.toFixed(2)} s: ${froze}`;
    }),
  },
  {
    name: "three recordings at once, for 3 s each, the last started while the others record",
    run: (folder) => allStopped(async () => {
      const start = (n) => {
        const file = path.join(folder, `three-at-once-${n}.mov`);
        fs.rmSync(file, { force: true });
        return recordVideo(file, { seconds: 3 });
      };
      const started = await Promise.allSettled([start(1), start(2), sleep(1500).then(() => start(3))]);
      // Every one ends before the next case, also when one of them failed.
      const ended = await Promise.allSettled(started.map(({ value, reason }) => (value ? value.done() : Promise.reject(reason))));
      const failed = ended.find(({ status }) => status === "rejected");
      if (failed) throw failed.reason;
      const said = [];
      for (const { value: result } of ended) {
        const name = path.basename(result.file);
        if (result.early) throw new Error(`${name} ended early: ${result.early}`);
        if (!near(result.seconds, 3)) throw new Error(`${name} is ${result.seconds} s long`);
        said.push(`${result.seconds.toFixed(2)} s; ${await frames(result.file, timesIn(result.seconds))}`);
      }
      return said.join("; ");
    }),
  },
  {
    name: "cli.js video, capture and video-frame with no file, for 2 s",
    async run() {
      // Into the captures folder, under the time, each saying where; deleted here once checked.
      const made = [];
      try {
        const { ended } = await node([CLI, "video", "--seconds", "2"], "recording ");
        const { code, out, err } = await ended;
        // Where it said it records, deleted below also when it failed.
        const said = err.match(/^recording (.+)$/m);
        if (said) made.push(said[1]);
        if (code !== 0) throw new Error(`cli.js video ended with status ${code}: ${err.trim()}`);
        const video = JSON.parse(out.trim().split("\n").pop()).file;
        if (!made.includes(video)) made.push(video);
        const still = await node([CLI, "capture"]).then(({ ended }) => ended);
        if (still.code !== 0) throw new Error(`cli.js capture ended with status ${still.code}: ${still.err.trim()}`);
        made.push(JSON.parse(still.out).file);
        const frame = await node([CLI, "video-frame", video, "1"]).then(({ ended }) => ended);
        if (frame.code !== 0) throw new Error(`cli.js video-frame ended with status ${frame.code}: ${frame.err.trim()}`);
        made.push(JSON.parse(frame.out).file);
        const elsewhere = made.filter((file) => path.dirname(file) !== CAPTURES || !fs.existsSync(file));
        if (elsewhere.length) throw new Error(`Not in ${CAPTURES}: ${elsewhere.join(", ")}`);
        // Each was written under a hidden name, and given its own once finished.
        const unfinished = made.filter((file) => fs.existsSync(path.join(CAPTURES, ".unfinished", path.basename(file))));
        if (unfinished.length) throw new Error(`Still under a hidden name: ${unfinished.join(", ")}`);
        if (!err.includes(`recording ${video}`)) throw new Error(`cli.js video didn't say where it records: ${err.trim()}`);
        return made.map((file) => path.basename(file)).join(", ");
      } finally {
        made.forEach((file) => {
          fs.rmSync(file, { force: true });
          fs.rmSync(path.join(path.dirname(file), ".unfinished", path.basename(file)), { force: true });
        });
      }
    },
  },
  {
    name: "a plug-in's own window that moves 2 s into its recording",
    run: (folder, live) => allStopped(() => withPluginWindow(live, async (window, plugin) => {
      const file = path.join(folder, "plugin-moved.mov");
      fs.rmSync(file, { force: true });
      const video = await recordVideo(file, { window: window.id, seconds: 20 });
      const recording = Date.now();
      await sleep(2000);
      await plugin.moveTo({ x: window.x + 100, y: window.y + 100 });
      const moved = (Date.now() - recording) / 1000;
      const result = await within(video.done(), 5000, "The recording went on 5 s after its window moved").catch(async (error) => {
        await video.stop().catch(() => {});
        throw error;
      });
      if (result.early !== "The window moved") throw new Error(`The result doesn't say that the window moved: ${JSON.stringify(result)}`);
      if (result.seconds < 2 - TOLERANCE_S || result.seconds > moved + TOLERANCE_S) {
        throw new Error(`The video is ${result.seconds} s long, and the window had moved by ${moved.toFixed(2)} s`);
      }
      return `${result.seconds.toFixed(2)} s, moved by ${moved.toFixed(2)} s, early: ${result.early}; ${await frames(file, [1])}`;
    })),
  },
  {
    name: "a window that changes size 2 s into its recording",
    run: (folder) => allStopped(() => withGreenWindow([], async (id, tell) => {
      const result = await recordWith(await tools.helperBinary(HELPER), folder, "resized.mov", id, 10, async () => {
        await sleep(2000);
        await tell("resize 500 300");
      });
      if (result.early !== "The window changed size") throw new Error(`The result doesn't say that the window changed size: ${JSON.stringify(result)}`);
      if (!near(result.seconds, 2)) throw new Error(`The video is ${result.seconds} s long`);
      return `${result.seconds.toFixed(2)} s, early: ${result.early}`;
    })),
  },
  {
    name: "a window that changes size just before its recording starts",
    run: (folder) => allStopped(() => withGreenWindow([], async (id, tell) => {
      // Held between the list of windows and the look that says where the window is.
      const listed = "watched = (id, display.frame)";
      const helper = await changedHelper(folder, "video-late-look", listed, `${listed}\n        try? await Task.sleep(for: .seconds(4))`);
      const resized = sleep(3000).then(() => tell("resize 500 300"));
      const result = await recordWith(helper, folder, "resized-first.mov", id, 1);
      await resized;
      const { frame, colour } = await meanColour(result.file, 0.5);
      if (Math.abs(frame.w / frame.h - 500 / 300) > 0.01) throw new Error(`The frame is ${frame.w}x${frame.h} pixels, and the window 500x300 points`);
      return `${result.seconds.toFixed(2)} s; ${frame.w}x${frame.h}, mean colour ${colour.join(", ")}`;
    })),
  },
  {
    name: "a window that one look at it misses",
    run: (folder) => allStopped(() => withGreenWindow([], async (id) => {
      const look = "    func look() -> Look {\n";
      const helper = await changedHelper(folder, "video-odd-look", look, `    var looks = 0\n${look}        looks += 1\n        if looks == 10 { return .gone }\n`);
      const result = await recordWith(helper, folder, "odd-look.mov", id, 3);
      if (result.early || !near(result.seconds, 3)) throw new Error(`One look ended the recording: ${JSON.stringify(result)}`);
      return `${result.seconds.toFixed(2)} s`;
    })),
  },
  {
    name: "a window with a child window over its left half, which is recorded with it",
    run: (folder) => allStopped(() => withGreenWindow(["--child"], async (id) => {
      const result = await recordWith(await tools.helperBinary(HELPER), folder, "child.mov", id, 1);
      const { colour } = await meanColour(result.file, 0.5);
      // Half red, half green, where the window alone is green.
      if (!(colour[0] > 140 && colour[1] > 100)) throw new Error(`The frame isn't half red: its mean colour is ${colour.join(", ")}`);
      return `${result.seconds.toFixed(2)} s; mean colour ${colour.join(", ")}`;
    })),
  },
  {
    name: "a window that closes 2 s into its recording",
    run: (folder) => allStopped(() => recordClosingWindow(folder, "closed.mov")),
  },
  {
    name: "a window that closes 2 s into its recording, which is stopped as it closes",
    run: (folder) => allStopped(() => recordClosingWindow(folder, "closed-stopped.mov", { stopped: true })),
  },
  {
    name: "a run killed 3 s into its recording",
    async run(folder) {
      const file = path.join(folder, "killed.mov");
      fs.rmSync(file, { force: true });
      const { child, exited } = await node(["-e", `require(${JSON.stringify(VIDEO)}).recordVideo(${JSON.stringify(file)})
        .then((video) => { console.log("recording " + video.pid); setInterval(() => {}, 1000); })`], "recording ");
      await sleep(3000);
      child.kill("SIGKILL");
      // Not once its output closes, because the helper holds its stderr until it ends.
      const helper = Number((await exited).out.match(/recording (\d+)/)[1]);
      // The helper finishes the file once it sees the run gone, and ends; one that doesn't is
      // stopped here, so it doesn't record on for 10 minutes.
      await retry(async () => {
        try {
          process.kill(helper, 0);
        } catch {
          return;
        }
        throw new Error(`The helper (process ${helper}) was still recording 15 s after its run was killed`);
      }, 15000).catch((error) => {
        process.kill(helper, "SIGINT");
        throw error;
      });
      // Killed 3 s after it said it recorded, so the video holds those 3 s.
      const { seconds } = await videoFrame(file, 1, path.join(folder, "killed-1s.png"));
      if (!near(seconds, 3)) throw new Error(`The video is ${seconds} s long`);
      return `${seconds.toFixed(2)} s; ${await frames(file, timesIn(seconds))}`;
    },
  },
];

async function main() {
  const out = process.argv.indexOf("--out");
  const keep = out !== -1;
  if (keep && !process.argv[out + 1]) throw new Error("usage: video-record.js [--out <folder>]");
  const folder = keep ? path.resolve(process.argv[out + 1]) : mac.tempFolder("video-record-");
  fs.mkdirSync(folder, { recursive: true });
  const live = await connect({ timeout: 5000 });
  let failed = 0;
  try {
    live.send("/live/song/start_playing");
    await live.sync();
    for (const c of CASES) {
      const started = Date.now();
      try {
        const said = await c.run(folder, live);
        console.log(`PASS ${c.name} (${((Date.now() - started) / 1000).toFixed(1)} s): ${said}`);
      } catch (error) {
        failed++;
        console.log(`FAIL ${c.name} (${((Date.now() - started) / 1000).toFixed(1)} s): ${error.message}`);
      }
    }
  } finally {
    try {
      live.send("/live/song/stop_playing");
      await live.sync();
    } finally {
      live.close();
      if (keep) console.log(`videos and frames in ${folder}`);
      else fs.rmSync(folder, { recursive: true, force: true });
    }
  }
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
