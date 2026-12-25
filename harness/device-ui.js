"use strict";

// Presses a device's controls with real mouse events, for controls the LOM can't reach and to
// prove that a click lands on one (ADR-0004), and captures the device's panel. A Max for Live
// device's controls come from its build; any other device's or plug-in's from points measured
// in Live (ADR-0007). On the machine
// harness/local.json names as its "clickHost" (ADR-0005); on any other, a run's first press
// asks the person at it with a dialog and clicks only after Allow (ADR-0006).
//
//   const ui = await openDeviceUi(live, { track, device, build: "/path/to/Device.amxd" });
//   await ui.press("Button");
//   await ui.press("Tab", "B");            // one item of a live.tab
//   await ui.press("View", { double: true });  // a double-click (ADR-0019)
//   await ui.press("View", { shift: true });   // a Shift-click (ADR-0019)
//   await ui.press("View", { double: { ms: 400, right: 1.5 } });
//                                          // the second press 400 ms after the first release,
//                                          // 1.5 points right; resolves with { gapMs, clicks },
//                                          // the time measured and the click count (ADR-0023)
//   await ui.drag("Knob", { up: 40 });     // turns a control: whole points with the button down (ADR-0013)
//   await ui.drag("View", { right: 12 }, { hold: 400, then: { right: 12 } });
//                                          // held still 400 ms between two moves (ADR-0021)
//   await ui.drag("View", { right: 12 }, { after: { click: "Other", ms: 150 }, hold: 400, then: { right: 12 } });
//                                          // 150 ms after a click on Other; resolves with
//                                          // { gapMs }, the time measured (ADR-0022)
//   await ui.choose("Menu", "Item");       // an item of the menu a control opens (ADR-0014)
//   await ui.text([0, 0, 200, 100]);       // the text shown in part of the panel, device units
//   await ui.capture("/path/to/device.png"); // the device, title bar and frame included
//
//   // any device or plug-in, at points measured from the panel's corner, in points:
//   await openDeviceUi(live, { track, device, controls: { Knob: { x: 50, y: 36, info: "Knob" } }, width: 300 });
//   // a device whose points the harness has measured (MEASURED_DEVICES), Auto Filter's knobs:
//   await openDeviceUi(live, { track, device });
//
// A press clicks only after the checks in ADR-0004 pass, and throws DeviceUiError otherwise.
// It says nothing about what the click did. The check reads that from Live.
//
// A plug-in's own window, the one its editor opens in (ADR-0008), at points measured in the
// editor from its top left, given with the editor's size in points. The editor is all of the
// window below Live's title bar, with whatever the plug-in's format adds around its controls:
//
//   const editor = await openPluginWindow(live, { track, device, size: [400, 120],
//     controls: { Button: { x: 100, y: 40 } } });
//   await editor.press("Button");
//   await editor.press("Button", { right: true });  // a right-click (ADR-0024)
//   await editor.contextMenu("Button", "Item");     // a row of the menu a right-click opens
//   await editor.contextMenu("Button", { hold: 2000 });
//                                                  // that menu held open 2 s, closed with
//                                                  // Escape; resolves with { openMs }
//   await editor.drag("Button", { right: -60 });   // a horizontal slider; { up: 40 } a knob
//   await editor.dragFile("Tile", { track: 1, scene: 0 });
//                                                  // drags the file the control offers onto
//                                                  // the empty clip slot of track 1, scene 0,
//                                                  // in the Session view (ADR-0025)
//   await editor.moveTo({ x: 900, y: 500 });      // the window's top left there, in points on
//                                                  // the screen, to clear a clip slot (ADR-0026)
//   await editor.capture("/path/to/editor.png");   // the editor, without Live's title bar;
//                                                  // resolves with its size: { w, h }
//   await editor.close();

const fs = require("node:fs");
const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const mac = require("./macos.js");
const { spawn } = require("node:child_process");
const tools = require("./tools.js");
const { patcherChunk } = require("./amxd.js");
const { checkLocation } = require("./run-log.js");

// `done` is true on the error of a press that was stopped (ADR-0012) with only its button's
// release left. Such a press throws as any stopped press does, and the click or the drag happened; for
// a held drag stopped during its hold, its first move only (ADR-0021).
class DeviceUiError extends Error {}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// From the corner of the device's frame in Device Detail, as Accessibility gives it, to the
// panel's corner, in points at Live's 100% zoom (ADR-0020). The device's body starts 1 point
// in and 18 down, below the title bar, for Live's own devices, Max devices and plug-ins alike.
// A Max device's presentation starts 2 points further in than its body, and the panel's corner
// is that point, 3 in, for every device, so points measured on any device count from there
// (measured in captures of Live's window, Live 12.4.25b2). The title's text starts 4 points
// below the frame's top.
const DEVICE_TO_PANEL = { x: 3, y: 18 };
const DEVICE_TO_TITLE_Y = 4;
const isPlugin = (className) => /PluginDevice$/.test(className); // AuPluginDevice, PluginDevice
// The Info View's title is on the same row as the device titles, left of them, and ends left
// of this.
const INFO_VIEW_RIGHT = 240; // points from the window's left edge
// The Info View's title row, read on its own after a hover: from this far above the top of
// the device's title, this tall: to 14 points below that top. The Info View's text below
// its title starts 20 points below it.
const INFO_ROW_ABOVE = 4; // points
const INFO_ROW_HEIGHT = 18; // points
// Long enough for Live to show the control under the pointer in the Info View.
const INFO_VIEW_SETTLE_MS = 350;
// How often a press looks for Stop while it waits on a read of Live's window.
const STOP_POLL_MS = 100;
// How long the Escape that closes a menu after Stop waits for the stop key's modifiers to be
// let go of: about twice as long as a person holds them before reaching the key.
const MODIFIERS_WAIT_MS = 2000;
// A device's frame around its panel, in points at 100% zoom: left of and above the panel's
// corner (the title bar), right of the panel, and the whole height (measured in Live
// 12.4.25b1).
const FRAME = { left: 5, top: 20, right: 17, height: 192 };

// Devices measured in Live, by class name (/live/device/get/class_name): each control's
// centre in points from the panel's corner, with its Info View title, and the panel's width.
// Live 12.4.25b1 at 100% zoom; each x taken again from the centre of the control's
// Accessibility frame, from the panel's corner (ADR-0020), Live 12.4.25b2.
const MEASURED_DEVICES = {
  // Auto Filter's knobs, by parameter name
  AutoFilter2: {
    width: 428,
    controls: {
      Frequency: { x: 50.5, y: 33.5, info: "Filter Frequency" },
      Resonance: { x: 50.5, y: 142.5, info: "Filter Resonance" },
      "LFO Amount": { x: 115.5, y: 141.5, info: "LFO Amount" },
      // The Rate knob, while the LFO's rate is in Hz; in other modes the Info View names
      // another parameter and a press is refused.
      "LFO Freq": { x: 169.5, y: 141.5, info: "LFO Frequency" },
      "Env Amount": { x: 337.5, y: 141.5, info: "Envelope Amount" },
      Drive: { x: 409.5, y: 29.5, info: "Drive" },
      "Dry/Wet": { x: 409.5, y: 141.5, info: "Dry/Wet" },
    },
  },
};

// Text recognition reads 0 as O and 1 as I or l.
const normalized = (text) => text.toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1");

// The patcher from an .amxd's bytes (amxd.js); a frozen device's patcher isn't JSON.
function readPatcher(amxd) {
  const patch = patcherChunk(amxd);
  if (!patch) throw new DeviceUiError("The .amxd has no patcher chunk");
  if (patch[0] !== 0x7b) throw new DeviceUiError("The .amxd's patcher isn't plain JSON (a frozen device?)");
  return JSON.parse(patch.toString("utf8").replace(/\0+$/, "")).patcher;
}

const presented = (patcher) => patcher.boxes.map(({ box }) => box).filter((box) => box.presentation && box.presentation_rect);

// The patcher's controls by parameter long name (or scripting name), from an .amxd's bytes.
function readControls(amxd) {
  const controls = new Map();
  for (const box of presented(readPatcher(amxd))) {
    const valueof = box.saved_attribute_attributes?.valueof ?? {};
    const name = valueof.parameter_longname ?? box.varname;
    if (!name) continue;
    const [x, y, w, h] = box.presentation_rect;
    controls.set(name, {
      name, x, y, w, h,
      info: box.annotation_name ?? null,
      type: box.maxclass,
      items: box.maxclass === "live.tab" ? valueof.parameter_enum : null,
      rows: box.num_lines_presentation ?? 1,
      spacing: box.spacing_y ?? 0,
    });
  }
  return controls;
}

// The panel's width in points: the right edge of its rightmost object in presentation.
function readPanelWidth(amxd) {
  return Math.max(0, ...presented(readPatcher(amxd)).map((box) => box.presentation_rect[0] + box.presentation_rect[2]));
}

// Controls given as points, { name: { x, y, info } } with x and y each control's centre in
// points from the panel's corner, in the form readControls returns.
function pointControls(points) {
  return new Map(Object.entries(points).map(([name, { x, y, info }]) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new DeviceUiError(`${name} needs x and y in points`);
    return [name, { name, x, y, w: 0, h: 0, info: info ?? null, items: null, rows: 1, spacing: 0 }];
  }));
}

// The point to press, in device units.
// The helper's word for a press's options: "double", "shift", or null for a plain click; or,
// for a timed double-click (ADR-0023), its [ms, dx, dy, clicks].
function pressGesture(name, options = {}) {
  const unknown = Object.keys(options).filter((key) => key !== "double" && key !== "shift");
  if (unknown.length) throw new DeviceUiError(`Pressing ${name}: no option ${unknown.join(", ")} (double, shift). Not clicked`);
  if (options.double && options.shift) throw new DeviceUiError(`Pressing ${name}: a double-click or a Shift-click, not both. Not clicked`);
  if (options.double !== null && typeof options.double === "object") return timedDouble(name, options.double);
  if (options.double !== undefined && typeof options.double !== "boolean") timedDouble(name, {});
  return options.double ? "double" : options.shift ? "shift" : null;
}

// How far a timed double-click's second press may be from its first, either way, in points
// (ADR-0023); device-ui.swift holds the same limit.
const MAX_DOUBLE_OFFSET = 20;

// A timed double-click's { ms, right, up, clicks } as the helper takes them, [ms, dx, dy,
// clicks], refused before anything moves unless `ms` is whole ms from 1 to MAX_GAP_MS, `right`
// and `up` are points, fractions included, at most MAX_DOUBLE_OFFSET either way (0 if not
// given), and `clicks` is 1 or 2 (2 if not given).
function timedDouble(name, double) {
  const { ms, right = 0, up = 0, clicks = 2, ...other } = double;
  const offset = (points) => typeof points === "number" && Number.isFinite(points) && Math.abs(points) <= MAX_DOUBLE_OFFSET;
  if (Object.keys(other).length || !Number.isInteger(ms) || ms < 1 || ms > MAX_GAP_MS || !offset(right) || !offset(up)
    || (clicks !== 1 && clicks !== 2)) {
    throw new DeviceUiError(`Pressing ${name}: a timed double-click needs double: { ms, right, up, clicks }, whole ms from 1 to ${MAX_GAP_MS}, `
      + `right and up at most ${MAX_DOUBLE_OFFSET} points either way, clicks 1 or 2. Not clicked`);
  }
  return [ms, right, up ? -up : 0, clicks];
}

function controlPoint(control, item) {
  const centre = control.x + control.w / 2;
  if (item === undefined) {
    if (control.items) throw new DeviceUiError(`${control.name} is a live.tab: say which item to press`);
    return [centre, control.y + control.h / 2];
  }
  if (!control.items) throw new DeviceUiError(`${control.name} has no items`);
  const index = control.items.indexOf(item);
  if (index < 0) throw new DeviceUiError(`${control.name} has no item ${item}`);
  if (control.rows !== control.items.length) {
    throw new DeviceUiError(`${control.name} isn't a single column of items, the only layout supported`);
  }
  const rowHeight = (control.h - (control.rows - 1) * control.spacing) / control.rows;
  return [centre, control.y + index * (rowHeight + control.spacing) + rowHeight / 2];
}

// The Info View's title among the lines read from its title row: the leftmost.
function infoTitle(lines) {
  const row = [...lines].sort((a, b) => a.x - b.x);
  return row.length ? row[0].text : "";
}

const HELPER_SOURCE = path.join(__dirname, "device-ui.swift");

const exec = (cmd, args, options) => tools.run(cmd, args, options).catch((e) => {
  throw new DeviceUiError(e.message, { cause: e });
});

const helperBinary = () => tools.helperBinary(HELPER_SOURCE).catch((e) => {
  throw new DeviceUiError(e.message, { cause: e });
});

// How the helper exits when Stop caught it with only a button's release left
// (device-ui.swift): the click or the drag happened, or a held drag's first move, and the
// error says so with `done`.
const HAPPENED_STATUS = 4;

async function helper(...args) {
  const binary = await helperBinary();
  let child;
  try {
    return await exec(binary, args, {
      env: helperEnvironment(),
      started(spawned) {
        child = spawned;
        runningHelpers.add(child);
      },
    });
  } catch (error) {
    const ended = error.cause?.cause;
    // The helper handles the signal from its start. One that the signal ended got it before
    // that, so before it posted anything.
    if (ended?.signal === "SIGUSR2") throw new DeviceUiError(`${STOPPED_FROM_PILL}, and the helper had posted nothing`, { cause: error });
    if (ended?.code === HAPPENED_STATUS) error.done = true;
    throw error;
  } finally {
    runningHelpers.delete(child);
  }
}

// The one machine clicks are allowed on without asking: "clickHost" in harness/local.json,
// which is not in git (see local.example.json). Null with no file or no key. Never from the
// environment, since a variable would lift the guard for a single command (ADR-0005).
const LOCAL = path.join(__dirname, "local.json");
function readClickHost(file = LOCAL) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new DeviceUiError(`Could not read ${file}: ${error.message}`);
  }
  let local;
  try {
    local = JSON.parse(text);
  } catch (error) {
    throw new DeviceUiError(`${file} isn't valid JSON: ${error.message}`);
  }
  return local && typeof local.clickHost === "string" && local.clickHost ? local.clickHost : null;
}

// How long the dialog asking to click waits for an answer (ADR-0006).
const ASK_SECONDS = 120;

// The script node was started with, or null for code given inline (node -e, -p or -pe), where
// process.argv[1] is the first argument passed to that code, or on stdin (node -), where it
// is "-".
function runScript(execArgv = process.execArgv, argv = process.argv) {
  if (execArgv.some((arg) => /^(-e|-p|-pe|--eval|--print)(=|$)/.test(arg)) || argv[1] === "-") return null;
  return argv[1] || null;
}

// The running script as harness-computer-use names it: tests/live/<name> for a project's
// check, the file's name for another script, null for inline code.
function runName(script = runScript()) {
  if (!script) return null;
  const location = checkLocation(script);
  return location ? `tests/live/${location.name}` : path.basename(script);
}

// Asks the person at this Mac whether the run may click; true only for Allow. Don't Allow is
// the cancel button, which osascript reports as error -128. `border` is whether the border
// was built. With none, the person is told so before they answer (ADR-0012). `key` is the
// border's stop key in words, or null if it couldn't be read (ADR-0017). Exported for the
// tests.
async function askToClick(script, border, key) {
  const text = `harness-computer-use wants to click in Live on this Mac${script ? ` for ${script}` : ""}. `
    + (border ? `It moves the pointer until the run ends, while a purple glow shows around the screen.${key ? ` Stop on its pill, or the key it shows (${key}), takes the mouse back.` : ""}`
      : "It moves the pointer until the run ends. Nothing on screen will show that it may take the pointer, and there will be no Stop and no stop key.");
  const dialog = [
    "on run argv",
    "  activate",
    '  display dialog (item 1 of argv) with title "harness-computer-use" buttons {"Don\'t Allow", "Allow"} '
      + `default button "Don't Allow" cancel button "Don't Allow" giving up after ${ASK_SECONDS}`,
    "end run",
  ].flatMap((line) => ["-e", line]);
  let answer;
  try {
    answer = await tools.run("osascript", [...dialog, text]);
  } catch (error) {
    if (/\(-128\)/.test(error.message)) return false;
    throw new DeviceUiError(`Could not ask to click: ${error.message}`, { cause: error });
  }
  return /button returned:Allow/.test(answer) && !/gave up:true/.test(answer);
}

// harness-computer-use's overlay (ADR-0012): a purple border around the screen until this
// process ends, then a notification. It watches this process itself, so it goes also when the
// run is killed.
const OVERLAY_SOURCE = path.join(__dirname, "computer-use-overlay.swift");

// How long the border's program has to say its stop key. It says it at once, with no window
// server needed.
const STOP_KEY_MS = 2000;

// The border's stop key in words (ADR-0017), as its program gives it (`--stop-key`), which
// holds the key in one place; null, with a warning, if the program can't say within
// `timeoutMs`, and the dialog then doesn't name a key. Exported for the tests.
async function stopKeyOf(binary, { timeoutMs = STOP_KEY_MS } = {}) {
  let [child, timer] = [null, null];
  try {
    const said = await Promise.race([
      tools.run(binary, ["--stop-key"], { started: (started) => { child = started; } }),
      new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`it said nothing within ${timeoutMs} ms`)), timeoutMs); }),
    ]);
    const { words } = JSON.parse(said);
    if (typeof words !== "string" || !words) throw new Error(`it said ${JSON.stringify(said.trim())}`);
    return words;
  } catch (error) {
    console.error(`warn harness-computer-use couldn't read its stop key (${error.message.split("\n")[0]}). The dialog doesn't name it`);
    return null;
  } finally {
    clearTimeout(timer);
    child?.kill();
  }
}

// What a run that Stop on its pill stopped says, and its helper.
const STOPPED_FROM_PILL = "harness-computer-use was stopped from its pill: this run clicks no more";

// Stop's last resort (ADR-0012). When Stop can't remove the run's click token it sends the
// run SIGUSR2. The run then counts as stopped for good, whatever its token says, and passes
// the signal on to the helpers it has running, which stop as after Stop. Nothing ends here.
// A check fails at the press that throws and still cleans up.
let stopSignalled = false;
const runningHelpers = new Set();
function onStopSignal() {
  stopSignalled = true;
  for (const child of runningHelpers) child.kill("SIGUSR2");
}

// The run's click token (ADR-0012), a file that exists while the run may click and that the
// pill's Stop removes: one for the run, in a folder of its own, made when first needed and
// kept here, so that Stop on any pill the run shows stops it. It is never made again, so a run
// whose token has gone stays stopped. From when it is made, the run listens for the signal
// of Stop's last resort. Exported for the tests.
let clickTokenPath = null;
function clickToken() {
  if (!clickTokenPath) {
    // Not in the harness's temp folder, which relaunch.js and quit.js empty.
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "harness-computer-use-"));
    // A folder that can't be removed, as one that can't be written to, stays, because an error
    // thrown as the process ends would be printed and become the run's exit status.
    process.on("exit", () => {
      try {
        fs.rmSync(folder, { recursive: true, force: true });
      } catch {}
    });
    process.on("SIGUSR2", onStopSignal);
    const token = path.join(folder, "token");
    fs.writeFileSync(token, "");
    clickTokenPath = token;
  }
  return clickTokenPath;
}

// Why the run may click no more, or null while it may: while Stop hasn't signalled it, its
// token can be opened for reading and the token's folder can be written to and searched, so
// that Stop can remove the token. Anything else counts as stopped, since the run can't tell
// that it wasn't; device-ui.swift reads the token the same way. A run with no token, one that
// showed no border, has no Stop to obey.
function stopped(token = clickTokenPath) {
  if (stopSignalled) return STOPPED_FROM_PILL;
  if (token === null) return null;
  const folder = path.dirname(token);
  const cantTell = (why) => `harness-computer-use can't tell that it wasn't stopped (${why}), which counts as stopped: this run clicks no more`;
  try {
    fs.accessSync(folder, fs.constants.W_OK | fs.constants.X_OK);
  } catch (error) {
    return cantTell(error.code === "ENOENT" ? `the token's folder ${folder} is gone`
      : `the folder ${folder} can't be written to, so Stop couldn't remove the token`);
  }
  try {
    fs.closeSync(fs.openSync(token, "r"));
    return null;
  } catch (error) {
    return error.code === "ENOENT" ? STOPPED_FROM_PILL : cantTell(`the token ${token} can't be read`);
  }
}

// The variable that names the run's click token to a helper (device-ui.swift), and to nothing
// else. This process's own environment is neither read nor written, because a token named
// there belongs to the run that started this one, whose Stop isn't this run's, and one written
// there would reach every process this run starts.
const CLICK_TOKEN = "HARNESS_COMPUTER_USE_TOKEN";
function helperEnvironment() {
  const env = { ...process.env };
  if (clickTokenPath) env[CLICK_TOKEN] = clickTokenPath;
  else delete env[CLICK_TOKEN];
  return env;
}

// One line, whatever the reason, since a failed build's goes on with the compiler's whole output.
const warnNoBorder = (reason) => console.error(`warn harness-computer-use couldn't show its border: ${reason.split("\n")[0]}. The run clicks without it`);

// How long the overlay has to say that its windows are on screen. By itself it gives up
// after 2 s.
const OVERLAY_SHOWN_MS = 5000;

// Builds the helper and the overlay, ahead of the dialog, so the wait for a build comes before
// the person is asked, and the border shows as soon as they allow. Resolves with the
// overlay's binary, or with null, after a warning, if only the overlay can't be built.
async function buildComputerUse() {
  await helperBinary();
  return tools.helperBinary(OVERLAY_SOURCE).catch((error) => {
    warnNoBorder(error.message);
    return null;
  });
}

// Starts the overlay and resolves once it says its windows are on screen. Rejects with the
// reason the overlay gives if it ends before that, and ends it and rejects if it says nothing
// for `shownMs`. One that goes later, however it ends, while the run goes on and wasn't
// stopped, is warned of, since the person has lost the pill and its Stop. So is one that says,
// before it shows, that it couldn't claim its stop key (ADR-0017). Nothing of the overlay
// keeps this process running.
async function showComputerUse(binary, { shownMs = OVERLAY_SHOWN_MS } = {}) {
  const run = runName();
  const overlay = spawn(binary, [String(process.pid), clickToken(), ...(run ? [run] : [])], { detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let [said, complained] = ["", ""];
  overlay.stderr.on("data", (data) => { complained += data; });
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        overlay.kill();
        reject(new Error(`it didn't show within ${shownMs} ms`));
      }, shownMs);
      overlay.stdout.on("data", (data) => {
        said += data;
        if (/^shown$/m.test(said)) resolve();
      });
      overlay.on("error", reject);
      // The overlay's reason is the last thing it writes.
      overlay.on("close", (code, signal) => reject(new Error(complained.trim().split("\n").pop() || `it ended with ${signal ?? `status ${code}`}`)));
    });
  } finally {
    clearTimeout(timer);
    overlay.stdout.destroy();
    overlay.stderr.destroy();
    overlay.unref();
  }
  const keyRefused = /^no stop key: (.*)$/m.exec(said);
  if (keyRefused) console.error(`warn harness-computer-use couldn't claim its stop key (${keyRefused[1]}). Stop on its pill still stops the run`);
  // Not after Stop, when the run clicks no more.
  const gone = (code, signal) => {
    if (!stopped()) console.error(`warn harness-computer-use's border has gone (${signal ?? `status ${code}`}). The run clicks without it`);
  };
  // It may have ended already, its exit known here before its last words were read.
  if (overlay.exitCode !== null || overlay.signalCode !== null) gone(overlay.exitCode, overlay.signalCode);
  else overlay.on("exit", gone);
}

// This machine's name, as "clickHost" gives one.
const hostname = () => os.hostname().replace(/\.local$/, "");

// Not exported, since its pointer calls skip the dialog, the Info View check and Stop.
const machine = {
  hostname,
  clickHost: () => readClickHost(),
  ask: async (overlay) => askToClick(runName(), overlay !== null, overlay && await stopKeyOf(overlay)),
  buildComputerUse,
  showComputerUse,
  stopped,
  // A slept display has no windows to capture.
  wake: () => mac.wakeDisplay(),
  // The display first, since activate() returns at once if Live is already in front, even asleep.
  // `refuse` is called just before Live is told to activate, and throws if it must not be.
  async focus(refuse) {
    await mac.wakeDisplay();
    await mac.activate({ refuse });
    if (!(await mac.isFrontmost())) throw new DeviceUiError("Live isn't frontmost. Not clicked");
  },
  window: async () => JSON.parse(await helper("window")),
  // The device of that title in Device Detail: its frame in points (ADR-0020).
  device: async (title) => JSON.parse(await helper("device", title)),
  windows: async () => JSON.parse(await helper("windows")),
  capture: (windowId, file) => exec("screencapture", ["-x", "-o", "-l", windowId, file]),
  // The text in Live's window; with `crop`, { width, rect } as for captureRect, the text in
  // that part of it only, with its places from the part's corner.
  async read(windowId, crop) {
    const folder = mac.tempFolder("device-ui-");
    try {
      const image = path.join(folder, "window.png");
      await machine.capture(windowId, image);
      if (!crop) return JSON.parse(await helper("text", image));
      const part = path.join(folder, "part.png");
      await helper("crop", image, crop.width, ...crop.rect, part);
      return JSON.parse(await helper("text", part));
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  },
  // The text inside [x, y, w, h], points on the screen, as a capture of that part of the screen
  // shows it: whatever is topmost there, in pixels from the part's corner. For a native context
  // menu, whose window a capture by its id doesn't give alone (ADR-0024).
  async readScreen([x, y, w, h]) {
    const folder = mac.tempFolder("device-ui-");
    try {
      const image = path.join(folder, "screen.png");
      await exec("screencapture", ["-x", "-R", `${x},${y},${w},${h}`, image]);
      return JSON.parse(await helper("text", image));
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  },
  hover: (windowId, x, y) => helper("hover", windowId, x, y),
  // `gesture`: "double" or "shift" (ADR-0019), or none for a plain click.
  click: (windowId, x, y, ...gesture) => helper("click", windowId, x, y, ...gesture),
  // `hold`: "hold", ms, dx, dy for a held drag's pause and second move (ADR-0021), or none.
  drag: (windowId, x, y, dx, dy, ...hold) => helper("drag", windowId, x, y, dx, dy, ...hold),
  // A click at cx, cy, then, `ms` after its release, the drag (ADR-0022): { gapMs }, the time
  // from the release to the drag's press.
  clickDrag: async (windowId, cx, cy, ms, x, y, dx, dy, ...hold) => JSON.parse(await helper("click-drag", windowId, cx, cy, ms, x, y, dx, dy, ...hold)),
  // A double-click whose second press comes `ms` after the first release, dx, dy points from
  // the first, carrying click count `clicks` (ADR-0023): { gapMs, clicks }, the time from the
  // release to the press and that count.
  doubleClick: async (windowId, x, y, ms, dx, dy, clicks) => JSON.parse(await helper("click", windowId, x, y, "double", ms, dx, dy, clicks)),
  // A plug-in's window (ADR-0008): its button's state, opened or closed; where it and its
  // editor are; a click in the editor.
  pluginWindow: async (action, device) => JSON.parse(await helper("plugin-window", action, device)).open,
  editor: async (title) => JSON.parse(await helper("plugin-editor", title)),
  // Moves it so that its top left is at x, y on the screen, through Accessibility (ADR-0026):
  // where it and its editor then are, as `editor` gives them.
  moveEditor: async (title, x, y) => JSON.parse(await helper("plugin-move", title, x, y)),
  // `button`: "right" for a right-click (ADR-0024), or none for a left click.
  clickEditor: (title, x, y, [w, h], ...button) => helper("click-editor", title, x, y, w, h, ...button),
  dragEditor: (title, x, y, [w, h], dx, dy) => helper("drag-editor", title, x, y, w, h, dx, dy),
  // A file drag from the point of the editor onto the clip slot of the Session view whose
  // Accessibility title is `slot` (ADR-0025).
  dragFileEditor: (title, x, y, [w, h], slot) => helper("drag-file-editor", title, x, y, w, h, slot),
  // Closes Live's menu window `windowId` with Escape at `at` (Date.now()'s clock), if it is still
  // open with Live in front, and waits for it to go (ADR-0024): { escapedAt }, when Escape was
  // posted.
  closeMenu: async (windowId, at) => JSON.parse(await helper("close-menu", windowId, at)),
  frontmost: () => mac.frontmostApp(),
  // Escape, which closes an open menu: `escape` brings Live to the front first, calling
  // `refuse` before that and before it types; `escapeIfInFront` types it only if Live is in
  // front, and doesn't bring it there.
  escape: (refuse) => mac.typeInLive("key code 53", { refuse }),
  escapeIfInFront: () => mac.typeIfLiveInFront("key code 53"),
  waitForNoModifiers: (ms) => mac.waitForNoModifiers(ms),
  giveBack: (id) => mac.giveBackFront(id),
  // Crops a capture of the window, `width` points wide, to [x, y, w, h] in points from its
  // top left, which must lie inside it. The helper crops, at the capture's resolution.
  async captureRect(windowId, width, rect, file) {
    const folder = mac.tempFolder("device-ui-");
    try {
      const image = path.join(folder, "window.png");
      await machine.capture(windowId, image);
      await helper("crop", image, width, ...rect, file);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  },
};

// The system's calls that move the pointer or press its button, and closeMenu, which posts a
// key as the helper's pointer calls post their events.
const POINTER_CALLS = ["hover", "click", "drag", "clickDrag", "doubleClick", "clickEditor", "dragEditor", "dragFileEditor", "closeMenu"];
// Every call of the machine, by name. A test requires each to be classified.
const MACHINE_CALLS = Object.keys(machine);

// The systems whose run may use the pointer.
const allowed = new WeakSet();

// Before a run's first hover: on the click host at once, on any other machine after the
// person at it allows the run's clicks (ADR-0006). The answer holds for the rest of the run,
// and while it does a purple border shows there (ADR-0012), built before the person is asked.
// The border only informs. A run that can't show it still clicks, with a warning. Once the
// run is stopped (ADR-0012), by Stop on the pill or because it can't tell that it wasn't, it
// throws, saying which. The run goes on, so a check fails there and still cleans up.
async function permit(system) {
  if (!allowed.has(system)) {
    const host = system.hostname();
    if (host !== system.clickHost()) {
      const overlay = await system.buildComputerUse();
      if (!(await system.ask(overlay))) throw new DeviceUiError(`Clicks in Live on ${host} weren't allowed (ADR-0006). Not clicked`);
      if (overlay) await system.showComputerUse(overlay).catch((error) => warnNoBorder(error.message));
    }
    allowed.add(system);
  }
  const why = system.stopped();
  if (why) throw new DeviceUiError(`${why}. Not clicked`);
}

// Starts `read`, a read of Live's window, and resolves as it does, unless `system`'s run is
// stopped (ADR-0012): before the read, it starts none and rejects; during it, it rejects
// within STOP_POLL_MS. A read takes seconds and posts nothing, so it is left to end on its
// own, and what it ends with is dropped.
async function readUnlessStopped(system, read) {
  const refusal = () => {
    const why = system.stopped();
    return why ? new DeviceUiError(`${why}. Not clicked`) : null;
  };
  const before = refusal();
  if (before) throw before;
  let timer;
  const onStop = new Promise((resolve, reject) => {
    const look = () => {
      const error = refusal();
      if (error) reject(error);
      else timer = setTimeout(look, STOP_POLL_MS);
    };
    timer = setTimeout(look, STOP_POLL_MS);
  });
  try {
    return await Promise.race([read(), onStop]);
  } finally {
    clearTimeout(timer);
  }
}

// The system as DeviceUi and PluginWindow hold it. Each call that moves the pointer passes
// permit first, so none can skip the dialog or Stop. `permit` asks ahead of such a call.
// After Stop the run takes nothing more from the person, the front included. Escape is typed
// only while Live is still in front, and Live isn't brought there, which `focus` refuses.
// It doesn't pass permit, because a run that only captures brings Live forward too, and must
// not start asking to click. Stop may come while Live is being brought forward, so the system
// is handed the refusal, to call again just before it tells Live to activate, and before
// it types.
function guarded(system) {
  const guard = Object.create(system);
  guard.permit = () => permit(system);
  const refuseIfStopped = () => {
    const why = system.stopped();
    if (why) throw new DeviceUiError(`${why}. Live not brought to the front`);
  };
  guard.focus = async () => {
    refuseIfStopped();
    return system.focus(refuseIfStopped);
  };
  guard.escape = async () => {
    if (!system.stopped()) {
      try {
        return await system.escape(refuseIfStopped);
      } catch (error) {
        // Stopped meanwhile: as after Stop.
        if (!system.stopped()) throw error;
      }
    }
    // The person may still hold the stop key's modifiers (ADR-0017), and an Escape typed
    // meanwhile would carry them, so it waits for them, a while. If they are still held it
    // isn't typed, since a modified Escape may be another shortcut (Option-Command-Escape is
    // Force Quit). If they can't be read, it is typed, as before the stop key.
    let free;
    try {
      free = await system.waitForNoModifiers(MODIFIERS_WAIT_MS);
    } catch (error) {
      console.error(`warn harness-computer-use couldn't read the modifier keys (${error.message.split("\n")[0]}). Escape typed to close the menu`);
      free = true;
    }
    if (!free) {
      console.error(`warn harness-computer-use didn't type Escape to close the menu: a modifier key was still held after ${MODIFIERS_WAIT_MS} ms. The menu may stay open`);
      return;
    }
    await system.escapeIfInFront();
  };
  for (const call of POINTER_CALLS) {
    guard[call] = async (...args) => {
      await permit(system);
      return system[call](...args);
    };
  }
  return guard;
}

// How long a menu takes to open after its click.
const MENU_WAIT_MS = 2000;

// Opens a menu with `opening`, the click on the control that opens it, finds the menu as the
// first window of Live's above layer 0 that wasn't listed before that click, and hands it to
// `use` (ADR-0014, ADR-0024), with { click, closed, clicked }. `click(opens, post)` posts a click
// with `post`, which leaves the menu open if `opens`, else closed; `closed()` says the menu has
// gone some other way; `clicked` is when the opening click had been posted, its release
// included (Date.now()). Whatever fails once the opening click was posted, while the menu is open, it
// is closed with Escape (after Stop, only while Live is still in front) and nothing more is
// clicked. `refusal` ends the error of a menu that didn't open.
async function workMenu(system, name, opening, use, refusal = "Not chosen") {
  const before = new Set((await system.windows()).map((w) => w.id));
  // Whether the menu is open: from the click that opens it until a click or Escape closes it.
  let open = false;
  const click = async (opens, post) => {
    try {
      await post();
    } catch (error) {
      // Stop caught the click with only its release left: it happened (ADR-0012).
      if (error.done) open = opens;
      throw error;
    }
    open = opens;
  };
  try {
    await click(true, opening);
    const clicked = Date.now();
    let menu;
    for (const deadline = Date.now() + MENU_WAIT_MS; !menu; await sleep(150)) {
      menu = (await system.windows()).find((w) => !before.has(w.id) && w.layer > 0);
      if (!menu && Date.now() > deadline) throw new DeviceUiError(`No menu opened over ${name}. ${refusal}`);
    }
    return await use(menu, { click, closed: () => { open = false; }, clicked });
  } catch (error) {
    // The failure thrown is the one that stopped the menu's use, not Escape's.
    if (open) {
      await system.escape().catch((failed) => console.error(`warn harness-computer-use couldn't close the menu over ${name}: ${failed.message}`));
    }
    throw error;
  }
}

// Clicks the one row of the open `menu` (a window from liveWindows) that reads `item`, read
// from the capture that `read` takes of the menu, in the middle of the row, with workMenu's
// `click` (ADR-0014 decisions 2 and 3). A capture that isn't the menu's width at a whole number
// of pixels per point is refused, since its rows' places would put the click on another row.
async function chooseRow(system, menu, name, item, click, read = () => system.read(menu.id)) {
  const { width, lines } = await read();
  const scale = width / menu.w;
  if (Math.abs(scale - Math.round(scale)) > 0.01 || Math.round(scale) < 1) {
    throw new DeviceUiError(`The capture of the menu over ${name} is ${width} pixels wide, not the menu's ${menu.w} points at a whole number of pixels per point. Not chosen`);
  }
  const rows = rowsReading(lines, item, COLUMN_TOLERANCE * scale);
  if (rows.length !== 1) {
    throw new DeviceUiError(`The menu over ${name} has ${rows.length} items reading "${item}" (it reads: ${lines.map((l) => l.text).join(", ")}). Not chosen`);
  }
  const row = rows[0];
  await click(false, () => system.click(menu.id, menu.x + menu.w / 2, menu.y + (row.y + row.h / 2) / scale));
}

// The longest hold of a context menu, in ms (ADR-0024). The pointer is free meanwhile, but
// Live may do nothing else while its menu is open.
const MAX_MENU_HOLD_MS = 10000;

// The hold of contextMenu's { hold }, or null for a row's text, refused before anything moves
// unless it is one of those, the hold whole ms from 1 to MAX_MENU_HOLD_MS.
function menuHold(name, what) {
  if (typeof what === "string" && what) return null;
  const { hold, ...other } = what !== null && typeof what === "object" ? what : {};
  if (Object.keys(other).length || !Number.isInteger(hold) || hold < 1 || hold > MAX_MENU_HOLD_MS) {
    throw new DeviceUiError(`${name}'s context menu needs the row's text, or { hold } in whole ms from 1 to ${MAX_MENU_HOLD_MS}. Not clicked`);
  }
  return hold;
}

// Keeps the open `menu` open until `ms` after `clicked`, when the right-click's call of the
// helper had returned, after the release and the helper's wait after it, then closes it with
// Escape (ADR-0024). The helper waits
// to that time and posts Escape itself (closeMenu), since a wait here and an Escape typed
// through System Events closed it seconds late on a busy Mac. It posts Escape only while the
// menu is still listed and Live in front, and waits up to 2 s for the menu to go. Resolves with
// { openMs }, the time from `clicked` to Escape: the menu opened at the right-click's press,
// before `clicked` by the 70 ms to the release, the helper's 100 ms wait and its exit, and
// closes as Escape reaches it. A menu first seen after its hold
// has ended is closed at once. Stop during the hold ends the helper as stopped, and workMenu
// closes the menu, as it does after any other failure.
async function holdMenu(system, menu, ms, closed, clicked) {
  const { escapedAt } = await system.closeMenu(menu.id, clicked + ms);
  closed();
  return { openMs: escapedAt - clicked };
}

// How far left of the column a menu's rows start their texts in a word can begin and still be
// text, in points. Text recognition put the texts' left edges up to 2.3 points apart, and the
// nearest icon 6.3 points left of the rightmost of them (live-notes.md).
const COLUMN_TOLERANCE = 4;

// The left edge, in pixels, that a menu's rows start their texts at: the one the most rows
// have a word at, and the rightmost of those. Text recognition reads a row's icon as a word
// left of it ("w Wander") or not at all, so the icons outnumber the texts in no column.
function textColumn(lines, tolerance) {
  let column = null, most = 0;
  for (const edge of lines.flatMap((line) => line.words.map((word) => word.x)).sort((a, b) => a - b)) {
    const rows = lines.filter((line) => line.words.some((word) => Math.abs(word.x - edge) <= tolerance)).length;
    if (rows >= most) [column, most] = [edge, rows];
  }
  return column;
}

// The menu's rows that read the item: by their words from the texts' column on, which leaves
// out an icon whatever it reads and never the start of a row's own text ("S& H" doesn't read
// "H"). Or by their whole text, for a menu with no icons whose second words line up.
function rowsReading(lines, item, tolerance) {
  const column = textColumn(lines, tolerance);
  const wanted = normalized(item);
  return lines.filter((line) => {
    const text = line.words.filter((word) => word.x >= column - tolerance).map((word) => word.text).join(" ");
    return normalized(text) === wanted || normalized(line.text) === wanted;
  });
}

// The longest drag either way, in points (ADR-0013); device-ui.swift holds the same limit.
const MAX_DRAG = 400;

// { up, right } in whole points as the helper's [dx, dy] (right, down), refused before
// anything moves when it has a fraction of a point, is under 1 point on its longer axis or
// over MAX_DRAG on either.
function dragDistance({ up = 0, right = 0 } = {}) {
  const ok = (n) => Number.isInteger(n) && Math.abs(n) <= MAX_DRAG;
  if (!ok(up) || !ok(right) || Math.max(Math.abs(up), Math.abs(right)) < 1) {
    throw new DeviceUiError(`A drag needs { up, right } in whole points, at least 1 on the longer axis and at most ${MAX_DRAG} on either. Not dragged`);
  }
  return [right, -up];
}

// The longest hold of a held drag, in ms (ADR-0021); device-ui.swift holds the same limit.
const MAX_HOLD_MS = 2000;

// A held drag's { hold, then: { up, right } } as the helper's "hold", ms, dx, dy (ADR-0021), or
// [] with no options, refused before anything moves unless the hold is whole ms from 1 to
// MAX_HOLD_MS and `then` a distance a drag may move.
function dragHold(options) {
  if (options === undefined) return [];
  const { hold, then, ...other } = options ?? {};
  const unknown = Object.keys(other);
  if (unknown.length) throw new DeviceUiError(`A drag takes { hold, then, after }, not ${unknown.join(", ")}. Not dragged`);
  if (!Number.isInteger(hold) || hold < 1 || hold > MAX_HOLD_MS) {
    throw new DeviceUiError(`A held drag needs hold in whole ms, from 1 to ${MAX_HOLD_MS}, and then, the move after it. Not dragged`);
  }
  if (then === null || typeof then !== "object") {
    throw new DeviceUiError(`A held drag needs then, the move after the hold, as { up, right }. Not dragged`);
  }
  return ["hold", hold, ...dragDistance(then)];
}

// Max's own controls that ignore a drag until it is DRAG_STARTS_AT points from the press, in a
// straight line, and then turn with its vertical part only (measured in Live, live-notes.md).
// A live.slider isn't one, since the press alone sets it. A build's other controls, such as a
// view drawn by a script, and points given as controls may answer a drag of 1 point, or one
// straight sideways.
const STARTS_LATE = ["live.numbox", "live.dial"];
const DRAG_STARTS_AT = 4;

// Refuses, before anything moves, a drag that `control` would ignore: [dx, dy], and the held
// second move in `hold` (dragHold), if there is one. A drag with no vertical part in either
// move is one.
function refuseIgnoredDrag(control, [dx, dy], [, , thenX = 0, thenY = 0]) {
  if (!STARTS_LATE.includes(control?.type)) return;
  if (dy === 0 && thenY === 0) {
    throw new DeviceUiError(`${control.name} is a ${control.type}, which a drag with no vertical part doesn't turn. Not dragged`);
  }
  if (Math.max(Math.hypot(dx, dy), Math.hypot(dx + thenX, dy + thenY)) >= DRAG_STARTS_AT) return;
  throw new DeviceUiError(`${control.name} is a ${control.type}, which ignores a drag that stays under ${DRAG_STARTS_AT} points from the press. Not dragged`);
}

// The longest wait between a click and the drag after it, in ms (ADR-0022); device-ui.swift
// holds the same limit.
const MAX_GAP_MS = 2000;

// A drag's { click, ms } after a click (ADR-0022), refused before anything moves unless `click`
// names a control and `ms` is whole ms from 1 to MAX_GAP_MS.
function clickBefore(after) {
  const { click, ms, ...other } = after ?? {};
  const unknown = Object.keys(other);
  if (after === null || typeof after !== "object" || unknown.length || typeof click !== "string" || !click
    || !Number.isInteger(ms) || ms < 1 || ms > MAX_GAP_MS) {
    throw new DeviceUiError(`A drag after a click needs after: { click, ms }, the control to click and whole ms from 1 to ${MAX_GAP_MS}. Not dragged`);
  }
  return { click, ms };
}

// Live's windows on screen, front to back: [{ id, title, layer, x, y, w, h }] in points. A
// dialog, a panel (the Save panel) or a plug-in's window (layer 3) is a window of its own.
async function liveWindows(system = machine) {
  await system.wake();
  return system.windows();
}

// Live's main window on screen: { id, x, y, w, h } in points.
async function liveMainWindow(system = machine) {
  await system.wake();
  return system.window();
}

// Moves a finished capture, `from`, to `file`, replacing a file there. On another volume than
// `from`, which a rename can't cross, it is first copied beside `file`, then renamed over it,
// so `file` is never part of a picture. The copy is `.<file's name>.capturing-<random>`:
// hidden and no .png, so that what a run killed during the copy leaves isn't taken for a
// picture.
function moveCapture(from, file) {
  try {
    fs.renameSync(from, file);
    return;
  } catch (error) {
    if (error.code !== "EXDEV") throw error;
  }
  const random = crypto.randomBytes(4).toString("hex");
  const beside = path.join(path.dirname(file), `.${path.basename(file)}.capturing-${random}`);
  try {
    fs.copyFileSync(from, beside);
    fs.renameSync(beside, file);
  } finally {
    fs.rmSync(beside, { force: true });
  }
}

// Saves a picture of one of Live's windows to `file` (PNG), with Live left where it is, since
// the capture works behind other windows. The window is Live's main one, or the one with the
// id `window` (from liveWindows); a window that isn't Live's is refused. Needs Screen
// Recording for the terminal app, not the click host. Resolves with the window captured.
//
// screencapture exits 0 when it can't write its file, so the capture is written in a folder
// of its own in the harness's temp folder and moved to `file` only once it is there. A run
// killed while it captures leaves the capture in that temp folder, not beside `file`. A
// capture that fails, and a folder of `file`'s that is missing or can't be written, throw
// DeviceUiError naming `file`, and leave a file already there as it was.
async function captureWindow(file, { window: id } = {}, system = machine) {
  await system.wake();
  const window = id === undefined ? await system.window() : (await system.windows()).find((w) => w.id === id);
  if (!window) throw new DeviceUiError(`Live has no window ${id} on screen`);
  const folder = mac.tempFolder("capture-window-");
  const writing = path.join(folder, "window.png");
  try {
    await system.capture(window.id, writing);
    if (!fs.existsSync(writing)) throw new Error("screencapture wrote no file");
    moveCapture(writing, file);
  } catch (error) {
    throw new DeviceUiError(`Couldn't save the picture of Live's window as ${file}: ${error.message}. Not captured`, { cause: error });
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
  return window;
}

// Selects `device` and its track, whose devices Device Detail then shows, and reads the track
// back, since Live can leave the selection where it was with no error (live-notes.md). The
// track is read after both are set, because selecting a device of a track selected that track
// where selecting the track had not. Throws if another track is selected. It needs only
// send, sync and query of `live`.
async function selectDevice(live, track, device) {
  live.send("/live/view/set/selected_track", track);
  live.send("/live/view/set/selected_device", track, device);
  await live.sync();
  const [selected] = await live.query("/live/view/get/selected_track");
  // Live takes an index below 0 as counted from the end, and reads it back from the start.
  const wanted = track < 0 ? (await live.query("/live/song/get/num_tracks"))[0] + track : track;
  if (selected !== wanted) throw new DeviceUiError(`Track ${track} could not be selected: track ${selected} is`);
}

class DeviceUi {
  constructor(live, { track, device, title, controls, width }, system) {
    Object.assign(this, { live, track, device, title, controls, width, system });
  }

  // Where the panel is now, from the device's frame in Device Detail (ADR-0020), and the top of
  // its title in points from the window's top. Every press looks again, since selecting a
  // device can scroll the view. The device's title must be unique on its track.
  async locate() {
    await this.system.wake();
    await selectDevice(this.live, this.track, this.device);
    const window = await this.system.window();
    const frame = await this.system.device(this.title);
    return {
      window,
      titleY: frame.y - window.y + DEVICE_TO_TITLE_Y,
      x: frame.x + DEVICE_TO_PANEL.x,
      y: frame.y + DEVICE_TO_PANEL.y,
    };
  }

  // `options`, after the item or in its place: { double: true } for a double-click, or
  // { shift: true } for a click with Shift held (ADR-0019), not both. { double: { ms, right,
  // up, clicks } } presses again `ms` after the first release, `right` and `up` points from
  // the first press, the second press carrying click count `clicks`, and resolves with
  // { gapMs, clicks }, the time the helper measured from the release to the press and that
  // count (ADR-0023).
  async press(name, item, options) {
    if (item !== null && typeof item === "object") [item, options] = [undefined, item];
    const gesture = pressGesture(name, options);
    const { window, x, y } = await this.aim(name, item);
    if (Array.isArray(gesture)) return this.system.doubleClick(window, x, y, ...gesture);
    await this.system.click(window, x, y, ...(gesture ? [gesture] : []));
  }

  // Drags a control by { up, right } whole points with the button down, after the same checks
  // as a press (ADR-0013): a knob turns with up, a horizontal slider with right. A drag that a
  // control of Max's would ignore is refused (refuseIgnoredDrag). `options`:
  // { hold, then: { up, right } } keeps the button down and the pointer still for `hold` ms
  // after that move, then moves `then` further before the release (ADR-0021). With
  // { after: { click, ms } }, `hold` and `then` optional, it first clicks the control `click`
  // and presses `ms` after that click's release, both controls checked before the click, and
  // resolves with { gapMs }, the time the helper measured from the release to the press
  // (ADR-0022).
  async drag(name, distance, options) {
    const [dx, dy] = dragDistance(distance);
    if (options?.after === undefined) {
      const hold = dragHold(options);
      refuseIgnoredDrag(this.controls.get(name), [dx, dy], hold);
      const { window, x, y } = await this.aim(name);
      await this.system.drag(window, x, y, dx, dy, ...hold);
      return;
    }
    const { after, ...held } = options;
    const { click, ms } = clickBefore(after);
    const hold = Object.keys(held).length ? dragHold(held) : [];
    refuseIgnoredDrag(this.controls.get(name), [dx, dy], hold);
    if (click === name) throw new DeviceUiError(`A drag after a click clicks another control than ${name}. Not dragged`);
    const target = await this.aim(name);
    const clicked = await this.aim(click);
    if (clicked.window !== target.window || clicked.panel.some((n, i) => n !== target.panel[i])) {
      throw new DeviceUiError(`${this.title} moved between the checks of ${name} and ${click}. Not clicked`);
    }
    return this.system.clickDrag(target.window, clicked.x, clicked.y, ms, target.x, target.y, dx, dy, ...hold);
  }

  // Opens the menu `name` and clicks its item `item`, confirmed by its text (ADR-0014). The
  // menu's own window is read, and exactly one row must read `item`. Whatever fails once the
  // menu's control was clicked, the menu is closed with Escape (after Stop, only while Live
  // is still in front) and nothing more is clicked. A click that Stop caught with only its
  // release left throws, and happened all the same (its error says `done`): on the control
  // it opened the menu, which is closed; on the item it chose it, and the menu has closed.
  async choose(name, item) {
    if (typeof item !== "string" || !item) throw new DeviceUiError(`Choosing from ${name} needs the item's text. Not clicked`);
    const { window, x, y } = await this.aim(name);
    await workMenu(this.system, name, () => this.system.click(window, x, y),
      (menu, { click }) => chooseRow(this.system, menu, name, item, click));
  }

  // Puts the pointer on a control once the Info View names it, with Live in front, and
  // resolves with the window, the point and the panel's corner, for the click or the drag that
  // follows. Stop
  // during either read of Live's window rejects at once, not when the read ends.
  async aim(name, item) {
    const control = this.controls.get(name);
    if (!control) throw new DeviceUiError(`${this.title} has no control named ${name}`);
    if (!control.info) throw new DeviceUiError(`${name} has no Info View title to confirm (annotation_name, or info for a point). Not clicked`);
    const [ux, uy] = controlPoint(control, item);

    await this.system.permit();
    await this.system.focus();
    const read = (id, crop) => readUnlessStopped(this.system, () => this.system.read(id, crop));
    const at = await this.locate();
    const [x, y] = [at.x + ux, at.y + uy];
    await this.system.hover(at.window.id, x, y);
    await sleep(this.system.settleMs ?? INFO_VIEW_SETTLE_MS);
    // Only the Info View's title row is read. Over the whole window the text recognizer
    // missed a short title there, or read it wrong, in some states of Live's window.
    const rect = [0, Math.max(0, at.titleY - INFO_ROW_ABOVE), INFO_VIEW_RIGHT, INFO_ROW_HEIGHT];
    const { lines } = await read(at.window.id, { width: at.window.w, rect });
    const shown = infoTitle(lines);
    if (normalized(shown) !== normalized(control.info)) {
      throw new DeviceUiError(`The Info View reads "${shown}" over ${name}, expected "${control.info}" (is it visible?). Not clicked`);
    }
    await this.system.focus();
    return { window: at.window.id, x, y, panel: [at.x, at.y] };
  }

  // The lines of text shown inside a rectangle of the panel, [x, y, w, h] in device units.
  async text([rx, ry, rw, rh]) {
    const at = await this.locate();
    const { width, lines } = await this.system.read(at.window.id);
    const scale = width / at.window.w; // pixels per point
    const inside = lines.map((line) => ({
      text: line.text,
      x: (line.x + line.w / 2) / scale + at.window.x - at.x,
      y: (line.y + line.h / 2) / scale + at.window.y - at.y,
    })).filter(({ x, y }) => x >= rx && x <= rx + rw && y >= ry && y <= ry + rh);
    return inside.sort((a, b) => a.y - b.y || a.x - b.x).map((line) => line.text);
  }

  // Saves a picture of the device, its title bar and frame included, to `file` (PNG). Like
  // ui.text, it rests on the device being selected and its title unique on screen. A device
  // whose frame isn't wholly inside Live's window is refused before anything is captured,
  // since its picture would be cut off.
  async capture(file) {
    if (!this.width) throw new DeviceUiError(`The width of ${this.title}'s panel isn't known: give openDeviceUi a width`);
    const at = await this.locate();
    const [x, y] = [at.x - at.window.x - FRAME.left, at.y - at.window.y - FRAME.top];
    const [w, h] = [this.width + FRAME.left + FRAME.right, FRAME.height];
    if (x < 0 || y < 0 || x + w > at.window.w || y + h > at.window.h) {
      throw new DeviceUiError(`${this.title} isn't wholly inside Live's window: bring the whole device into view. Not captured`);
    }
    await this.system.captureRect(at.window.id, at.window.w, [x, y, w, h], file);
  }
}

// A device's controls come from `build`, a Max for Live device's .amxd; from `controls`, points
// measured on any device or plug-in (pointControls); or, with neither, from MEASURED_DEVICES.
// `width` is the panel's width in points, for capture: read from a build, measured for a
// device in MEASURED_DEVICES, and given with `controls`.
async function openDeviceUi(live, { track, device, build, controls, width }, system = machine) {
  const names = await live.query("/live/track/get/devices/name", track);
  const title = names[device + 1];
  if (!title) throw new DeviceUiError(`Track ${track} has no device ${device}`);
  let panel;
  if (build) {
    const amxd = fs.readFileSync(build);
    panel = { controls: readControls(amxd), width: readPanelWidth(amxd) };
  } else {
    const [, , className] = await live.query("/live/device/get/class_name", track, device);
    if (controls) {
      panel = { controls: pointControls(controls), width: null };
    } else {
      const measured = MEASURED_DEVICES[className];
      if (!measured) throw new DeviceUiError(`The harness has no measured points for ${title} (${className}): give openDeviceUi a build or controls`);
      panel = { controls: pointControls(measured.controls), width: measured.width };
    }
  }
  return new DeviceUi(live, {
    track, device, title, controls: panel.controls, width: width ?? panel.width,
  }, guarded(system));
}

// How long a plug-in's window takes to show once Live is in front.
const EDITOR_WAIT_MS = 2000;

// A plug-in's own window (ADR-0008). Live titles it "<device>/<track>" and shows it only
// while Live is in front and the display is on.
class PluginWindow {
  constructor(live, { track, device, name, title, size, controls }, system) {
    Object.assign(this, { live, track, device, name, title, size, controls, system });
  }

  // The Show/Hide Plug-In Window button is found among the selected track's devices.
  async setOpen(open) {
    await this.system.wake();
    await selectDevice(this.live, this.track, this.device);
    if ((await this.system.pluginWindow(open ? "open" : "close", this.name)) !== open) {
      throw new DeviceUiError(`${this.name}'s window didn't ${open ? "open" : "close"}`);
    }
  }

  close() {
    return this.setOpen(false);
  }

  // Brings Live to the front and waits for the window: { id, x, y, w, h, editor: { x, y, w, h } }.
  async locate() {
    await this.system.focus();
    return this.shown();
  }

  // Waits for the window, which Live shows once it is in front.
  async shown() {
    for (const deadline = Date.now() + EDITOR_WAIT_MS; ; await sleep(200)) {
      try {
        return await this.system.editor(this.title);
      } catch (error) {
        if (Date.now() > deadline || !/isn't on screen/.test(error.message)) throw error;
      }
    }
  }

  // Clicks a control. The helper clicks only if the editor is this.size, the point inside it
  // and the window topmost there, checked just before the click. { right: true } clicks with
  // the right button (ADR-0024); a menu that opens stays open, so open a context menu with
  // contextMenu instead. Any other option is refused: a double-click and a Shift-click are for
  // Live's window only (ADR-0019, ADR-0023).
  async press(name, options) {
    const right = options !== undefined;
    const rightClick = typeof options === "object" && options !== null && !Array.isArray(options)
      && Object.keys(options).length === 1 && options.right === true;
    if (right && !rightClick) {
      throw new DeviceUiError(`A plug-in's window takes a plain click or { right: true }, not a double-click or a Shift-click (ADR-0019, ADR-0023, ADR-0024). Not clicked`);
    }
    const [x, y] = await this.aim(name);
    await this.system.clickEditor(this.title, x, y, this.size, ...(right ? ["right"] : []));
  }

  // Right-clicks a control, as press with { right: true } does, and clicks the one row of the
  // context menu that opens that reads `item`, as choose does (ADR-0024). With { hold } in
  // place of `item`, keeps the menu open `hold` ms instead, then closes it with Escape and
  // resolves with { openMs } (holdMenu). Whatever fails once the right-click was posted, the
  // menu is closed with Escape (after Stop, only while Live is still in front) and nothing more
  // is clicked. Stop that catches the right-click or the row's click with only its release left
  // throws `done`, as for choose.
  async contextMenu(name, what) {
    const hold = menuHold(name, what);
    const [x, y] = await this.aim(name);
    const rightClick = () => this.system.clickEditor(this.title, x, y, this.size, "right");
    if (hold === null) {
      // Read from the screen: a capture of a native menu's window by its id gives the window it
      // opened over, with the menu drawn in (ADR-0024).
      await workMenu(this.system, name, rightClick, (menu, { click }) => chooseRow(this.system, menu, name, what, click,
        () => this.system.readScreen([menu.x, menu.y, menu.w, menu.h])));
      return undefined;
    }
    return workMenu(this.system, name, rightClick, (menu, { closed, clicked }) => holdMenu(this.system, menu, hold, closed, clicked), "Not held");
  }

  // Drags a control by { up, right } whole points with the button down (ADR-0013). The helper
  // checks the start as for a click. A held drag (ADR-0021) and a drag after a click (ADR-0022)
  // are for Live's window only.
  async drag(name, distance, options) {
    if (options !== undefined) throw new DeviceUiError(`A plug-in's window takes a drag of one move only, not a held one (ADR-0021) or one after a click (ADR-0022). Not dragged`);
    const [dx, dy] = dragDistance(distance);
    const [x, y] = await this.aim(name);
    await this.system.dragEditor(this.title, x, y, this.size, dx, dy);
  }

  // Drags the file the control `name` offers onto the empty clip slot of `track` and `scene`
  // (indices) in the Session view (ADR-0025). The control must start the system's drag session
  // on a drag of a few points. A slot that holds a clip, or whose track shares its name with
  // another, is refused before the pointer moves. The helper finds the slot by the
  // Accessibility title Live gives it, from the track's and the scene's names read here, and
  // checks both ends before the button goes down. Whatever stops the drag before its drop cancels it with Escape. Resolves
  // once the drop is posted and the session has ended; the clip is read from Live.
  async dragFile(name, target) {
    const { track, scene, ...other } = target ?? {};
    const index = (n) => Number.isInteger(n) && n >= 0;
    if (Object.keys(other).length || !index(track) || !index(scene)) {
      throw new DeviceUiError(`A file drag needs { track, scene }, the indices of the clip slot to drop on. Not dragged`);
    }
    const slot = await emptySlotTitle(this.live, track, scene);
    const [x, y] = await this.aim(name);
    await this.system.dragFileEditor(this.title, x, y, this.size, slot);
  }

  // Moves the window so that its top left is at `x`, `y`, whole points from the screen's top
  // left, through Accessibility, with no pointer, and resolves with where the window and its
  // editor then are, as locate does (ADR-0026). Live is brought to the front first, where alone
  // the window shows. After Stop, also once Live is in front, it throws and moves nothing. The
  // helper refuses a place where the window wouldn't fit on screen, and throws if the window
  // ends anywhere else.
  async moveTo(place) {
    const { x, y, ...other } = place ?? {};
    if (Object.keys(other).length || !Number.isInteger(x) || !Number.isInteger(y)) {
      throw new DeviceUiError(`Moving ${this.name}'s window needs { x, y }, its top left in whole points on the screen. Not moved`);
    }
    await this.locate();
    const why = this.system.stopped();
    if (why) throw new DeviceUiError(`${why}. Not moved`);
    return this.system.moveEditor(this.title, x, y);
  }

  // The control's point in the editor, once the run may click and Live is in front.
  async aim(name) {
    const control = this.controls.get(name);
    if (!control) throw new DeviceUiError(`${this.title} has no control named ${name}`);
    if (!this.size) throw new DeviceUiError(`The size of ${this.name}'s editor isn't known: give openPluginWindow a size. Not clicked`);
    const point = controlPoint(control);
    await this.system.permit();
    await this.locate();
    return point;
  }

  // Saves a picture of the editor, without Live's title bar, to `file` (PNG), then gives the
  // front back to the app that had it. Resolves with the editor's size in points, { w, h }:
  // the size a press needs.
  async capture(file) {
    await this.system.wake();
    const before = await this.system.frontmost().catch(() => null);
    // Outside the try, since a capture that didn't bring Live forward, as one refused after
    // Stop, has no front to give back.
    await this.system.focus();
    try {
      const window = await this.shown();
      const { editor } = window;
      await this.system.captureRect(window.id, window.w, [editor.x - window.x, editor.y - window.y, editor.w, editor.h], file);
      return { w: editor.w, h: editor.h };
    } finally {
      if (before) await this.system.giveBack(before).catch(() => {});
    }
  }
}

// The Accessibility title Live gives the empty clip slot of `track` and `scene` in the Session
// view: "in track <track name>, scene <n>", n counted from 1, with " <scene name>" after it
// when the scene has a name (ADR-0025).
async function clipSlotTitle(live, track, scene) {
  const [, trackName] = await live.query("/live/track/get/name", track);
  const [, sceneName] = await live.query("/live/scene/get/name", scene);
  if (typeof trackName !== "string") throw new DeviceUiError(`The set has no track ${track}. Not dragged`);
  if (typeof sceneName !== "string") throw new DeviceUiError(`The set has no scene ${scene}. Not dragged`);
  return `in track ${trackName}, scene ${scene + 1}${sceneName ? ` ${sceneName}` : ""}`;
}

// The title of the clip slot of `track` and `scene`, as clipSlotTitle gives it, once Live says
// the slot is empty and no other track has the track's name. The title names the track only by
// its name, so the empty slot of a namesake would take the drop meant for this one (ADR-0025).
async function emptySlotTitle(live, track, scene) {
  const title = await clipSlotTitle(live, track, scene);
  const names = await live.query("/live/song/get/track_names");
  const trackName = names[track];
  const namesakes = names.filter((other) => other === trackName).length;
  if (namesakes > 1) throw new DeviceUiError(`${namesakes} tracks are named ${trackName}, so the clip slot can't be told from theirs: rename track ${track}. Not dragged`);
  const [, , hasClip] = await live.query("/live/clip_slot/get/has_clip", track, scene);
  if (hasClip !== false) throw new DeviceUiError(`The clip slot of track ${track}, scene ${scene} ${hasClip ? "holds a clip" : "can't be read"}: drop on an empty one. Not dragged`);
  return title;
}

// Opens the window of the plug-in `device` on `track` (indices), if it isn't open. `size` is
// the editor's [w, h] and `controls` its controls' points ({ name: { x, y } }, from the
// editor's top left), both in points; a press needs both.
async function openPluginWindow(live, { track, device, size, controls = {} }, system = machine) {
  const names = await live.query("/live/track/get/devices/name", track);
  const name = names[device + 1];
  if (!name) throw new DeviceUiError(`Track ${track} has no device ${device}`);
  const [, , className] = await live.query("/live/device/get/class_name", track, device);
  if (!isPlugin(className)) throw new DeviceUiError(`${name} is not a plug-in (${className})`);
  const [, trackName] = await live.query("/live/track/get/name", track);
  if (size && !(size.length === 2 && size.every((n) => Number.isFinite(n) && n > 0))) {
    throw new DeviceUiError(`size must be [w, h] in points, got ${JSON.stringify(size)}`);
  }
  const window = new PluginWindow(live, {
    track, device, name, title: `${name}/${trackName}`, size, controls: pointControls(controls),
  }, guarded(system));
  await window.setOpen(true);
  return window;
}

module.exports = {
  DeviceUiError, openDeviceUi, openPluginWindow, clipSlotTitle, captureWindow, liveWindows, liveMainWindow, readControls, readPanelWidth, pointControls, controlPoint,
  infoTitle, readClickHost, hostname, runName, runScript, MEASURED_DEVICES, POINTER_CALLS, MACHINE_CALLS,
  stopped, clickToken, buildComputerUse, showComputerUse, askToClick, stopKeyOf,
};
