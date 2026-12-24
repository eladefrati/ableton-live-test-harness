#!/usr/bin/env node
"use strict";

// Starts Live, quitting the running one first, and answers its dialogs so the run never
// stops at one. The open set is a test set, so unsaved changes and recordings are discarded.
// Live starts, behind other windows, on a fresh copy of sets/empty.als (one MIDI track,
// unarmed, no devices, no returns, nothing on Main, Main at -inf dB so runs are silent;
// recordings take tracks' Post FX, before Main), not the user's template, which can
// hold armed tracks and plug-ins; or, with --plugin, on a set holding only that plug-in.
// The set is in a folder of its own in the harness's temp folder (HARNESS_TEMP in
// macos.js), which every relaunch empties once Live has quit. Resolves once AbletonOSC
// answers in the new Live, the set is the open one, no dialog is open, Live has made (and
// deleted) a track of each kind once (warmUp) and, with --plugin, Live runs the plug-in with
// every parameter listed. Refuses an option it doesn't know.
//
//   node harness/relaunch.js          quit Live if it runs, then start it again (chooseLive)
//   node harness/relaunch.js --kill   kill Live without asking it to quit (it hangs), then start it
//   node harness/relaunch.js --suite  start Ableton Live 12 Suite instead
//   node harness/relaunch.js --app <path>  start the Live at <path> instead
//   node harness/relaunch.js --plugin <name>
//                                     start on a set holding only the Audio Unit effect named
//                                     <name>, every parameter listed (plugin.js, ADR-0003)
//
// On quitting, "Save changes?" gets Don't Save and "delete the temporary files?" gets
// Delete. Any other dialog stops the run with Live left as it is, since answering it needs a
// person. If Live is still running 10 s after the quit or the last answer (a plug-in can
// hang it), it is killed. Once it has exited, the Temp Projects it made are deleted. A
// set outside a Live project, as the copy is, records into one, and Live asks about
// deleting it only for a set never saved (measured in Live 12.4.25b1).
//
// After a kill, Live would start at "Live unexpectedly quit... recover your work?", which
// isn't a LOM dialog and takes no keys unless Live is the frontmost app. Live asks because
// its recovery data is still in its preferences folder (CrashRecoveryInfo.cfg, Undo,
// BaseFiles). With that data moved into the folder's Crash folder, where Live keeps earlier
// ones, Live starts without asking (measured in Live 12.4.25b1), as if answered No.
// CrashDetection.cfg there exists only while Live runs and after it crashed or was killed (a
// clean quit deletes it), so with no Live running it says the recovery data must go, whoever
// stopped that Live.
//
// A Live started while an update of it is being put in place stops at a message saying so. So
// the run waits for an update that is running, or that the Live that quit had ready, to finish
// before it starts Live, up to UPDATE_MS, and fails with Live not started if it goes on longer.
// If the message comes up all the same, the run names it and stops, with Live left as it is;
// another run stops that Live and starts the new one.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { connect } = require("./live.js");
const { osascript, liveApp, livePids, liveStartTime, sameFile, openInBackground, keepDisplayOn, SAVE_CHANGES, TEMP_FILES, tempFolder, emptyHarnessTemp } = require("./macos.js");
const { preferencesFolder } = require("./settings.js");
const { buildPluginSet, builtAt, checkPluginLoaded, writeSet } = require("./plugin.js");
const { windowText } = require("./window-text.js");
const { run } = require("./tools.js");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const HANG_MS = 10000; // Live exited about 3 s after the last answer in every run measured
const START_MS = 90000;
const WARM_MS = 30000;
// The updater took 2 to 5 s in most of 45 runs, and 15 s in the longest that finished; the
// connector ended at most 4.3 s after Live had quit, in 82 quits (live-notes.md).
const UPDATE_MS = 60000;
const CONNECTOR_MS = 10000;
const SUITE = "/Applications/Ableton Live 12 Suite.app";
const RECOVERY_DATA = ["CrashRecoveryInfo.cfg", "Undo", "BaseFiles"];
// Saved by Live 12.4.25b1; Suite 12.4.3 opens it too.
const EMPTY_SET = path.join(__dirname, "sets", "empty.als");
// Live's default Temporary Folder; a different one set in Live's settings isn't followed.
const RECORDINGS = path.join(os.homedir(), "Music", "Ableton", "Live Recordings");
const LOCAL = path.join(__dirname, "local.json");
// The program that puts a downloaded update in place once Live has quit. A Live started while
// it runs stops at a message with this text, which isn't a LOM dialog (live-notes.md).
const UPDATER = "Ableton Swapper";
// The program, inside the Live app, that downloads and prepares an update and starts UPDATER
// once Live has quit. It also runs for the first seconds of every Live, with no update.
const CONNECTOR = "Ableton Web Connector";
const UPDATE_MESSAGE = /automatic update of Live currently in progress/;

// The Lives in /Applications, by path.
function installedLives(folder = "/Applications") {
  return fs.readdirSync(folder).filter((name) => /^Ableton Live .*\.app$/.test(name)).sort()
    .map((name) => path.join(folder, name));
}

// "app" in harness/local.json, which is not in git (see local.example.json); null with no
// file or no key.
function readApp(file = LOCAL) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error(`Could not read ${file}: ${error.message}`);
  }
  let local;
  try {
    local = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} isn't valid JSON: ${error.message}`);
  }
  return local && typeof local.app === "string" && local.app ? local.app : null;
}

// The Live to start: the one named by --app or --suite, else "app" in local.json, else the
// Live running now (`running`, its path or null), else the only Live installed.
function chooseLive({ app, suite }, { local, running, installed }) {
  if (app) return app;
  if (suite) return SUITE;
  if (local) return local;
  if (running) return running;
  if (installed.length === 1) return installed[0];
  const found = installed.length ? `${installed.length} are installed (${installed.map((one) => path.basename(one, ".app")).join(", ")})` : "none is installed in /Applications";
  throw new Error(`Which Live to start? ${found}: set "app" in harness/local.json (see local.example.json) or pass --app <path>`);
}

function answerFor(message) {
  if (/^Save changes to .* before closing\?$/s.test(message)) return SAVE_CHANGES.DONT_SAVE;
  if (/^Would you like to delete the temporary files in .*Temp Project\?$/s.test(message)) return TEMP_FILES.DELETE;
  return null;
}

// The Temp Projects among folder names that a Live started at `started` (ms) made. Live
// names one "YYYY-MM-DD HHMMSS Temp Project", in local time, some seconds after it starts.
function tempProjectsSince(names, started) {
  const from = Math.floor(started / 1000) * 1000;
  return names.filter((name) => {
    const m = name.match(/^(\d{4})-(\d\d)-(\d\d) (\d\d)(\d\d)(\d\d) Temp Project$/);
    return m && new Date(m[1], m[2] - 1, m[3], m[4], m[5], m[6]).getTime() >= from;
  });
}

// "YYYY_MM_DD__HH_MM_SS_", the prefix Live gives what it keeps in its Crash folder.
function crashPrefix(time) {
  const d = new Date(time);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}_${pad(d.getMonth() + 1)}_${pad(d.getDate())}__`
    + `${pad(d.getHours())}_${pad(d.getMinutes())}_${pad(d.getSeconds())}_`;
}

const running = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitExit(pid, ms) {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await sleep(200)) {
    if (!running(pid)) return true;
  }
  return !running(pid);
}

// Resolves true once Live has exited, false if it is still running HANG_MS after the quit or the last answer.
async function quit(live, app, pid, say) {
  // Playing, Live asked "This action will stop audio. Proceed?" before quitting a set with
  // no unsaved changes (2 of 2), so the transport is stopped first. A Live that
  // doesn't answer is quit as it is.
  try {
    if (await live.get("song", "is_playing")) {
      live.send("/live/song/stop_playing");
      await live.sync();
      say("info stopped the transport");
    }
  } catch {
    // no answer, so quit anyway
  }
  // ignoring application responses, because Live replies to quit only once its dialogs are
  // answered, and osascript would wait for that.
  await osascript(`ignoring application responses
tell application ${JSON.stringify(path.basename(app, ".app"))} to quit
end ignoring`);
  say("info asked Live to quit");
  let deadline = Date.now() + HANG_MS;
  while (Date.now() < deadline) {
    if (!running(pid)) return true;
    let dialog;
    try {
      dialog = await live.dialog();
    } catch {
      await sleep(300);
      continue; // Live is busy quitting, or has stopped answering
    }
    if (!dialog) {
      await sleep(300);
      continue;
    }
    const button = answerFor(dialog.message);
    if (button === null) {
      throw new Error(`Live is asking "${dialog.message || "(no message: e.g. the Save panel)"}" `
        + `(${dialog.buttons} buttons), which relaunch.js doesn't answer. Live is left running with it open: `
        + "ask the user to answer it");
    }
    await live.pressDialogButton(button);
    say(`info answered "${dialog.message}" with button ${button}`);
    deadline = Date.now() + HANG_MS;
  }
  return !running(pid);
}

async function kill(pid, say) {
  process.kill(pid, "SIGTERM");
  if (!(await waitExit(pid, 5000))) {
    process.kill(pid, "SIGKILL");
    if (!(await waitExit(pid, 5000))) throw new Error(`Live (pid ${pid}) is still running after SIGKILL`);
  }
  say(`info killed Live (pid ${pid})`);
}

// Moves the recovery data of a Live that crashed or was killed into its preferences
// folder's Crash folder, so the next start doesn't ask to recover. Call it with no Live
// running.
function discardRecovery(prefs, say) {
  if (!fs.existsSync(path.join(prefs, "CrashDetection.cfg"))) return;
  const prefix = crashPrefix(Date.now());
  fs.mkdirSync(path.join(prefs, "Crash"), { recursive: true });
  for (const name of RECOVERY_DATA) {
    const from = path.join(prefs, name);
    if (fs.existsSync(from)) fs.renameSync(from, path.join(prefs, "Crash", prefix + name));
  }
  // As a clean quit leaves it; a second call then has nothing to do.
  fs.rmSync(path.join(prefs, "CrashDetection.cfg"), { force: true });
  say(`info moved Live's recovery data into ${path.join(prefs, "Crash")}, so it starts without asking to recover`);
}

function deleteTempProjects(started, say) {
  const names = fs.existsSync(RECORDINGS) ? fs.readdirSync(RECORDINGS) : [];
  for (const name of tempProjectsSince(names, started)) {
    fs.rmSync(path.join(RECORDINGS, name), { recursive: true, force: true });
    say(`info deleted the old Live's ${path.join(RECORDINGS, name)}`);
  }
}

// The set Live starts on, in a folder of its own, after emptying HARNESS_TEMP of earlier
// ones and sets saved as: a copy of the empty set, or `plugin`'s xml (buildPluginSet). Call
// it only once Live has quit, since the old Live had one of them open; holding UDP 11001
// keeps checks from making new ones meanwhile.
function freshSet(say, plugin) {
  emptyHarnessTemp(say);
  const file = path.join(tempFolder("relaunch-"), plugin ? "harness-plugin.als" : "empty.als");
  if (plugin) writeSet(file, plugin.xml);
  else fs.copyFileSync(EMPTY_SET, file);
  return file;
}

// The options: { kill, suite, plugin, app } (plugin: the name after --plugin, or null; app:
// the path after --app, or null). Refuses anything else, and --suite with --app, since a
// relaunch discards the running Live's set. A mistyped option must not restart Live on the
// wrong set.
function parseArgs(argv) {
  const options = { kill: false, suite: false, plugin: null, app: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--kill") options.kill = true;
    else if (argv[i] === "--suite") options.suite = true;
    else if (argv[i] === "--app" && argv[i + 1] && !argv[i + 1].startsWith("--")) options.app = argv[++i];
    else if (argv[i] === "--app") throw new Error("--app needs the path of a Live app");
    else if (argv[i] === "--plugin" && argv[i + 1] && !argv[i + 1].startsWith("--")) options.plugin = argv[++i];
    else if (argv[i] === "--plugin") throw new Error("--plugin needs the plug-in's name, e.g. --plugin AUDelay");
    else throw new Error(`Unknown option ${argv[i]}: relaunch.js takes --kill, --suite, --app <path> and --plugin <name>`);
  }
  if (options.suite && options.app) throw new Error("--suite and --app both name a Live: pass one");
  return options;
}

// Starts Live on `file`, behind other windows (openInBackground). open -a failed with
// error -600 for a few seconds after a kill, so a failed start is retried for 15 s.
async function start(app, file) {
  for (const deadline = Date.now() + 15000; ; await sleep(1000)) {
    try {
      await openInBackground(app, file);
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
    }
  }
}

// Whether Live's updater runs. pgrep exits with 1 when nothing matches. Any other failure
// rejects, so that it is never read as no updater running.
const updaterRuns = (find = () => run("pgrep", ["-x", UPDATER])) => find().then(() => true, (error) => {
  if (error.cause && error.cause.code === 1) return false;
  throw error;
});

// ps escapes the characters that aren't ASCII unless the locale is a UTF-8 one, and a job started
// by launchd or a bare ssh command has none.
const listPrograms = () => run("ps", ["-axo", "comm="], { env: { ...process.env, LC_ALL: "en_US.UTF-8" } });

// What runs of an update: { updater, connector }, the connector only if it is the one of the
// Live at `app`; with no `app` it isn't looked for. Both are read from one listing of the
// programs, since the connector ends just after it has started the updater, so that a look for
// one and then the other could miss both. Rejects if it can't tell.
async function updateRuns(app, list = listPrograms) {
  if (!app) return { updater: await updaterRuns(), connector: false };
  // One path can be written in two Unicode forms.
  const programs = (await list()).normalize("NFC").split("\n");
  const inside = `${app}/`.normalize("NFC");
  return {
    updater: programs.some((program) => path.basename(program) === UPDATER),
    connector: programs.some((program) => path.basename(program) === CONNECTOR && program.startsWith(inside)),
  };
}

// Whether the last session in a connector's log `file` had an update ready, which is put in place
// once that Live has quit. False if there is no log to read.
function updateReady(file) {
  let log;
  try {
    log = fs.readFileSync(file, "utf8");
  } catch {
    return false;
  }
  return log.slice(log.lastIndexOf("abl.webconnector.main:Start\n")).includes("abl.webconnector.main:Notifying Live that the update is ready to apply\n");
}

// Resolves with a function that gives the path of the Live whose update is pending, or null:
// `running`, the Live this run quits, or `app`, the one it starts, when none ran, since that one
// may have quit a moment before. Call this before Live quits, since an update changes the app's
// version, which names its preferences folder, and the function once it has.
async function pendingUpdate(running, app, folderOf = preferencesFolder) {
  const live = running || app;
  const folder = await folderOf(live).catch(() => null);
  return () => (folder && updateReady(path.join(folder, "wc.log")) ? live : null);
}

// Waits until no update of Live is being put in place, which a Live started meanwhile would
// stop at, and says so if there is one. Call it once Live has quit. `pending` is the path of the
// Live whose update is pending, or null (pendingUpdate). Then its connector is waited
// for too, until it has started the updater, for up to `connectorMs`. With nothing pending and
// no updater running this is one look. A look that fails is taken again. Throws if after
// `timeout` the updater itself still runs, or the looks still fail.
async function waitForUpdate(pending, say, { runs = updateRuns, timeout = UPDATE_MS, connectorMs = CONNECTOR_MS, everyMs = 200 } = {}) {
  const began = Date.now();
  const took = () => `${((Date.now() - began) / 1000).toFixed(1)} s`;
  const connecting = ({ connector }) => pending !== null && connector;
  const look = () => runs(pending).catch((error) => ({ failed: error.message }));
  let updated = false;
  let told = false;
  for (let now = await look(); now.failed !== undefined || now.updater || connecting(now); now = await look()) {
    updated = updated || now.updater === true;
    if (!told && now.failed === undefined) {
      say(`info an update of Live is being put in place: waiting up to ${timeout / 1000} s for it to finish`);
      told = true;
    }
    const connectorOnly = now.failed === undefined && !now.updater;
    if (connectorOnly && Date.now() - began >= connectorMs) break;
    if (!connectorOnly && Date.now() - began >= timeout) {
      throw new Error((now.failed === undefined
        ? `An update of Live is still being put in place after ${timeout / 1000} s, and a Live started meanwhile stops at a message saying so`
        : `Can't tell whether an update of Live is being put in place: ${now.failed}`)
        + ". Live isn't started: run relaunch.js again once the update is done");
    }
    await sleep(everyMs);
  }
  if (told) say(updated ? `info the update has finished, after ${took()}` : `info no updater has started after ${took()}: starting Live`);
}

// Reads Live's windows over and over, in the background, until UPDATE_MESSAGE is among their
// text (`found`) or stop() is called, which also stops a read under way. `problem` says why the
// last read failed, "" if it didn't.
function watchForUpdateMessage(readWindows) {
  const stopping = new AbortController();
  const watch = { found: false, problem: "", stop: () => stopping.abort() };
  (async () => {
    while (!watch.found && !stopping.signal.aborted) {
      try {
        watch.found = UPDATE_MESSAGE.test(await readWindows(stopping.signal));
        watch.problem = "";
      } catch (error) {
        if (!stopping.signal.aborted) watch.problem = error.message; // a window may have closed meanwhile
      }
      await new Promise((resolve) => setTimeout(resolve, 1000).unref());
    }
  })();
  return watch;
}

// Waits until the Live started at `began` answers, on `file` with no dialog open, and resolves
// with how long that took. If Live's updater runs while Live doesn't answer, one that started
// after waitForUpdate looked, Live's windows are read for its message that an update is in
// progress, while Live goes on being asked, and Live is asked once more at the end. Without the
// updater they aren't read, since a start takes seconds and reading needs Screen Recording.
// `system` is what this uses of the machine, so a test can stand in for it.
async function waitUp(live, began, file, { timeout = START_MS, system = {} } = {}) {
  const { updaterRuns: runs = updaterRuns, windowText: readWindows = (signal) => windowText({ signal }) } = system;
  // Whether Live answers AbletonOSC ("silent" if not), and is ready ("up") or still starting.
  const look = async () => {
    try {
      await live.query("/live/test");
    } catch {
      return "silent";
    }
    // While Live finishes starting, AbletonOSC can already answer and the LOM reports a
    // dialog with no message for a moment (seen in 2 of 3 starts, gone a second later).
    const dialog = await live.dialog().catch(() => ({ message: "" }));
    if (dialog && dialog.message) throw new Error(`Live started with a dialog open: ${dialog.message}`);
    if (dialog) return "starting";
    // A reply can still go missing while Live finishes starting: /live/test answered, then
    // file_path didn't within 1 s (1 of 8 relaunches).
    let opened;
    try {
      opened = await live.get("song", "file_path");
    } catch {
      return "starting";
    }
    if (!sameFile(opened, file)) throw new Error(`Live opened ${opened || "a new set"}, not ${file}`);
    return "up";
  };
  let watch = null;
  try {
    for (const deadline = Date.now() + timeout; Date.now() < deadline; await sleep(1000)) {
      const state = await look();
      if (state === "up") return Date.now() - began;
      if (state !== "silent") continue;
      if (watch?.found) {
        throw new Error("Live was started while an automatic update of it was being put in place, and stopped at its message "
          + "saying so. Live is left running with it open: run relaunch.js again in a few moments, once the update is done");
      }
      // A look that fails is taken again at the next pass.
      if (!watch && (await runs().catch(() => false))) watch = watchForUpdateMessage(readWindows);
    }
    if (watch && (await look()) === "up") return Date.now() - began;
  } finally {
    if (watch) watch.stop();
  }
  throw new Error(`AbletonOSC didn't answer within ${timeout / 1000} s of starting Live: AbletonOSC may not be `
    + "a Control Surface in this Live (ask the user to select it), or a window Live shows at startup may be "
    + "waiting (capture Live's window to see it)"
    + (watch ? ". Live's updater ran as Live started, so that window may say that an update is in progress" : "")
    + (watch?.problem ? `. Live's windows couldn't be read: ${watch.problem}` : ""));
}

// Live builds a new track from the user's default track (User Library, Defaults/Creating
// Tracks) and loads its plug-ins. The first time after Live starts, that held Live's main
// thread 2.2 s (with plug-ins on the default audio track, Live 12.4.25b1), so a check's
// first get after creating a track got no reply within 2 s; later
// creations took 0.3 s. Creating and deleting one track of each kind pays that cost here,
// waiting up to `timeout` ms for each.
async function warmUp(live, timeout = WARM_MS) {
  for (const kind of ["audio", "midi"]) {
    live.send(`/live/song/create_${kind}_track`, -1);
    const [tracks] = await live.request("/live/song/get/num_tracks", [], (args) => args, { timeout });
    live.send("/live/song/delete_track", tracks - 1);
  }
  await live.request("/live/test", [], (args) => args, { timeout });
}

async function stop(live, pid, forceKill, say) {
  const old = await liveApp();
  const started = await liveStartTime(pid);
  const exited = !forceKill && (await quit(live, old, pid, say));
  if (exited) say("info Live quit");
  else {
    if (!forceKill) say(`info Live still running ${HANG_MS / 1000} s after the quit or the last answer`);
    await kill(pid, say);
  }
  discardRecovery(await preferencesFolder(old), say);
  // Without its start time, which Temp Projects were this Live's isn't known. None is deleted.
  if (started === null) say("info Live's start time couldn't be read, so its Temp Projects are left");
  else deleteTempProjects(started, say);
}

async function main(argv) {
  const say = (text) => console.log(text);
  const { kill: forceKill, suite, plugin: name, app: chosen } = parseArgs(argv);
  const pids = await livePids();
  if (pids.length > 1) throw new Error("More than one Live is running: the harness can't tell them apart");
  const running = pids.length === 1 ? await liveApp().catch(() => null) : null;
  const app = chooseLive({ app: chosen, suite }, { local: readApp(), running, installed: installedLives() });
  // Before anything else, since stopping Live discards its unsaved work.
  if (!fs.existsSync(app)) throw new Error(`${app} isn't installed: name the Live to start with --app <path>`);
  // Holding UDP 11001 across the relaunch also keeps other clients out until Live is back.
  const live = await connect({ timeout: 1000 });
  try {
    // Built before Live is quit, so a plug-in that can't be found or read leaves Live as it is.
    const plugin = name ? await buildPluginSet(name) : null;
    const pending = await pendingUpdate(running, app);
    if (pids.length === 1) await stop(live, pids[0], forceKill, say);
    else say("info Live is not running");
    discardRecovery(await preferencesFolder(app), say);
    const file = freshSet(say, plugin);
    // The display stays on until Live is up, since a Live started while it slept never redraws
    // its window (keepDisplayOn). Checks that don't read the screen still run without it.
    const display = await keepDisplayOn().catch((error) => {
      say(`warn the display didn't wake (${error.message}): this Live may never redraw its window`);
      return null;
    });
    let ms;
    try {
      await waitForUpdate(pending(), say);
      const began = Date.now();
      await start(app, file);
      ms = await waitUp(live, began, file);
    } finally {
      if (display) display.stop();
    }
    const warming = Date.now();
    await warmUp(live);
    say(`info created and deleted an audio and a MIDI track, so Live has loaded the default tracks' devices `
      + `(${((Date.now() - warming) / 1000).toFixed(1)} s)`);
    let loaded = "";
    if (plugin) {
      await live.settleDevices();
      const { track } = await checkPluginLoaded(live, name, plugin.parameters);
      const built = builtAt(plugin.component.bundle);
      const when = built === null ? "build time unknown" : `built ${new Date(built).toLocaleString("sv-SE")}`;
      loaded = `, ${name} on track ${track} with ${plugin.parameters.length} parameters listed `
        + `(${plugin.component.bundle.replace(os.homedir(), "~")}, ${when})`;
    }
    say(`ok   Live is back (${path.basename(app, ".app")}) on ${file}${loaded}, ${(ms / 1000).toFixed(1)} s after the start`);
  } finally {
    live.close();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`FAIL ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { answerFor, tempProjectsSince, crashPrefix, parseArgs, warmUp, waitUp, waitForUpdate, updaterRuns, updateRuns, updateReady, pendingUpdate, stop, SUITE, installedLives, readApp, chooseLive };
