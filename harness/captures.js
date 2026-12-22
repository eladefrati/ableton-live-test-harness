#!/usr/bin/env node
"use strict";

// Where the harness saves a still, a video or a frame given no path (ADR-0016): a folder of its
// own in the system temp folder. Not in the harness's temp folder (HARNESS_TEMP in macos.js),
// which relaunch.js and quit.js empty. A capture is proof to show once, not part of a
// project, so no project keeps a folder for it. macOS doesn't clear this folder of files left
// unused (measured on macOS 26: files more than 3 days old outlived its daily clean-up), so
// each capture saved here deletes, once it is saved, the captures older than KEEP_DAYS. A path
// the caller gives outside this folder is used as given, and nothing here deletes it.
//
// A capture is written here under a hidden name, `.unfinished/<name>`, and moved to its own
// once it is finished, whether it was given no path or a path here (startCapture), so a file in
// the folder itself is whole, and remote.sh may bring it back.
// A video's helper moves it, so a run that ends while it records still leaves a finished video.
// A hidden folder rather than a hidden file name, because screencapture refuses to write a file
// whose name starts with a dot, saying so but exiting 0 (macOS 26).
//
//   node harness/captures.js finished    the folder, then the name of each finished capture in
//                                        it, one a line (for remote.sh)

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const CAPTURES = path.join(os.tmpdir(), "ableton-harness-captures");
const KEEP_DAYS = 7;
const UNFINISHED = ".unfinished";

const two = (n, width = 2) => String(n).padStart(width, "0");
// The local time, to the millisecond, in a form a file name can hold.
const stamp = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}-${two(d.getMilliseconds(), 3)}`;

// The path of a new capture in the folder, named by the time and `name`, what it shows, with
// the extension `ext`. Makes the folder; deletes nothing.
function capturePath(name, ext, { root = CAPTURES, now = new Date() } = {}) {
  fs.mkdirSync(root, { recursive: true });
  return path.join(root, `${stamp(now)}-${name}${ext}`);
}

// The real path of `file`, or null if it isn't there.
const real = (file) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return null;
  }
};

// The hidden names this process's captures given no path are being written under.
const writingHere = new Set();

// The folders this process's captures under way are saved to, each with how many.
const inUse = new Map();
// The folders made for this process's captures, until a capture is saved there or they are gone.
const madeHere = new Set();

// Whether a capture under way here is saved to `folder` or under it.
const isInUse = (folder) => [...inUse.keys()].some((at) => at === folder || at.startsWith(folder + path.sep));

// Takes `folder`, and each above it that was made with it, off madeHere.
function keepFolders(folder) {
  for (let at = folder; madeHere.delete(at); at = path.dirname(at));
}

// A path for a capture given no path, by capturePath, that no capture in the folder has and
// none is being written under in this process, so two of the same thing in one millisecond get
// "-2", "-3" after the name.
function freePath(name, ext, { root, now }) {
  for (let n = 1; ; n++) {
    const file = capturePath(n === 1 ? name : `${name}-${n}`, ext, { root, now });
    const writing = path.join(path.dirname(file), UNFINISHED, path.basename(file));
    if (!fs.existsSync(file) && !fs.existsSync(writing) && !writingHere.has(writing)) return file;
  }
}

// Starts a capture. Every still, frame and video the harness saves goes through here. Its path
// is `file`, the caller's, its folder made if it is missing, or with none a new one in the
// folder (freePath, by `name` and `ext`). Returns { file, writing, finish(), finished(),
// abandon(), removeFolders() }. `writing` is where the capture is to be written: in the folder,
// however the path names it, its hidden name, cleared of what a writer killed before left there;
// elsewhere `file` itself, as given. finish() moves what was written to `file` and returns the
// capture's path. One given a path replaces a file there; one given none replaces nothing and
// takes the next free name if another process's capture has taken its own meanwhile. finished()
// is for a writer that moves it itself, as a video's helper does, which replaces nothing. Either
// then prunes the folder, if the capture is in it. removeFolders() deletes the folders made for the
// capture that are still empty, for a failed writer whose unfinished file is kept. A folder that
// another capture of this process is being saved to stays, and goes when that one fails too.
// Another process's capture isn't known here. abandon() does what removeFolders() does, after
// deleting what a failed writer left under a hidden name.
function startCapture(file, { name, ext, root = CAPTURES, now = new Date() } = {}) {
  const target = file === undefined ? freePath(name, ext, { root, now }) : file;
  const folder = path.dirname(path.resolve(target));
  // The topmost folder made here, or undefined.
  let made;
  try {
    made = fs.mkdirSync(folder, { recursive: true });
  } catch (error) {
    throw new Error(`Couldn't save ${target}: ${error.message}. Not captured`, { cause: error });
  }
  // By its real path, since another capture may reach it through a link.
  const held = real(folder) ?? folder;
  if (made !== undefined) {
    const top = real(made) ?? made;
    for (let at = held; at.length >= top.length; at = path.dirname(at)) madeHere.add(at);
  }
  inUse.set(held, (inUse.get(held) ?? 0) + 1);
  let holding = true;
  const letGo = () => {
    if (!holding) return false;
    holding = false;
    const others = inUse.get(held) - 1;
    if (others) inUse.set(held, others);
    else inUse.delete(held);
    return true;
  };
  const saved = () => {
    if (letGo()) keepFolders(held);
  };
  const removeFolders = () => {
    if (!letGo()) return;
    for (let at = held; madeHere.has(at) && !isInUse(at); at = path.dirname(at)) {
      try {
        fs.rmdirSync(at);
      } catch {
        // One that isn't empty is kept for good, and so is every folder above it.
        keepFolders(at);
        return;
      }
      madeHere.delete(at);
    }
  };
  if (held !== real(root)) {
    const done = () => {
      saved();
      return target;
    };
    const abandon = () => {
      removeFolders();
      return target;
    };
    return { file: target, writing: target, finish: done, finished: done, abandon, removeFolders };
  }
  const hidden = path.join(folder, UNFINISHED);
  fs.mkdirSync(hidden, { recursive: true });
  const writing = path.join(hidden, path.basename(target));
  fs.rmSync(writing, { force: true });
  writingHere.add(writing);
  return {
    file: target,
    writing,
    finish() {
      writingHere.delete(writing);
      let at = target;
      if (file === undefined) {
        // A link fails where a file has the name, as a rename doesn't.
        for (;;) {
          try {
            fs.linkSync(writing, at);
            break;
          } catch (error) {
            if (error.code !== "EEXIST") throw error;
            at = freePath(name, ext, { root, now });
          }
        }
        fs.rmSync(writing);
      } else {
        fs.renameSync(writing, target);
      }
      saved();
      pruneCaptures(root);
      return at;
    },
    finished() {
      writingHere.delete(writing);
      saved();
      pruneCaptures(root);
      return target;
    },
    abandon() {
      writingHere.delete(writing);
      fs.rmSync(writing, { force: true });
      removeFolders();
      return target;
    },
    removeFolders,
  };
}

// Rewords the message of `error`, thrown by the writer of `writing`, a hidden name: writers name
// the path they were given, or captureWindow's `<name>-capturing-<random>.png` beside it, and
// nothing is left there. Another path in the hidden folder, such as a video's that a killed
// helper left, stays as it is. So does whatever has no message, or one that can't be changed.
function nameInFolder(error, writing) {
  if (typeof error?.message !== "string") return;
  const named = path.join(path.dirname(path.dirname(writing)), path.basename(writing));
  const beside = (file) => `${file.slice(0, file.length - path.extname(file).length)}-capturing-`;
  try {
    error.message = error.message.replaceAll(writing, () => named).replaceAll(beside(writing), () => beside(named));
  } catch {}
}

// Saves a capture as startCapture does, written by `write` at the path it is given, and then,
// not before, so a capture made from another one there can read it, prunes the folder. One
// that fails leaves nothing under a hidden name, and no empty folder made for it, and its error
// gives its name in the folder, not the hidden one. Resolves with { file, value }, its path and
// what `write` resolved with.
async function saveCapture(file, options, write) {
  const capture = startCapture(file, options);
  let value;
  let saved;
  try {
    value = await write(capture.writing);
    saved = capture.finish();
  } catch (error) {
    capture.abandon();
    if (capture.writing !== capture.file) nameInFolder(error, capture.writing);
    throw error;
  }
  return { file: saved, value };
}

// Deletes what is in `root` older than KEEP_DAYS by its modification time, and what is in its
// unfinished folder. A capture being written there has a recent one (a video's is the time of
// its last frame, written as it records), so one that old is one whose writer was killed, or a
// recording asked to last longer than KEEP_DAYS. Best effort: what can't be read or deleted is
// left.
function pruneCaptures(root = CAPTURES, now = new Date()) {
  const before = now.getTime() - KEEP_DAYS * 24 * 60 * 60 * 1000;
  const prune = (folder, keep = []) => {
    let names = [];
    try {
      names = fs.readdirSync(folder);
    } catch {}
    for (const name of names.filter((n) => !keep.includes(n))) {
      const file = path.join(folder, name);
      try {
        if (fs.lstatSync(file).mtimeMs < before) fs.rmSync(file, { recursive: true, force: true });
      } catch {}
    }
  };
  prune(root, [UNFINISHED]);
  prune(path.join(root, UNFINISHED));
}

// The names of the finished files in `root`: those not under a hidden name.
function finishedCaptures(root = CAPTURES) {
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {}
  return entries.filter((e) => e.isFile() && !e.name.startsWith(".")).map((e) => e.name);
}

if (require.main === module) {
  if (process.argv[2] !== "finished") {
    console.error("usage: captures.js finished");
    process.exitCode = 2;
  } else {
    console.log([CAPTURES, ...finishedCaptures()].join("\n"));
  }
}

module.exports = { CAPTURES, KEEP_DAYS, capturePath, startCapture, saveCapture, pruneCaptures, finishedCaptures };
