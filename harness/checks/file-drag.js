#!/usr/bin/env node
"use strict";

// Checks device-ui.swift's file drag (ADR-0025) with real mouse events and no Live, between two
// windows of its own (checks/file-drag-windows.swift): a source that starts the system's drag
// session with a file on its first drag event, as a plug-in's editor that offers a file does,
// and a target that takes files. Each case runs the helper's drag-file from the source to the
// target, with a click token as a run's helpers have (ADR-0012), and compares the helper's exit
// status and error with what the windows report. drag-file-editor, which takes a plug-in's
// window and a clip slot of Live's, runs the same gesture; editor-guards.js runs its refusals
// in Live.
//
// The cases:
//   - The drag drops the file on the target, and the session has ended, its window gone,
//     before the helper returns.
//   - A drop point where the target isn't the topmost window is refused, posting nothing.
//   - A source that starts no session gets its button back, nothing is dropped, and the helper
//     exits 1, saying that the control started no file drag.
//   - Stop once the session has started cancels it with Escape: nothing is dropped, the
//     session ends with no operation before the helper returns, and the helper exits 3, saying
//     so. Again with Control, Option and Command held down from the session's start, as a
//     person who has just pressed harness-computer-use's stop key may hold them; no modifier
//     is left held after it. Again with Stop once the pointer is over the target, which takes
//     the file.
//   - SIGTERM once the session has started cancels it the same way, and the helper then dies
//     by SIGTERM.
//   - Stop at the source's first drag event, from a source that starts its session 450 ms
//     later, as a slow host may, and takes files itself: the helper waits for the session and
//     cancels it with Escape, so nothing is dropped where the first move left the pointer, and
//     exits 3, saying so.
//   - Stop at the press of a source that starts its session on mouse-down and takes files
//     itself, so before the helper's first drag event: the helper cancels the session with
//     Escape, nothing is dropped on the source, where the pointer is, and the helper exits 3,
//     saying so. Again with SIGTERM, by which it then dies.
//   - Stop at the press of a source that starts its session at its first drag event: no drag
//     event is posted, no session starts, and the button comes up within 1.5 s, the helper
//     having waited for a session; it exits 3, saying that it released the button.
//   - Stop 150 ms after the drop, on a target that refuses it, so the session's window stays on
//     screen while the image slides back: the helper ends at once, before the window has gone,
//     and exits 4, saying the drag had happened. Again with SIGTERM, by which it then dies.
//
// Modifier keys held as the check starts, as a run killed while it held them leaves them for
// every app, are named and then let go of, before the first case (checks/press-key.swift).
//
// It takes the pointer, so it refuses, posting nothing, anywhere but on the click host
// ("clickHost" in harness/local.json). It brings its windows' app to the front. Exits 1 on
// failure.
//
//   node harness/checks/file-drag.js

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { spawn } = require("node:child_process");
const tools = require("../tools.js");
const mac = require("../macos.js");
const { hostname, readClickHost } = require("../device-ui.js");

const HARNESS = path.join(__dirname, "..");
// How long the windows have to report an event after the helper has ended.
const EVENT_WAIT_MS = 500;
// How long the windows have to show.
const SHOW_WAIT_MS = 10000;
// How long after its press the helper posts its first drag event (device-ui.swift).
const FIRST_DRAG_MS = 70;
// How long the button may stay down when the run is stopped at the press of a source that
// starts no session there: the 1 s the helper waits for a session (device-ui.swift), and the
// time its events take to reach the source.
const NO_SESSION_UP_MS = 1500;

// The click token every helper here is given, and the file dragged, in a folder of their own.
const FOLDER = fs.mkdtempSync(path.join(os.tmpdir(), "file-drag-"));
const TOKEN = path.join(FOLDER, "token");
const FILE = path.join(FOLDER, "drop.wav");
process.on("exit", () => fs.rmSync(FOLDER, { recursive: true, force: true }));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Starts the windows and resolves once they are on screen: { source, target, pid, front,
// events, on, end }. `events()` is what they reported so far; `on(type, act)` calls `act` at the
// first event of that type; `end` stops them.
async function showWindows(binary, options = []) {
  const child = spawn(binary, [FILE, ...options], { stdio: ["ignore", "pipe", "inherit"] });
  const events = [];
  const waiting = new Map();
  const ended = new Promise((resolve) => child.on("close", resolve));
  const first = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`The windows didn't show within ${SHOW_WAIT_MS} ms`)), SHOW_WAIT_MS);
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      const said = JSON.parse(line);
      if ("source" in said) {
        clearTimeout(timer);
        resolve(said);
        return;
      }
      events.push(said);
      const act = waiting.get(said.type);
      if (act) {
        waiting.delete(said.type);
        act(said);
      }
    });
    child.on("error", reject);
    ended.then(() => reject(new Error("The windows ended before they showed")));
  });
  return {
    ...first,
    events: () => [...events],
    on: (type, act) => waiting.set(type, act),
    async end() {
      child.kill();
      await ended;
    },
  };
}

// Runs the helper with the click token in its environment, as a run does, and resolves with
// how it ended: { status, stderr, endedAt }, the status being the signal that ended it, if one
// did. `started(child)` is called once it runs.
function runHelper(binary, args, started = () => {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args.map(String), { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, HARNESS_COMPUTER_USE_TOKEN: TOKEN } });
    let stderr = "";
    child.stderr.on("data", (data) => { stderr += data; });
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ status: signal ?? code, stderr: stderr.trim(), endedAt: Date.now() }));
    started(child);
  });
}

const centre = (rect) => [Math.round(rect.x + rect.w / 2), Math.round(rect.y + rect.h / 2)];

// The modifier keys the system reads as held now, by name.
const HELD_MODIFIERS = `ObjC.import("AppKit");
const flags = $.NSEvent.modifierFlags;
[["shift", 0x20000], ["control", 0x40000], ["option", 0x80000], ["command", 0x100000]]
  .filter(([, mask]) => flags & mask).map(([name]) => name).join(",")`;
async function heldModifiers() {
  return (await tools.run("osascript", ["-l", "JavaScript", "-e", HELD_MODIFIERS])).trim().split(",").filter(Boolean);
}

// A key no app answers, which press-key is given where only the modifiers count.
const F13 = 105;

const of = (events, type) => events.filter((e) => e.type === type);

// When the session's window went for good: its last "gone", if no "shown" follows it. The
// window server leaves the window out for a moment as a session starts to slide its image back
// (live-notes.md), so the first "gone" may not be the last.
function wentAt(events) {
  const last = events.findLast((e) => e.type === "shown" || e.type === "gone");
  return last?.type === "gone" ? last.at : undefined;
}

// What differs, for a session that must have ended with no drop before the helper returned.
function cancelled(events, endedAt) {
  const ended = of(events, "ended");
  const went = wentAt(events);
  return [
    of(events, "drop").length && `the file was dropped: ${JSON.stringify(of(events, "drop"))}`,
    !of(events, "session").length && "the source started no session",
    ended.length !== 1 ? `the session ended ${ended.length} times` : ended[0].operation !== 0 && `the session ended with operation ${ended[0].operation}, not none`,
    went === undefined ? "the session's window never went" : went > endedAt && `the session's window went ${Math.round(went - endedAt)} ms after the helper had ended`,
  ].filter(Boolean);
}

const CASES = [
  {
    name: "the drag drops the file on the target, and the session's window has gone before the helper returns",
    async failures(binaries, windows) {
      const result = await runHelper(binaries.helper, ["drag-file", windows.source.window, ...centre(windows.source), windows.target.window, ...centre(windows.target)]);
      await sleep(EVENT_WAIT_MS);
      const events = windows.events();
      const drops = of(events, "drop");
      const ended = of(events, "ended");
      const went = wentAt(events);
      return [
        result.status !== 0 && `the helper exited ${result.status}: ${result.stderr}`,
        (drops.length !== 1 || fs.realpathSync(drops[0].path) !== fs.realpathSync(FILE)) && `the target got ${JSON.stringify(drops)}, not one drop of ${FILE}`,
        (ended.length !== 1 || ended[0].operation === 0) && `the session ended ${JSON.stringify(ended)}, not once with an operation`,
        went === undefined ? "the session's window never went" : went > result.endedAt && `the session's window went ${Math.round(went - result.endedAt)} ms after the helper had ended`,
      ].filter(Boolean);
    },
  },
  {
    name: "a drop point where the target isn't the topmost window is refused, posting nothing",
    async failures(binaries, windows) {
      // A point of the source's, given as the target's.
      const [x, y] = centre(windows.source);
      const result = await runHelper(binaries.helper, ["drag-file", windows.source.window, x, y, windows.target.window, x + 20, y]);
      await sleep(EVENT_WAIT_MS);
      const events = windows.events();
      return [
        result.status !== 1 && `the helper exited ${result.status}, not 1: ${result.stderr}`,
        !/The window at the point is/.test(result.stderr) && `its error doesn't name the window at the point: ${result.stderr}`,
        events.length && `the windows got ${JSON.stringify(events.map((e) => e.type))}`,
      ].filter(Boolean);
    },
  },
  {
    name: "a source that starts no session gets its button back, nothing is dropped, and the helper exits 1 saying the control started no file drag",
    options: ["--no-session"],
    async failures(binaries, windows) {
      const result = await runHelper(binaries.helper, ["drag-file", windows.source.window, ...centre(windows.source), windows.target.window, ...centre(windows.target)]);
      await sleep(EVENT_WAIT_MS);
      const types = windows.events().map((e) => e.type);
      return [
        result.status !== 1 && `the helper exited ${result.status}, not 1: ${result.stderr}`,
        !/started no file drag/.test(result.stderr) && `its error doesn't say the control started no file drag: ${result.stderr}`,
        types.join() !== "down,drag,up" && `the source got ${types.join(", ")}, not down, drag, up`,
      ].filter(Boolean);
    },
  },
  ...[["session", []], ["session", ["--hold-modifiers"]], ["entered", []]].map(([at, options]) => ({
    name: `Stop ${at === "session" ? "once the session has started" : "with the pointer over the target"} cancels it with Escape`
      + `${options.length ? ", with Control, Option and Command held" : ""}: nothing is dropped, `
      + "the session ends with no operation before the helper returns, and the helper exits 3 saying so",
    options,
    async failures(binaries, windows) {
      windows.on(at, () => fs.rmSync(TOKEN, { force: true }));
      const result = await runHelper(binaries.helper, ["drag-file", windows.source.window, ...centre(windows.source), windows.target.window, ...centre(windows.target)]);
      await sleep(EVENT_WAIT_MS);
      const events = windows.events();
      return [
        result.status !== 3 && `the helper exited ${result.status}, not 3: ${result.stderr}`,
        !/stopped from its pill.*cancelling the file drag with Escape: nothing was dropped/.test(result.stderr) && `its error doesn't say Stop cancelled the drag: ${result.stderr}`,
        options.length && !events.some((e) => e.held) && "the windows didn't hold the modifiers",
        ...cancelled(events, result.endedAt),
      ].filter(Boolean);
    },
  })),
  {
    name: "Stop at the first drag event of a source that starts its session 450 ms later waits for the session and cancels it with Escape: "
      + "nothing is dropped where the first move left the pointer, and the helper exits 3 saying so",
    options: ["--session-late", "450"],
    async failures(binaries, windows) {
      windows.on("drag", () => fs.rmSync(TOKEN, { force: true }));
      const result = await runHelper(binaries.helper, ["drag-file", windows.source.window, ...centre(windows.source), windows.target.window, ...centre(windows.target)]);
      await sleep(EVENT_WAIT_MS);
      return [
        result.status !== 3 && `the helper exited ${result.status}, not 3: ${result.stderr}`,
        !/stopped from its pill.*cancelling the file drag with Escape: nothing was dropped/.test(result.stderr) && `its error doesn't say Stop cancelled the drag: ${result.stderr}`,
        ...cancelled(windows.events(), result.endedAt),
      ].filter(Boolean);
    },
  },
  // The helper posts its first drag event FIRST_DRAG_MS after the press, and the source stops
  // the run or signals the helper at its mouse-down, saying how long after the press was posted.
  // A case where that took as long as the helper's wait hasn't shown that either came before
  // the first drag event. The source gets no drag event to tell by: once its session has
  // ended, cancelled, the system sends it one of its own.
  ...[["Stop", ["--stop-at-down", TOKEN]], ["SIGTERM", ["--signal-at-down"]]].map(([how, option]) => ({
    name: `${how} at the press of a source that starts its session on mouse-down, before the helper's first drag event, cancels it with Escape: `
      + `nothing is dropped on the source, where the pointer is, and the helper ${how === "Stop" ? "exits 3 saying so" : "dies by SIGTERM"}`,
    options: ["--session-at-down", ...option],
    async failures(binaries, windows) {
      const result = await runHelper(binaries.helper, ["drag-file", windows.source.window, ...centre(windows.source), windows.target.window, ...centre(windows.target)]);
      await sleep(EVENT_WAIT_MS);
      const events = windows.events();
      const came = of(events, how === "Stop" ? "stopped" : "signalled")[0];
      return [
        how === "Stop" && result.status !== 3 && `the helper exited ${result.status}, not 3: ${result.stderr}`,
        how === "Stop" && !/stopped from its pill.*cancelling the file drag with Escape: nothing was dropped/.test(result.stderr) && `its error doesn't say Stop cancelled the drag: ${result.stderr}`,
        how === "SIGTERM" && result.status !== "SIGTERM" && `the helper ended ${result.status}, not by SIGTERM: ${result.stderr}`,
        how === "SIGTERM" && !/cancelling the file drag with Escape: nothing was dropped/.test(result.stderr) && `its error doesn't say the drag was cancelled: ${result.stderr}`,
        !(came?.after < FIRST_DRAG_MS)
          && `not shown that ${how} came before the first drag event: it came ${came ? Math.round(came.after) : "?"} ms after the press was posted, not under ${FIRST_DRAG_MS}`,
        ...cancelled(events, result.endedAt),
      ].filter(Boolean);
    },
  })),
  {
    name: "Stop at the press of a source that starts its session at its first drag event: no drag event is posted, no session starts, "
      + `the button comes up within ${NO_SESSION_UP_MS} ms, and the helper exits 3 saying that it released the button`,
    options: ["--stop-at-down", TOKEN],
    async failures(binaries, windows) {
      const result = await runHelper(binaries.helper, ["drag-file", windows.source.window, ...centre(windows.source), windows.target.window, ...centre(windows.target)]);
      await sleep(EVENT_WAIT_MS);
      const events = windows.events();
      const types = events.map((e) => e.type);
      const down = types.join() === "down,stopped,up" ? events[2].at - events[0].at : undefined;
      return [
        result.status !== 3 && `the helper exited ${result.status}, not 3: ${result.stderr}`,
        !/stopped from its pill.*the helper released the button at [\d.]+, [\d.]+$/.test(result.stderr) && `its error doesn't say Stop released the button, and no more: ${result.stderr}`,
        types.join() !== "down,stopped,up" && `the source got ${types.join(", ")}, not down, stopped, up`,
        down > NO_SESSION_UP_MS && `the button was down ${Math.round(down)} ms, over ${NO_SESSION_UP_MS}`,
      ].filter(Boolean);
    },
  },
  ...["Stop", "SIGTERM"].map((how) => ({
    name: `${how} 150 ms after a drop the target refuses, while the session's window stays on screen, ends the helper at once, `
      + (how === "Stop" ? "exiting 4 saying the drag had happened" : "by SIGTERM"),
    options: ["--drop-refused"],
    async failures(binaries, windows) {
      let helper;
      windows.on("drop", () => setTimeout(() => (how === "Stop" ? fs.rmSync(TOKEN, { force: true }) : helper.kill("SIGTERM")), 150));
      const result = await runHelper(binaries.helper, ["drag-file", windows.source.window, ...centre(windows.source), windows.target.window, ...centre(windows.target)], (child) => { helper = child; });
      await sleep(2 * EVENT_WAIT_MS);
      const events = windows.events();
      const drops = of(events, "drop");
      const went = wentAt(events);
      return [
        how === "Stop" && result.status !== 4 && `the helper exited ${result.status}, not 4: ${result.stderr}`,
        how === "Stop" && !/stopped from its pill.*the file drag had happened/.test(result.stderr) && `its error doesn't say the drag had happened: ${result.stderr}`,
        how === "SIGTERM" && result.status !== "SIGTERM" && `the helper ended ${result.status}, not by SIGTERM: ${result.stderr}`,
        drops.length !== 1 && `the target got ${drops.length} drops, not 1`,
        went === undefined ? "the session's window never went"
          : went < result.endedAt && `the helper ended ${Math.round(result.endedAt - went)} ms after the session's window had gone, not at once`
            + ` (the drop was ${drops.length ? Math.round(went - drops[0].at) : "?"} ms before the window went)`,
      ].filter(Boolean);
    },
  })),
  {
    name: "SIGTERM once the session has started cancels it with Escape: nothing is dropped, the session ends with no operation, and the helper dies by SIGTERM",
    async failures(binaries, windows) {
      let helper;
      windows.on("session", () => helper.kill("SIGTERM"));
      const result = await runHelper(binaries.helper, ["drag-file", windows.source.window, ...centre(windows.source), windows.target.window, ...centre(windows.target)], (child) => { helper = child; });
      await sleep(EVENT_WAIT_MS);
      return [
        result.status !== "SIGTERM" && `the helper ended ${result.status}, not by SIGTERM: ${result.stderr}`,
        !/cancelling the file drag with Escape: nothing was dropped/.test(result.stderr) && `its error doesn't say the drag was cancelled: ${result.stderr}`,
        ...cancelled(windows.events(), result.endedAt),
      ].filter(Boolean);
    },
  },
];

async function main() {
  if (hostname() !== readClickHost()) {
    throw new Error(`file-drag.js posts real mouse events, so it runs only on the click host ("clickHost" in harness/local.json), which ${hostname()} isn't. Nothing posted`);
  }
  fs.writeFileSync(FILE, Buffer.alloc(1000));
  const binaries = {
    helper: await tools.helperBinary(path.join(HARNESS, "device-ui.swift")),
    windows: await tools.helperBinary(path.join(HARNESS, "checks", "file-drag-windows.swift")),
    key: await tools.helperBinary(path.join(HARNESS, "checks", "press-key.swift")),
  };
  // The helper refuses while the display sleeps, since the session reports the screen locked.
  const display = await mac.keepDisplayOn();
  const report = (name, failed) => {
    console.log(failed.length ? `FAIL: ${name}: ${failed.join("; ")}` : `PASS: ${name}`);
    if (failed.length) process.exitCode = 1;
  };
  try {
    // A run killed while it held modifiers leaves them held for every app (live-notes.md), and
    // every case here would find them held.
    const heldAtStart = await heldModifiers();
    if (heldAtStart.length) {
      // The release is posted for every app, so the keys are named before it.
      console.log(`letting go of the modifier keys held as the check starts: ${heldAtStart.join(", ")}`);
      await tools.run(binaries.key, [F13, ...heldAtStart, "--release"]);
      const still = await heldModifiers();
      report(`the modifier keys held as the check started (${heldAtStart.join(", ")}) are let go of before its first case`,
        still.length ? [`still held after their release was posted: ${still.join(", ")}`] : []);
    }
    for (const test of CASES) {
      fs.writeFileSync(TOKEN, "");
      const windows = await showWindows(binaries.windows, test.options);
      let failed;
      try {
        failed = windows.front ? await test.failures(binaries, windows) : ["the windows' app didn't come to the front"];
      } finally {
        await windows.end();
      }
      const held = await heldModifiers();
      report(test.name, [...failed, held.length && `modifier keys were left held: ${held.join(", ")}`].filter(Boolean));
    }
  } finally {
    display.stop();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
