"use strict";

// What the LOM can't do. Through Live's menus with AppleScript (System Events): saving
// sets, Key/MIDI Map Mode, reading the undo step's name. Through Launch Services, with Live
// left behind other windows: opening sets and starting Live (openInBackground). Needs the
// terminal app allowed under Privacy & Security > Accessibility, and under Automation >
// System Events. Live's process is "Live" for both Suite and Beta.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");
const tools = require("./tools.js");

class MacError extends Error {}

function osascript(script) {
  return new Promise((resolve, reject) => {
    execFile("osascript", ["-e", script], (error, stdout, stderr) => {
      if (error) reject(new MacError((stderr || error.message).trim()));
      else resolve(stdout.trim());
    });
  });
}

const quote = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const inLive = (body) => `tell application "System Events" to tell process "Live"\n${body}\nend tell`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isFrontmost = async () =>
  (await osascript(`tell application "System Events" to get frontmost of process "Live"`)) === "true";

const frontmostApp = () => osascript(`tell application "System Events" to get bundle identifier of first process whose frontmost is true`);

// Runs a JavaScript for Automation script with `args`, and resolves with what it returns.
function jxa(script, ...args) {
  return new Promise((resolve, reject) => {
    execFile("osascript", ["-l", "JavaScript", "-e", script, ...args.map(String)], (error, stdout, stderr) => {
      if (error) reject(new MacError((stderr || error.message).trim()));
      else resolve(stdout.trim());
    });
  });
}

// Declares user activity once, which turns a slept display on, as a keypress would, then waits
// up to `argv[0]` ms until some app is frontmost. The assertion goes with the osascript process,
// so nothing holds the display on afterwards. Returns { app, live }: whether an app is
// frontmost, and Live's { id, front }, its bundle id and whether it is the frontmost one, read
// last, or null with no Live running. One script, as each osascript takes 0.1 to 0.3 s to run
// (live-notes.md). System Events is asked, not NSWorkspace, which over ssh named loginwindow
// as frontmost while System Events named the app that was.
const WAKE_AND_LOOK = `ObjC.import("IOKit");
function run(argv) {
  const status = $.IOPMAssertionDeclareUserActivity($("ableton-live-test-harness"), 0, Ref());
  if (status !== 0) throw new Error("IOPMAssertionDeclareUserActivity returned " + status);
  const events = Application("System Events");
  const app = () => { try { return Boolean(events.processes.whose({ frontmost: true })[0].name()); } catch (error) { return false; } };
  const end = Date.now() + Number(argv[0]);
  while (!app()) {
    if (Date.now() >= end) return JSON.stringify({ app: false, live: null });
    delay(0.05);
  }
  const live = events.processes.byName("Live");
  // Live may quit between the look for it and its answers.
  try {
    return JSON.stringify({ app: true, live: live.exists() ? { id: live.bundleIdentifier(), front: live.frontmost() } : null });
  } catch (error) {
    if (live.exists()) throw error;
    return JSON.stringify({ app: true, live: null });
  }
}`;

// Wakes the display and waits until some app is frontmost, then resolves with Live's
// { id, front } (WAKE_AND_LOOK), or null with no Live running. With the display asleep,
// System Events reported no frontmost process and Live couldn't be brought to the front,
// so menu clicks and Save As timed out; declaring user activity brought both back.
async function wakeDisplay({ timeoutMs = 3000 } = {}) {
  const said = await jxa(WAKE_AND_LOOK, timeoutMs).catch((error) => {
    throw new MacError(`Waking the display failed: ${error.message}`);
  });
  const { app, live } = JSON.parse(said);
  if (!app) throw new MacError(`No app is frontmost ${timeoutMs} ms after declaring user activity`);
  return live;
}

// Wakes the display and keeps it on until stop() is called, or until this process exits. A
// Live started while the display slept never redrew its window. Captures, on the screen as
// well as of the window, kept showing the set as it opened, and neither waking the display
// nor bringing Live to the front nor resizing its window changed that. `wake`
// and `hold` are replaceable for tests.
const holdDisplay = () => spawn("caffeinate", ["-d", "-w", String(process.pid)], { stdio: "ignore" });
async function keepDisplayOn({ wake = wakeDisplay, hold: start = holdDisplay } = {}) {
  const hold = start();
  const stop = () => {
    if (hold.exitCode === null && hold.signalCode === null) hold.kill();
  };
  try {
    await wake();
  } catch (error) {
    stop();
    throw error;
  }
  return { stop, pid: hold.pid };
}

// Tells the app with bundle id `argv[0]` to activate, and waits up to `argv[1]` ms until Live
// is frontmost. Returns "late" if it doesn't come, and else whether it still is 0.25 s later,
// "true" or "false", since an app clicked meanwhile can come forward just after Live has
// (typeInLive).
const ACTIVATE_AND_LOOK = `function run(argv) {
  Application(argv[0]).activate();
  const live = Application("System Events").processes.byName("Live");
  const end = Date.now() + Number(argv[1]);
  while (!live.frontmost()) {
    if (Date.now() >= end) return "late";
    delay(0.05);
  }
  delay(0.25);
  return String(live.frontmost());
}`;

// Wakes the display, brings Live to the front if it isn't there, and waits until it is; throws
// if it doesn't come. Resolves with whether Live was still in front at the last look. System
// Events' "set frontmost of process", sent once and not checked, wasn't enough. Started
// with another app in front, save-reopen.js failed in 1 of 2 runs, and 0 of 6 with this.
// Live is addressed by its bundle id, which Suite and Beta don't share.
// `refuse`, if given, is called just before Live is told to activate, and throws if Live
// must no longer be, since what its caller looked at may have changed while the display woke.
// So the look and the activation are two scripts.
async function activate({ timeoutMs = 3000, refuse } = {}) {
  const live = await wakeDisplay();
  if (!live) throw new MacError("Live isn't running");
  if (live.front) return true;
  if (refuse) refuse();
  const said = await jxa(ACTIVATE_AND_LOOK, live.id, timeoutMs);
  if (said === "late") throw new MacError(`Timed out after ${timeoutMs} ms waiting for Live to come to the front`);
  return said === "true";
}

// Sends keystrokes (System Events `keystroke` and `key code` lines) to Live. They go to the
// frontmost app, whatever process the tell block names, so Live is brought to the front
// first, and the script that types looks first that Live is still there. An app clicked
// meanwhile can come forward after activate has seen Live in front (measured: a click away
// 200 ms after File > Save Live Set As...), and would take the keys. If Live has lost the
// front, it is activated again, up to `tries` times; then nothing is typed and it throws.
// `refuse`, if given, is called before Live is told to activate, as activate does, and again
// just before the keys are typed. It throws if they must not be.
async function typeInLive(body, { refuse, tries = 3 } = {}) {
  for (let attempt = 0; attempt < tries; attempt++) {
    await activate({ refuse });
    if (refuse) refuse();
    const typed = await osascript(`tell application "System Events"
if frontmost of process "Live" then
tell process "Live"
${body}
end tell
return "typed"
end if
end tell`);
    if (typed === "typed") return;
  }
  throw new MacError(`Live didn't stay in front after ${tries} tries, so nothing was typed`);
}

// Waits until no modifier key (Shift, Control, Option, Command) is held, for up to
// `timeoutMs`, and resolves with whether none is. The keys are read as the window server has
// them, held on a keyboard or posted, with no permission needed. The script that waits is
// given up on, and the wait rejects, if it hasn't answered NO_MODIFIERS_SLACK_MS after its
// time. The mask holds the four modifiers' flags (NSEvent.ModifierFlags: shift 1 << 17,
// control 1 << 18, option 1 << 19, command 1 << 20).
const NO_MODIFIERS = `ObjC.import("AppKit");
function run(argv) {
  const end = Date.now() + Number(argv[0]);
  for (;;) {
    if (($.NSEvent.modifierFlags & 0x1E0000) === 0) return "free";
    if (Date.now() >= end) return "held";
    delay(0.05);
  }
}`;
const NO_MODIFIERS_SLACK_MS = 1000;
function waitForNoModifiers(timeoutMs) {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) return Promise.reject(new MacError(`The time to wait for the modifier keys must be a number of ms, not ${timeoutMs}`));
  return new Promise((resolve, reject) => {
    let timer = null;
    const child = execFile("osascript", ["-l", "JavaScript", "-e", NO_MODIFIERS, String(timeoutMs)], (error, stdout, stderr) => {
      clearTimeout(timer);
      if (error) reject(new MacError((stderr || error.message).trim()));
      else resolve(stdout.trim() === "free");
    });
    timer = setTimeout(() => {
      child?.kill();
      reject(new MacError(`The wait for the modifier keys didn't answer within ${timeoutMs + NO_MODIFIERS_SLACK_MS} ms`));
    }, timeoutMs + NO_MODIFIERS_SLACK_MS);
  });
}

// Sends keystrokes to Live only if it is frontmost, and doesn't bring it there. One script
// looks and types, so that no other app comes to the front between the two.
const typeIfLiveInFront = (body) => osascript(`tell application "System Events" to if frontmost of process "Live" then ${body}`);

// Brings the app with bundle id `id` back to the front, if Live is still there. Typing
// leaves Live in front, where keys meant for the app the user was in land instead (a space
// starts the transport). If the user has moved to another app meanwhile, it stays there.
async function giveBackFront(id) {
  if (await isFrontmost()) await osascript(`tell application id ${quote(id)} to activate`);
}

// The item names of a menu bar menu, separators left out. Joined with linefeeds, since
// item names (an undo step naming a clip) can contain commas.
async function menuItems(menu) {
  const out = await osascript(`set AppleScript's text item delimiters to linefeed
tell application "System Events" to tell process "Live"
  set names to name of every menu item of menu ${quote(menu)} of menu bar 1
end tell
set out to {}
repeat with n in names
  set end of out to (n as text)
end repeat
return out as text`);
  return out.split("\n").filter((name) => name !== "missing value");
}

// Clicks a menu item: clickMenu("File", "Save Live Set"). After File > New Live Set with
// unsaved changes, Live's "Save changes?" dialog can't be read or pressed through the LOM
// (no message, no buttons; measured). Call saveSetAs into a temp folder
// first, so Live doesn't ask.
// With `giveBack` false, Live stays in front after the click, for a caller that types into
// what the click opens and puts the app back itself.
async function clickMenu(menu, item, { giveBack = true } = {}) {
  // Woken first, since with the display asleep there is no frontmost app to put back.
  await wakeDisplay();
  const before = giveBack ? await frontmostApp().catch(() => null) : null;
  await activate();
  try {
    await osascript(inLive(`click menu item ${quote(item)} of menu ${quote(menu)} of menu bar 1`));
  } finally {
    if (before) await giveBackFront(before).catch(() => {});
  }
}

async function isChecked(menu, item) {
  const mark = await osascript(inLive(
    `get value of attribute "AXMenuItemMarkChar" of menu item ${quote(item)} of menu ${quote(menu)} of menu bar 1`));
  return mark !== "" && mark !== "missing value";
}

async function undoName() {
  const first = (await menuItems("Edit"))[0];
  return first.startsWith("Undo ") ? first.slice(5) : null;
}

// Sets a toggle menu item and waits for its check mark to follow, since Live updates its
// menus' marks about a second after the change.
async function setToggle(menu, item, on, { timeoutMs = 3000 } = {}) {
  if ((await isChecked(menu, item)) === on) return;
  await clickMenu(menu, item);
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(200)) {
    if ((await isChecked(menu, item)) === on) return;
  }
  throw new MacError(`${menu} > ${item} did not turn ${on ? "on" : "off"} within ${timeoutMs} ms`);
}

const setKeyMapMode = (on) => setToggle("Options", "Edit Key Map", on);
const setMidiMapMode = (on) => setToggle("Options", "Edit MIDI Map", on);

async function liveApp() {
  return osascript(`tell application "System Events" to get POSIX path of application file of process "Live"`);
}

async function waitFor(fn, what, timeoutMs) {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(200)) {
    const value = await fn();
    if (value) return value;
  }
  throw new MacError(`Timed out after ${timeoutMs} ms waiting for ${what}`);
}

// /var is a link to /private/var on macOS.
function sameFile(a, b) {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
}

const mtime = (file) => (fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0);

// The folder that holds every temp folder the harness makes (sets saved as, the sets
// relaunch.js starts Live on, plug-in sets). Its own folder, not the system temp folder itself,
// because Go to Folder lists the parent of the path typed into it, and with 15,857 entries in
// the system temp folder it was still loading when saveSetAs pressed Return. relaunch.js
// empties it once Live has quit.
const HARNESS_TEMP = path.join(os.tmpdir(), "ableton-harness");

// Whether `file` is inside `root` (HARNESS_TEMP), where every set the harness makes lives;
// false if either is missing. /var is a link to /private/var, and Live reports the latter.
function inHarnessTemp(file, root = HARNESS_TEMP) {
  try {
    return fs.realpathSync(file).startsWith(fs.realpathSync(root) + path.sep);
  } catch {
    return false;
  }
}

function tempFolder(prefix) {
  fs.mkdirSync(HARNESS_TEMP, { recursive: true });
  return fs.mkdtempSync(path.join(HARNESS_TEMP, prefix));
}

// A temp folder for what only this process reads, such as a capture whose text it looks for.
// Its caller deletes it when done with it. What process.exit, or an uncaught error, cuts short
// before that goes as the process exits. A process ended by a signal it doesn't handle leaves
// it, until relaunch.js or quit.js empties the harness's temp folder. All of a process's are in
// one folder, made again if that was emptied meanwhile.
let scratch = null;
function scratchFolder(prefix) {
  if (scratch === null) {
    scratch = tempFolder("scratch-");
    process.on("exit", () => {
      // An error thrown as the process ends would become the run's exit status.
      try {
        fs.rmSync(scratch, { recursive: true, force: true });
      } catch {}
    });
  }
  fs.mkdirSync(scratch, { recursive: true });
  return fs.mkdtempSync(path.join(scratch, prefix));
}

// Deletes every folder in the harness's temp folder: the sets earlier runs saved or started
// Live on. Call it only with no Live running, since a running Live may have one of them open.
function emptyHarnessTemp(say, root = HARNESS_TEMP) {
  const old = fs.existsSync(root) ? fs.readdirSync(root) : [];
  for (const name of old) fs.rmSync(path.join(root, name), { recursive: true, force: true });
  if (old.length) say(`info deleted ${old.length} items in ${root}`);
}

// The process ids of the Lives running, Suite and Beta alike. pgrep exits 1 when none
// matches; any other failure throws, so it is never read as "no Live is running" by a
// caller about to delete what a running Live has open.
async function livePids(find = () => tools.run("pgrep", ["-x", "Live"])) {
  let out;
  try {
    out = await find();
  } catch (error) {
    if (error.cause && error.cause.code === 1) return [];
    throw new MacError(`Can't tell whether Live is running: ${error.message}`);
  }
  return out.split("\n").filter(Boolean).map(Number);
}

// Saves the set to its file, `file`, and resolves once the file has been rewritten. A set
// never saved opens the Save dialog instead, so use saveSetAs for one. Call saveSet only after
// saveSetAs into a temp folder, so that it never overwrites the file the user's set was opened
// from.
async function saveSet(file, { timeoutMs = 10000 } = {}) {
  const before = mtime(file);
  await clickMenu("File", "Save Live Set");
  await waitFor(() => mtime(file) > before, `${file} to be saved`, timeoutMs);
}

async function pressReturnUntil(done, when, what, timeoutMs) {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    if (await when()) await typeInLive("key code 36");
    for (const next = Date.now() + 2000; Date.now() < next; await sleep(200)) {
      if (await done()) return;
    }
  }
  throw new MacError(`Timed out after ${timeoutMs} ms waiting for ${what}`);
}

// Saves the set as <folder>/<name> Project/<name>.als (Live puts a new set in a project
// folder named after it) through File > Save Live Set As..., typing the name into the
// Save panel and the folder into its Go to Folder sheet. Refuses a path that exists, to
// stay clear of the Replace sheet. Resolves with the file once it is written. Make
// `folder` with tempFolder(); a folder in HARNESS_TEMP is deleted if the save fails.
// Whichever app was in front before is put back in front afterwards (giveBackFront).
async function saveSetAs(folder, name, { timeoutMs = 10000 } = {}) {
  const file = path.join(folder, `${name} Project`, `${name}.als`);
  if (fs.existsSync(file)) throw new MacError(`${file} exists`);
  // Live's Save panel is a window of its own named "Save", not a sheet. While it is open
  // the LOM reports a dialog with no message and no buttons, and other requests can fail.
  // Accessibility shows whether its Go to Folder sheet is open, but nothing in it: no
  // text, no "Loading...", no button names.
  const panelOpen = async () => (await osascript(inLive(`exists window "Save"`))) === "true";
  const sheetOpen = async () => (await osascript(inLive(`count of sheets of window "Save"`))) !== "0";
  // Woken first, since with the display asleep there is no frontmost app to put back.
  await wakeDisplay();
  const before = await frontmostApp().catch(() => null);
  try {
    // Live stays in front from the click on, because with the app that was in front put back
    // meanwhile, the panel lost the typed name and folder though it took Command-A, Go to
    // Folder and Return.
    await clickMenu("File", "Save Live Set As...", { giveBack: false });
    await waitFor(panelOpen, "the Save dialog", timeoutMs);
    // The panel exists a moment before it takes keys, so it waits first.
    await sleep(1000);
    await typeInLive(`
      keystroke "a" using command down
      keystroke ${quote(name)}
      keystroke "g" using {command down, shift down}`);
    await waitFor(sheetOpen, "the Go to Folder sheet", timeoutMs);
    // Go to Folder's highlighted suggestion lags the typed path, and Return takes the
    // suggestion. Half a second after typing it still named the previous temp folder.
    await typeInLive(`keystroke ${quote(folder)}\ndelay 2`);
    // A Return pressed while the sheet is still loading the path is lost, so Return is
    // pressed again until the sheet closes, then (Save) until the file is written; never
    // with the panel gone, where Return would go to Live's main window.
    await pressReturnUntil(async () => !(await sheetOpen()), sheetOpen, "Go to Folder to close", timeoutMs);
    await sleep(500);
    await pressReturnUntil(() => fs.existsSync(file),
      async () => !fs.existsSync(file) && (await panelOpen()) && !(await sheetOpen()), `${file} to be written`, timeoutMs);
  } catch (error) {
    if (path.dirname(folder) === HARNESS_TEMP) fs.rmSync(folder, { recursive: true, force: true });
    // Don't leave the panel open, since it blocks what the caller does next. It may still be
    // on its way, so give it a moment to appear. If Escape doesn't close it, the error says
    // so, since Accessibility can't press its Cancel.
    for (let tries = 0; tries < 10; tries++) {
      if (await panelOpen().catch(() => false)) {
        await typeInLive("key code 53").catch(() => {});
        const closed = await waitFor(async () => !(await panelOpen()), "the Save panel to close", 3000).then(() => true, () => false);
        if (!closed) error.message += "; Live's Save panel is still open: press its Cancel";
        break;
      }
      await sleep(200);
    }
    throw error;
  } finally {
    if (before) await giveBackFront(before).catch(() => {});
  }
  return file;
}

// Opens `file` with the app at `app`, starting the app if it isn't running, without
// bringing it to the front (ADR-0003): NSWorkspace with activation off, through JXA. Live
// came forward with `open -a` and with `open -g -a`. The request is asynchronous, so the
// script waits for its completion handler. Exiting at once dropped the open in 3 of 3
// tries. Rejects with Launch Services' error, for example while the app is quitting.
const OPEN_IN_BACKGROUND = `ObjC.import("AppKit");
function run(argv) {
  const config = $.NSWorkspaceOpenConfiguration.configuration;
  config.activates = false;
  config.addsToRecentItems = false;
  let done = false, failure = null;
  $.NSWorkspace.sharedWorkspace.openURLsWithApplicationAtURLConfigurationCompletionHandler(
    $.NSArray.arrayWithObject($.NSURL.fileURLWithPath(argv[1])), $.NSURL.fileURLWithPath(argv[0]), config,
    (app, error) => { if (error && !error.isNil()) failure = ObjC.unwrap(error.localizedDescription); done = true; });
  const deadline = Date.now() + 15000;
  while (!done && Date.now() < deadline) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05));
  if (failure) throw new Error(failure);
  if (!done) throw new Error("no answer from Launch Services within 15 s");
}`;

function openInBackground(app, file) {
  return new Promise((resolve, reject) => {
    execFile("osascript", ["-l", "JavaScript", "-e", OPEN_IN_BACKGROUND, app, file], (error, stdout, stderr) => {
      if (error) reject(new MacError(`Opening ${file} with ${app} failed: ${(stderr || error.message).trim()}`));
      else resolve();
    });
  });
}

// Opens a set file in the running Live, leaving Live behind other windows. If the open set
// has unsaved changes, Live asks first; answer with the LOM's
// /live/application/press_current_dialog_button.
async function openSet(file) {
  await openInBackground(await liveApp(), file);
}

// Buttons of Live's "Save changes to ... before closing?" dialog, by index (found by
// pressing each in Live 12.4).
const SAVE_CHANGES = { DONT_SAVE: 0, CANCEL: 1, SAVE: 2 };

// Buttons of "Would you like to delete the temporary files in .../<time> Temp Project?",
// which Live asks on quitting a set never saved that recorded audio, by index (found by
// pressing each in Live 12.4.25b1: 0 quit and kept the folder, 1 kept Live running, 2
// quit and deleted it).
const TEMP_FILES = { LEAVE: 0, CANCEL: 1, DELETE: 2 };

// Buttons of "This action will stop audio. Proceed?", which Live asks when a set is opened
// while the transport plays and the open set has no unsaved changes (with unsaved changes
// it asks "Save changes?" instead), by index (found by pressing each in Live 12.4.25b1).
const STOP_AUDIO = { CANCEL: 0, OK: 1 };

// Opens a set file through a live client and answers Live's "Save changes?" dialog if the
// open set has unsaved changes: saves them with { save: true }, else discards them. Pass
// { save: true } only after saveSetAs into a temp folder, as for saveSet. Resolves once
// Live has replaced the set (its id changes, even when reopening the same file), the new
// set is `file`, and its devices' parameter counts have settled (Max for Live devices load
// after the set).
async function openSetAndWait(live, file, { save = false, timeoutMs = 30000 } = {}) {
  const before = await live.get("song", "id");
  // Stopped, Live doesn't ask "This action will stop audio?"; OK below covers it anyway.
  if (await live.get("song", "is_playing")) {
    live.send("/live/song/stop_playing");
    await waitFor(async () => !(await live.get("song", "is_playing")), "the transport to stop", 5000);
  }
  await openSet(file);
  const deadline = Date.now() + timeoutMs;
  let answered = false;
  let proceeded = false;
  for (;;) {
    if (Date.now() > deadline) throw new MacError(`${file} did not finish opening within ${timeoutMs} ms`);
    await sleep(300);
    let dialog;
    try {
      dialog = await live.dialog();
      if (!dialog && (await live.get("song", "id")) !== before) break;
    } catch {
      continue; // Live is busy loading the set
    }
    if (dialog && !answered && /^Save changes/.test(dialog.message)) {
      await live.pressDialogButton(save ? SAVE_CHANGES.SAVE : SAVE_CHANGES.DONT_SAVE);
      answered = true;
    } else if (dialog && !proceeded && /^This action will stop audio/.test(dialog.message)) {
      await live.pressDialogButton(STOP_AUDIO.OK);
      proceeded = true;
    } else if (dialog) {
      throw new MacError(`Unexpected dialog while opening ${file}: ${dialog.message}`);
    }
  }
  const opened = await live.get("song", "file_path");
  if (!sameFile(opened, file)) throw new MacError(`Live opened ${opened}, not ${file}`);
  await live.settleDevices({ timeoutMs: Math.max(1000, deadline - Date.now()) });
}

// The open set's name.
async function windowTitle() {
  return osascript(inLive(`get name of first window whose subrole is "AXStandardWindow"`));
}

// When the process `pid` started, in ms, or null if that can't be read (it has exited).
async function liveStartTime(pid) {
  const started = Date.parse(await tools.run("ps", ["-o", "lstart=", "-p", pid]).catch(() => ""));
  return Number.isNaN(started) ? null : started;
}

module.exports = {
  MacError, osascript, activate, wakeDisplay, keepDisplayOn, isFrontmost, menuItems, clickMenu, isChecked, undoName,
  setToggle, setKeyMapMode, setMidiMapMode, liveApp, saveSet, saveSetAs, openInBackground, openSet,
  openSetAndWait, windowTitle, sameFile, SAVE_CHANGES, TEMP_FILES, STOP_AUDIO, HARNESS_TEMP, inHarnessTemp, tempFolder, scratchFolder,
  emptyHarnessTemp, livePids, liveStartTime, frontmostApp, giveBackFront, typeInLive, typeIfLiveInFront, waitForNoModifiers,
};
