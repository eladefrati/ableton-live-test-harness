#!/usr/bin/env node
"use strict";

// Checks the right-click in a plug-in's window and the context menu it opens (ADR-0024), in
// Live, on a plug-in brought for it, since no Mac has one whose editor opens a native context
// menu: checks/menu-plugin.js builds it from menu-plugin.c and menu-plugin-view.swift and
// installs it in the user's Components folder. `auval -v` must validate it. Live lists a new
// plug-in only after a start, so the check relaunches Live on the harness's empty set
// (relaunch.js), which discards the open set: it refuses unless Live isn't running or the open
// set is one the harness made, when it starts and again just before each relaunch. It then
// loads the plug-in onto a new audio track and opens its window. The editor has two halves: a
// right-click on Menu opens a menu whose rows Alpha, Beta and Gamma set the parameter Pick,
// and a right-click on No menu opens nothing. The plug-in counts the right-clicks it receives
// and the menus it opens, and measures how long each menu was open, in parameters of its own.
// Every case reads those from Live over OSC.
//
// The cases:
//   - press with { right: true } opens the menu as a new window of Live's above layer 0 and
//     leaves it open; Escape closes it, and no row was picked.
//   - contextMenu with a row's text sets Pick to that row, for each of the three rows, out of
//     their order in the menu.
//   - contextMenu with a text no row reads is refused, naming the rows it read, and closes the
//     menu, picking nothing.
//   - contextMenu with { hold } keeps the menu open that long, at two lengths, closes it and
//     picks nothing. The Escape must come no earlier than the hold and at most LATE_MS after
//     it, and the plug-in must have measured its menu open at least as long.
//   - contextMenu on No menu, with a row's text and with { hold }, is refused, since no menu
//     opened, after the right-click reached the editor. The Escape typed for a menu that might
//     have opened late changes nothing: the plug-in's window stays open, no dialog opens, and
//     the set keeps its tracks and its selected track.
//   - Another app brought to the front closes the open menu, picking nothing, so the helper's
//     close-menu then exits 1, saying that the menu isn't open. contextMenu with { hold }, the
//     other app brought forward during the hold, is refused the same way; the Escape it then
//     types brings Live back to the front and changes nothing.
//
// It takes the pointer, so it runs only on the click host ("clickHost" in
// harness/local.json), and it brings Live, and for its last cases the Finder, to the front. At
// the end, after a failure too, the track is deleted, the plug-in is removed from the
// Components folder and Live is relaunched on the harness's empty set, so that it lists the
// plug-in no more. A run ended by SIGINT, SIGTERM, SIGHUP or SIGQUIT still removes the
// plug-in, but leaves Live as it was, listing it. A run killed outright (SIGKILL, a crash)
// leaves the plug-in installed until the next run, which replaces it. Exits 1 on failure.
//
//   node harness/checks/context-menu.js

const path = require("node:path");
const { execFile, spawn } = require("node:child_process");
const tools = require("../tools.js");
const mac = require("../macos.js");
const { connect } = require("../live.js");
const { auParameters } = require("../plugin.js");
const { hostname, readClickHost, openPluginWindow, liveWindows } = require("../device-ui.js");
const plugin = require("./menu-plugin.js");

const HARNESS = path.join(__dirname, "..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const TRACK = "context-menu";
const { pick: PICK, openMs: OPEN_MS, menus: MENUS, rightClicks: RIGHT_CLICKS } = plugin.PARAMETERS;
// Pick's value while no row has been picked.
const NONE = "None";
const HOLDS = [500, 2000];
// How long a menu has to open after the right-click, and to go after Escape.
const MENU_WAIT_MS = 2000;
// How long Live has to show what the plug-in set: a row's parameter read back 0.68 to 1.4 s
// after contextMenu returned (live-notes.md).
const SETTLE_MS = 5000;
// How late after its hold a menu's Escape may be posted, and how much longer than that the
// plug-in may measure its menu open: the plug-in counts from the right-click's press, and
// to the menu's close.
const LATE_MS = 1500;
// How long the registrar may take to list a component just installed.
const LISTED_MS = 20000;
// The app brought to the front over Live. It always runs.
const OTHER_APP = "com.apple.finder";
const ESCAPE = "key code 53";
// What to do about an open set the harness didn't make.
const START_FIRST = "start Live with relaunch.js first";

// `look`'s first truthy value, asked every `every` ms for up to `ms`, or its last.
async function until(look, ms, every = 100) {
  for (const deadline = Date.now() + ms; ; await sleep(every)) {
    const found = await look();
    if (found || Date.now() > deadline) return found;
  }
}

// Runs relaunch.js, which quits Live, discarding its set, and starts it on the empty set.
function relaunch() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(HARNESS, "relaunch.js")], { stdio: "inherit" });
    child.on("error", reject);
    child.on("close", (code, signal) => (code === 0 ? resolve() : reject(new Error(`relaunch.js ended with ${signal ?? `status ${code}`}`))));
  });
}

// Refuses unless a relaunch discards nothing of the user's: Live isn't running, or its open
// set is one the harness made. `otherwise` ends the refusal: what to do, or what is left.
async function requireDisposableSet(otherwise) {
  if ((await mac.livePids()).length === 0) return;
  const live = await connect({ timeout: 5000 });
  try {
    const open = await live.get("song", "file_path");
    if (!mac.inHarnessTemp(open)) {
      throw new Error(`The open set (${open || "never saved"}) isn't one the harness made, and this check relaunches Live, which would discard it: ${otherwise}`);
    }
  } finally {
    live.close();
  }
}

// The plug-in's parameters as `auval -v` and the harness's reader find them, once the system
// lists the component just installed.
async function validated() {
  for (const deadline = Date.now() + LISTED_MS; ; await sleep(1000)) {
    try {
      return await auParameters(plugin.CODES);
    } catch (error) {
      if (Date.now() > deadline || !/didn't find the component/.test(error.message)) throw error;
    }
  }
}

// The plug-in's parameters as Live reads them: Pick by its text, Open ms in ms, and the two
// counts. Over the LOM a plug-in's float reads from 0 to 1 across its range.
async function read(rig) {
  const values = (await rig.live.query("/live/device/get/parameters/value", rig.track, rig.device)).slice(2);
  const [, , , pick] = await rig.live.query("/live/device/get/parameter/value_string", rig.track, rig.device, rig.indices.get(PICK));
  const scaled = (name) => values[rig.indices.get(name)] * plugin.RANGES[name];
  return { pick, openMs: scaled(OPEN_MS), menus: Math.round(scaled(MENUS)), rightClicks: Math.round(scaled(RIGHT_CLICKS)) };
}

// Reads the parameters until they are what a gesture must have left, or SETTLE_MS have passed:
// Pick reading `pick`, `rightClicks` more right-clicks and `menus` more menus than `before`,
// and Open ms new for a menu that opened, else as it was. Resolves with { state, failed }.
async function settled(rig, before, { pick = before.pick, menus, rightClicks = 1 }) {
  const differs = (state) => [
    state.pick !== pick && `${PICK} reads ${state.pick}, not ${pick}`,
    state.rightClicks !== before.rightClicks + rightClicks && `${RIGHT_CLICKS} went from ${before.rightClicks} to ${state.rightClicks}, not up by ${rightClicks}`,
    state.menus !== before.menus + menus && `${MENUS} went from ${before.menus} to ${state.menus}, not up by ${menus}`,
    menus > 0 && state.openMs === before.openMs && `${OPEN_MS} stayed ${before.openMs.toFixed(0)}`,
    menus === 0 && state.openMs !== before.openMs && `${OPEN_MS} went from ${before.openMs.toFixed(0)} to ${state.openMs.toFixed(0)}`,
  ].filter(Boolean);
  let state;
  await until(async () => {
    state = await read(rig);
    return differs(state).length === 0;
  }, SETTLE_MS);
  return { state, failed: differs(state) };
}

// Live's windows that weren't on screen at the case's start: a menu, while one is open.
const opened = async (rig) => (await liveWindows()).filter((window) => !rig.windows.has(window.id));
const noMenuLeft = async (rig) => ((await opened(rig)).length ? ["a window the case opened is still on screen"] : []);

// The promise's error message, or null if it resolved.
const rejection = (promise) => promise.then(() => null, (error) => error.message);

// When contextMenu's hold of an open menu begins: it has found the menu then, and hands it to
// the helper's close-menu, which `editor` is watched for. { begun, restore }: `begun` resolves
// at that call, and `restore` ends the watch.
function holdBegun(editor) {
  const { system } = editor;
  const closeMenu = system.closeMenu;
  const restore = () => { system.closeMenu = closeMenu; };
  const begun = new Promise((resolve) => {
    system.closeMenu = (...args) => {
      restore();
      resolve();
      return closeMenu(...args);
    };
  });
  return { begun, restore };
}

async function bringForward(id) {
  await mac.osascript(`tell application id "${id}" to activate`);
  if (!(await until(async () => (await mac.frontmostApp().catch(() => "")) === id, 3000))) throw new Error(`${id} didn't come to the front`);
}

// Runs the helper as a run with no border does, with no click token: { status, stderr }.
function runHelper(rig, args) {
  const env = { ...process.env };
  delete env.HARNESS_COMPUTER_USE_TOKEN;
  return new Promise((resolve) => {
    execFile(rig.helper, args.map(String), { env }, (error, stdout, stderr) => {
      resolve({ status: error ? error.code ?? error.signal : 0, stderr: stderr.trim() });
    });
  });
}

const CASES = [
  {
    name: "press with { right: true } opens the menu as a new window of Live's above layer 0 and leaves it open; Escape closes it, picking nothing",
    async run(rig) {
      const before = await read(rig);
      const editor = (await rig.editor.locate()).editor;
      await rig.editor.press("Menu", { right: true });
      const [menu] = await until(async () => { const found = await opened(rig); return found.length ? found : null; }, MENU_WAIT_MS) ?? [];
      if (!menu) return ["no window opened"];
      const point = plugin.EDITOR.controls.Menu;
      console.log(`info the menu is ${menu.w} x ${menu.h} points at layer ${menu.layer}, its corner ${menu.x - editor.x - point.x} right of the point and ${editor.y + point.y - menu.y} above it`);
      await sleep(1000);
      const stayed = (await opened(rig)).some((window) => window.id === menu.id);
      await mac.typeInLive(ESCAPE);
      const gone = await until(async () => (await opened(rig)).length === 0, MENU_WAIT_MS);
      const { state, failed } = await settled(rig, before, { menus: 1 });
      return [
        menu.layer <= 0 && `the window is at layer ${menu.layer}`,
        !stayed && "the menu had closed 1 s after the right-click",
        !gone && "Escape didn't close the menu",
        state.openMs < 1000 && `the plug-in measured its menu open ${state.openMs.toFixed(0)} ms, under the 1000 it was left open`,
        ...failed,
      ].filter(Boolean);
    },
  },
  ...["Beta", "Gamma", "Alpha"].map((row) => ({
    name: `contextMenu with "${row}" sets ${PICK} to ${row}`,
    async run(rig) {
      const before = await read(rig);
      await rig.editor.contextMenu("Menu", row);
      return [...(await settled(rig, before, { pick: row, menus: 1 })).failed, ...(await noMenuLeft(rig))];
    },
  })),
  {
    name: "contextMenu with a text no row reads is refused, naming the rows, and closes the menu, picking nothing",
    async run(rig) {
      const before = await read(rig);
      const error = await rejection(rig.editor.contextMenu("Menu", "Delta"));
      const wanted = `The menu over Menu has 0 items reading "Delta" (it reads: ${plugin.EDITOR.rows.join(", ")}). Not chosen`;
      return [
        error !== wanted && `it ${error === null ? "resolved" : `threw "${error}"`}, not "${wanted}"`,
        ...(await settled(rig, before, { menus: 1 })).failed,
        ...(await noMenuLeft(rig)),
      ].filter(Boolean);
    },
  },
  ...HOLDS.map((hold) => ({
    name: `contextMenu with { hold: ${hold} } keeps the menu open that long, closes it and picks nothing`,
    async run(rig) {
      const before = await read(rig);
      const { openMs } = await rig.editor.contextMenu("Menu", { hold });
      const { state, failed } = await settled(rig, before, { menus: 1 });
      console.log(`info a hold of ${hold} ms: Escape was posted ${openMs.toFixed(0)} ms after the right-click's call returned, and the plug-in measured its menu open ${state.openMs.toFixed(0)} ms`);
      return [
        !(openMs >= hold && openMs <= hold + LATE_MS) && `Escape was posted after ${openMs.toFixed(0)} ms, not ${hold} to ${hold + LATE_MS}`,
        !(state.openMs >= openMs && state.openMs <= openMs + LATE_MS) && `the plug-in measured its menu open ${state.openMs.toFixed(0)} ms, not ${openMs.toFixed(0)} to ${(openMs + LATE_MS).toFixed(0)}`,
        ...failed,
        ...(await noMenuLeft(rig)),
      ].filter(Boolean);
    },
  })),
  ...[["Alpha", "Not chosen"], [{ hold: 500 }, "Not held"]].map(([what, refusal]) => ({
    name: `contextMenu with ${JSON.stringify(what)} on a control that opens no menu is refused once the right-click was received, and the Escape typed then changes nothing`,
    async run(rig) {
      const before = await read(rig);
      const set = await setState(rig);
      const error = await rejection(rig.editor.contextMenu("No menu", what));
      const wanted = `No menu opened over No menu. ${refusal}`;
      const { failed } = await settled(rig, before, { menus: 0 });
      const after = await setState(rig);
      const shown = await rejection(rig.editor.locate());
      return [
        error !== wanted && `it ${error === null ? "resolved" : `threw "${error}"`}, not "${wanted}"`,
        ...failed,
        shown !== null && `the plug-in's window isn't on screen: ${shown}`,
        JSON.stringify(after) !== JSON.stringify(set) && `the set went from ${JSON.stringify(set)} to ${JSON.stringify(after)}`,
        ...(await noMenuLeft(rig)),
      ].filter(Boolean);
    },
  })),
  {
    name: "another app brought to the front closes the open menu, picking nothing, and the helper's close-menu then exits 1, saying that the menu isn't open",
    async run(rig) {
      const before = await read(rig);
      await rig.editor.press("Menu", { right: true });
      const [menu] = await until(async () => { const found = await opened(rig); return found.length ? found : null; }, MENU_WAIT_MS) ?? [];
      if (!menu) return ["no window opened"];
      let ended, listed;
      try {
        await bringForward(OTHER_APP);
        listed = (await opened(rig)).some((window) => window.id === menu.id);
        ended = await runHelper(rig, ["close-menu", menu.id, Date.now()]);
      } finally {
        await mac.activate();
        if ((await opened(rig)).length) await mac.typeInLive(ESCAPE);
      }
      const wanted = `The menu ${menu.id} isn't open`;
      return [
        listed && `the menu was still on screen with ${OTHER_APP} in front`,
        (ended.status !== 1 || ended.stderr !== wanted) && `close-menu exited ${ended.status} with "${ended.stderr}", not 1 with "${wanted}"`,
        ...(await settled(rig, before, { menus: 1 })).failed,
        ...(await noMenuLeft(rig)),
      ].filter(Boolean);
    },
  },
  {
    name: "contextMenu with { hold }, another app brought to the front during the hold, is refused, since the menu has closed, and brings Live back to the front, changing nothing",
    async run(rig) {
      const before = await read(rig);
      const set = await setState(rig);
      const hold = holdBegun(rig.editor);
      const held = rejection(rig.editor.contextMenu("Menu", { hold: 3000 }));
      let error, front;
      try {
        // The other app comes forward once the hold has begun. As soon as the menu was on
        // screen was too early: contextMenu hadn't looked for the menu yet, and threw that
        // none had opened (live-notes.md).
        if (!(await Promise.race([hold.begun.then(() => true), held.then(() => false)]))) return [`contextMenu ended before its hold began: ${await held}`];
        await bringForward(OTHER_APP);
      } finally {
        hold.restore();
        error = await held;
        front = await mac.isFrontmost();
        await mac.activate();
      }
      const { failed } = await settled(rig, before, { menus: 1 });
      const after = await setState(rig);
      const shown = await rejection(rig.editor.locate());
      return [
        !/ failed: The menu \d+ isn't open$/.test(error ?? "") && `it ${error === null ? "resolved" : `threw "${error}"`}, not that the menu isn't open`,
        !front && "Live wasn't in front once the call had ended",
        ...failed,
        shown !== null && `the plug-in's window isn't on screen: ${shown}`,
        JSON.stringify(after) !== JSON.stringify(set) && `the set went from ${JSON.stringify(set)} to ${JSON.stringify(after)}`,
        ...(await noMenuLeft(rig)),
      ].filter(Boolean);
    },
  },
];

// What an Escape typed into Live might change: the set's tracks, the selected one, the
// transport, and whether a dialog is open.
async function setState(rig) {
  return {
    tracks: (await rig.live.query("/live/song/get/track_names")).join(", "),
    selected: (await rig.live.query("/live/view/get/selected_track"))[0],
    playing: await rig.live.get("song", "is_playing"),
    dialog: await rig.live.dialog(),
  };
}

async function main() {
  if (hostname() !== readClickHost()) {
    throw new Error(`context-menu.js posts real mouse events, so it runs only on the click host ("clickHost" in harness/local.json), which ${hostname()} isn't. Nothing posted`);
  }
  const report = (name, failed) => {
    console.log(failed.length ? `FAIL: ${name}: ${failed.join("; ")}` : `PASS: ${name}`);
    if (failed.length) process.exitCode = 1;
  };
  const helper = await tools.helperBinary(path.join(HARNESS, "device-ui.swift"));
  // Before the build, so that a set of the user's is refused with nothing installed.
  await requireDisposableSet(START_FIRST);
  // The plug-in goes however the run ends, at a signal that can be handled too.
  process.on("exit", () => plugin.remove());
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"]) process.on(signal, () => process.exit(1));
  const bundle = await plugin.install();
  console.log(`info installed ${bundle}`);
  let relaunched = false;
  try {
    const parameters = await validated();
    const names = Object.values(plugin.PARAMETERS);
    report(`auval validates ${plugin.NAME}, which publishes ${names.join(", ")}`,
      parameters.map((p) => p.name).join() === names.join() ? [] : [`it publishes ${parameters.map((p) => p.name).join(", ")}`]);
    // Again, since a person may have opened a set of their own during the build.
    await requireDisposableSet(START_FIRST);
    relaunched = true;
    await relaunch();
    const live = await connect({ timeout: 5000 });
    let [first, editor, display] = [undefined, null, null];
    try {
      // Inside the try, so that a display that doesn't wake still closes the client, whose
      // port the relaunch at the end needs.
      display = await mac.keepDisplayOn();
      first = await live.get("song", "num_tracks");
      const track = await live.createAudioTrack(TRACK);
      const device = await live.loadDevice(track, "Plug-Ins", `AUv2/${plugin.MAKER}/${plugin.NAME}`);
      const indices = await live.parameterIndices(track, device);
      const missing = names.filter((name) => !indices.has(name));
      if (missing.length) throw new Error(`Live lists no ${missing.join(", ")} for ${plugin.NAME}`);
      editor = await openPluginWindow(live, { track, device, size: plugin.EDITOR.size, controls: plugin.EDITOR.controls });
      await editor.locate();
      const rig = { live, track, device, indices, editor, helper, windows: new Set((await liveWindows()).map((window) => window.id)) };
      const start = await read(rig);
      if (start.pick !== NONE) throw new Error(`${PICK} reads ${start.pick} in a plug-in just loaded, not ${NONE}`);
      for (const test of CASES) {
        // A case that can't be run fails, and the next is run, with no menu left open for it.
        report(test.name, await test.run(rig).catch((error) => [`the case couldn't run: ${error.message}`]));
        if ((await opened(rig).catch(() => [])).length) await mac.typeInLive(ESCAPE).catch(() => {});
      }
    } finally {
      try {
        if (editor) await editor.close();
      } finally {
        try {
          if (first !== undefined) await live.deleteTracks([TRACK], first);
        } finally {
          live.close();
          if (display) display.stop();
        }
      }
    }
  } finally {
    console.log(`info ${plugin.remove() ? "removed" : "found no"} ${bundle}`);
    // So that Live, which lists its plug-ins at its start, lists this one no more, unless a
    // person has opened a set of their own meanwhile. A refusal or a failure here is said
    // beside the error that ended the run, not in its place.
    if (relaunched) {
      await requireDisposableSet("Live is left as it is, and lists the removed plug-in until its next start").then(relaunch).catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
      });
    }
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
