"use strict";

// Records a video of Live (ADR-0016): its main window by default, another of its windows by
// id, or the whole main display, for proof of something that changes over time. A fixed
// state needs a still (`captureWindow` in device-ui.js).
//
//   const video = await recordVideo("/path/to/video.mov");   // resolves once it records
//   ...                                                    // what the video should show
//   await video.stop();                                    // { file, seconds, bytes }
//
//   const video = await recordVideo(file, { seconds: 5 });   // or { window: id }, { screen: true }
//   await video.done();                                    // when the 5 s are up
//
//   await videoFrame(file, 2.5, "/path/to/frame.png");     // what the video shows at 2.5 s
//
// The recording stops after `seconds` (10 minutes if not given), on stop(), or when this
// process ends, however it ends. The helper then finishes the file. A run that doesn't wait
// for the recording can exit while it goes on.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const mac = require("./macos.js");
const tools = require("./tools.js");
const captures = require("./captures.js");
const { whenSaid } = require("./ready.js");
const { liveMainWindow, liveWindows } = require("./device-ui.js");

class VideoError extends Error {}

const HELPER_SOURCE = path.join(__dirname, "video.swift");
// Longest recording when no length is given.
const MAX_SECONDS = 600;
// The helper said "recording" 0.3 to 0.5 s after it started, measured; a first build takes
// longer, but comes before this wait.
const STARTED_MS = 15000;
// macOS 15 is Darwin 24.
const FIRST_DARWIN = 24;

const USAGE = "usage: cli.js video [<file.mov>] [--seconds <n>] [--window <id> | --screen] [-- <command...>]";
const FRAME_USAGE = "usage: cli.js video-frame <file.mov> <seconds> [<file.png>]";

const machine = {
  startedMs: STARTED_MS,
  shownMs: 3000,
  captures: captures.CAPTURES,
  release: () => os.release(),
  wake: () => mac.wakeDisplay(),
  mainWindow: () => liveMainWindow(),
  windows: () => liveWindows(),
  show: (binary, id) => (id === undefined ? showLive() : tools.run(binary, ["show", String(id)])),
  binary: () => tools.helperBinary(HELPER_SOURCE),
  frontmost: () => mac.frontmostApp(),
  spawn,
  run: (binary, args) => tools.run(binary, args),
  say: (text) => console.error(text),
};

// Shows Live's main window: the largest of its minimised windows, if any (macOS gives a minimised
// window the subrole of a dialog, so the size tells it), and Live brought to the front, which
// shows it again after it was hidden.
async function showLive() {
  await mac.osascript(`tell application "System Events" to tell process "Live"
set {main, most} to {missing value, 0}
repeat with w in windows
if value of attribute "AXMinimized" of w is true then
set {wide, high} to size of w
if wide * high > most then set {main, most} to {contents of w, wide * high}
end if
end repeat
if main is not missing value then set value of attribute "AXMinimized" of main to false
end tell`);
  await mac.activate();
}

// Finds the window to record, Live's main one or the one with `id`. One that isn't on screen is shown
// first, if Live has it, and looked for again for up to 3 s. Resolves with { id, shown }, whether it
// had to be shown.
async function findWindow(id, binary, system) {
  const none = id === undefined ? "Live has no window on screen" : `Live has no window ${id} on screen`;
  const look = async () => {
    if (id !== undefined) return (await system.windows()).find((w) => w.id === id);
    return system.mainWindow().catch((error) => {
      if (!/no window on screen/.test(error.message)) throw error;
    });
  };
  const found = await look();
  if (found) return { id: found.id, shown: false };
  await system.show(binary, id).catch((error) => {
    if (/Live has no window/.test(error.message)) throw new VideoError(none);
    throw new VideoError(`${none}, and it couldn't be shown: ${error.message}. Showing a minimised one needs Accessibility for the terminal app`, { cause: error });
  });
  for (const until = Date.now() + system.shownMs; ;) {
    const now = await look();
    if (now) return { id: now.id, shown: true };
    if (Date.now() >= until) throw new VideoError(none);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

// Refuses a Mac before macOS 15, the oldest that the helper was written for.
function requireMacOS15(system) {
  const darwin = Number(system.release().split(".")[0]);
  if (!(darwin >= FIRST_DARWIN)) throw new VideoError(`Recording a video or reading its frames needs macOS 15 or later; this Mac runs Darwin ${system.release()}`);
}

// The arguments of `cli.js video`, after the command's name.
function parseVideoArgs(argv) {
  const dash = argv.indexOf("--");
  const own = dash === -1 ? argv : argv.slice(0, dash);
  const command = dash === -1 ? [] : argv.slice(dash + 1);
  const options = { file: undefined, seconds: undefined, window: undefined, screen: false, command };
  const refuse = () => { throw new VideoError(USAGE); };
  for (let i = 0; i < own.length; i++) {
    const word = own[i];
    if (word === "--screen") options.screen = true;
    else if (word === "--seconds") {
      options.seconds = Number(own[++i]);
      if (!(options.seconds > 0 && options.seconds < Infinity)) refuse();
    } else if (word === "--window") {
      options.window = Number(own[++i]);
      if (!Number.isInteger(options.window)) refuse();
    } else if (word.startsWith("--") || options.file !== undefined) refuse();
    else options.file = word;
  }
  if (options.file !== undefined && path.extname(options.file) !== ".mov") refuse();
  if (options.screen && options.window !== undefined) refuse();
  if (dash !== -1 && command.length === 0) refuse();
  return options;
}

// Starts recording to `file` (a .mov; its folder is made, a file there replaced), or with no
// `file` to a new one in the captures folder (captures.js), and resolves
// once the helper says it records, with { file, pid, stop(), done() }: `pid` is the helper's,
// stop() ends the recording now, done() waits for it to end by itself, and both resolve with
// { file, seconds, bytes }, the video's length and size, with `early`, the reason, when it
// ended before it was stopped (its window closed), and `window`, what was done to the window so
// that its picture stayed right (video.swift), or reject with the helper's reason.
async function recordVideo(file, { window, screen = false, seconds = MAX_SECONDS } = {}, system = machine) {
  requireMacOS15(system);
  if (screen && window !== undefined) throw new VideoError("Record a window or the screen, not both");
  if (file !== undefined && path.extname(file) !== ".mov") throw new VideoError(`A video is saved as a .mov, not ${path.basename(file)}`);
  if (!(seconds > 0 && seconds < Infinity)) throw new VideoError(`A recording lasts a finite number of seconds above 0, not ${seconds}`);
  // Built first, because a first build can take most of a minute, long enough for the display
  // to sleep again, and a recording started with it asleep makes no file.
  const binary = await system.binary();
  // Waking waits for System Events to name the frontmost app, and gives up the same way whether
  // the display stayed asleep or System Events refused the terminal app. Asked again, it says
  // which.
  await system.wake().catch(async (error) => {
    const refused = await system.frontmost().then(() => null, (e) => (/-1743|Not authorized to send Apple events/.test(e.message) ? e : null));
    if (refused) {
      throw new VideoError(`The display couldn't be woken for the recording: System Events refused the terminal app (${refused.message}). `
        + "Allow it under System Settings > Privacy & Security > Automation", { cause: error });
    }
    throw new VideoError(`The display couldn't be woken for the recording: ${error.message}`, { cause: error });
  });
  let target = ["screen"];
  let shown = false;
  if (!screen) {
    const found = await findWindow(window, binary, system);
    shown = found.shown;
    target = ["window", String(found.id)];
  }
  if (file !== undefined) {
    file = path.resolve(file);
  }
  // In the captures folder it is written under a hidden name, which the helper renames to `file`
  // once it is finished, however the recording ends (captures.js).
  const capture = captures.startCapture(file, { name: screen ? "live-screen" : "live-window", ext: ".mov", root: system.captures });
  file = capture.file;
  fs.rmSync(file, { force: true });
  const moves = capture.writing !== file;
  // A process group of its own. Ctrl-C in a terminal signals the run's whole group, and the
  // recording must end when the run says, after a command it wraps has ended. The run's stderr
  // goes as fd 3, which the helper watches. Over ssh, a session that ends closes it.
  const child = system.spawn(binary, ["record", capture.writing, ...target, String(seconds), ...(moves ? ["then", file] : [])],
    // The helper counts the times the window is brought back, this one too.
    { stdio: ["ignore", "pipe", "pipe", 2], detached: true, ...(shown ? { env: { ...process.env, VIDEO_RECORDER_SHOWN_FIRST: "1" } } : {}) });
  let [said, complained] = ["", ""];
  child.stdout.on("data", (data) => { said += data; });
  child.stderr.on("data", (data) => { complained += data; });
  const reason = () => complained.trim().split("\n").pop();

  // Settles when the helper has ended: with its last line, the file's length and size.
  const ended = new Promise((resolve, reject) => {
    // A video that fails is left where it was being written, in a folder that is then not empty.
    const failed = (message) => {
      capture.removeFolders();
      reject(new VideoError(message));
    };
    child.on("error", (error) => failed(`The video helper couldn't run: ${error.message}`));
    child.on("close", (code, signal) => {
      const last = said.trim().split("\n").pop();
      if (code === 0 && last.startsWith("{")) {
        capture.finished();
        resolve({ file, ...JSON.parse(last) });
      } else failed(reason() || `The video helper ended with ${signal ?? `status ${code}`}`);
    });
  });
  // Nothing may be waiting for it yet.
  ended.catch(() => {});

  const recording = whenSaid(child, /^recording$/m, { ms: system.startedMs, late: `The video helper didn't start recording within ${system.startedMs} ms` })
    .catch((error) => { throw new VideoError(error.message); });
  await Promise.race([recording, ended.then(() => { throw new VideoError("The video helper ended before it recorded"); })]);

  // The run may exit while the helper records; the helper then finishes the file itself. A
  // caller that waits for the recording holds the run until it ends.
  const handles = [child, child.stdout, child.stderr];
  handles.forEach((h) => h.unref());
  const wait = () => {
    handles.forEach((h) => h.ref());
    return ended;
  };
  return {
    file,
    pid: child.pid,
    stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGINT");
      return wait();
    },
    done: wait,
  };
}

// `cli.js video`: says "recording <file>" on stderr once it records, then records until
// `command` ends, if one is given (its exit status is returned as `status`), or until the
// length given, Ctrl-C or SIGTERM. The command runs in a process
// group of its own, with no input. Each Ctrl-C, SIGTERM, SIGHUP or SIGQUIT the run gets reaches
// that whole group once, from here, as a terminal's would, and the recording goes on until the
// command has ended. What the command leaves running in its group is sent SIGTERM as the
// command ends, or as the run exits first, on its own or on an uncaught error; a run ended by
// a signal it doesn't handle (SIGKILL, SIGUSR2, an abort) leaves it running. A recording that
// fails as it stops is reported as `error`, with the command's status still returned.
async function runVideoCommand({ file, seconds, window, screen, command = [] }, system = machine) {
  const video = await recordVideo(file, { seconds, window, screen }, system);
  // Until this line, what happens isn't in the video.
  system.say(`recording ${video.file}`);
  if (command.length === 0) {
    const stop = () => video.stop().catch(() => {});
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      return await video.done();
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  }
  let child;
  // Once the command has ended, its group is signalled no more, since with nothing left in it,
  // its number is free for another process's group.
  let ended = false;
  // The command leads its group, and the signal goes to the whole group, since a shell or a
  // runner it starts has processes of its own.
  const pass = (signal) => {
    try {
      if (child?.pid && !ended) process.kill(-child.pid, signal);
    } catch {}
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"];
  signals.forEach((signal) => process.on(signal, pass));
  // What is left in the command's group is ended as the command ends, while the group still
  // holds its number, or with this run, whichever comes first.
  const end = () => {
    pass("SIGTERM");
    ended = true;
  };
  process.on("exit", end);
  try {
    const status = await new Promise((resolve) => {
      child = spawn(command[0], command.slice(1), { stdio: ["ignore", "inherit", "inherit"], detached: true });
      child.on("error", (error) => {
        console.error(`${command[0]} couldn't run: ${error.message}`);
        resolve(127);
      });
      child.on("exit", end);
      child.on("close", (code, signal) => resolve(code ?? 128 + os.constants.signals[signal]));
    });
    // The command's status is the run's result. A recording that fails as it stops (its
    // window closed, say) doesn't replace it.
    try {
      return { ...(await video.stop()), status };
    } catch (error) {
      system.say(error.message);
      return { file: video.file, status, error: error.message };
    }
  } finally {
    signals.forEach((signal) => process.off(signal, pass));
    process.off("exit", end);
  }
}

// The arguments of `cli.js video-frame`, after the command's name.
function parseFrameArgs(argv) {
  const [file, at, png] = [argv[0], Number(argv[1]), argv[2]];
  if (![2, 3].includes(argv.length) || path.extname(file) !== ".mov" || argv[1] === "" || !(at >= 0)
    || (png !== undefined && path.extname(png) !== ".png")) throw new VideoError(FRAME_USAGE);
  return { file, at, png };
}

// Saves the frame `file` shows at `at` seconds as the PNG `png` (its folder is made), or with no
// `png` in the captures folder, named by the time, the video's name and `at` (captures.js), and
// resolves with { file: png, at, w, h, seconds }: the time of that frame, its size in pixels,
// and the video's length. For an agent to see what a video shows, as it can't watch one.
async function videoFrame(file, at, png, system = machine) {
  requireMacOS15(system);
  if (!fs.existsSync(file)) throw new VideoError(`No video at ${file}`);
  const binary = await system.binary();
  const save = async (to) => {
    const args = ["frame", path.resolve(file), String(at), to];
    const said = await system.run(binary, args).catch((error) => {
      // The helper's reason, without the command line run() puts before it.
      throw new VideoError(error.stderr?.trim() || error.message, { cause: error });
    });
    return JSON.parse(said);
  };
  if (png !== undefined) {
    png = path.resolve(png);
  }
  const saved = await captures.saveCapture(png, { name: `${path.basename(file, ".mov")}-${at}s`, ext: ".png", root: system.captures }, save);
  return { file: saved.file, ...saved.value };
}

module.exports = { VideoError, parseVideoArgs, recordVideo, runVideoCommand, parseFrameArgs, videoFrame, MAX_SECONDS };
