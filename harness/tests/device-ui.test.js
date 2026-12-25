"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  DeviceUiError, openDeviceUi, readControls, readPanelWidth, pointControls, controlPoint, infoTitle, readClickHost, runName, runScript,
  MEASURED_DEVICES, POINTER_CALLS, MACHINE_CALLS, stopped, clickToken, buildComputerUse, showComputerUse, liveWindows, askToClick, stopKeyOf,
} = require("../device-ui.js");

const chunk = (tag, payload) => {
  const size = Buffer.alloc(4);
  size.writeUInt32LE(payload.length);
  return Buffer.concat([Buffer.from(tag), size, payload]);
};

const button = (name, rect, info) => ({
  box: {
    maxclass: "live.text", presentation: 1, presentation_rect: rect, annotation_name: info,
    saved_attribute_attributes: { valueof: { parameter_longname: name } },
  },
});
const TAB = {
  box: {
    maxclass: "live.tab", presentation: 1, presentation_rect: [200, 10, 60, 46], annotation_name: "Tab",
    num_lines_presentation: 3, spacing_y: 2,
    saved_attribute_attributes: { valueof: { parameter_longname: "Tab", parameter_enum: ["A", "B", "C"] } },
  },
};
const PATCHER = {
  patcher: {
    boxes: [
      TAB,
      button("Button", [200, 70, 60, 20], "Button"),
      button("Button Two", [200, 100, 60, 20], undefined),
      { box: { maxclass: "newobj", text: "v8", patching_rect: [0, 0, 10, 10] } },
    ],
  },
};
const amxd = (patch = Buffer.from(JSON.stringify(PATCHER) + "\0")) =>
  Buffer.concat([chunk("ampf", Buffer.from("aaaa")), chunk("meta", Buffer.alloc(4)), chunk("ptch", patch)]);

const line = (text, x, y) => ({
  text, x, y, w: 100, h: 22,
  words: text.split(" ").map((word, i) => ({ text: word, x: x + i * 30 })),
});

const WINDOW = { id: 7, x: 0, y: 25, w: 1440, h: 875 };
const TITLE = "Device 2030.11.08.1";

// The device's frame in Device Detail, as Accessibility gives it, in points: its panel's corner
// 3 points right and 18 down, at 898, 739; its title's top 4 points down, 700 points into the
// window.
const DEVICE = { x: 895, y: 721, w: 300, h: 190 };

function fakeMachine({ info = "Button", device = async () => DEVICE, onFocus = () => {} } = {}) {
  const calls = [];
  return {
    calls,
    settleMs: 0,
    hostname: () => "click-mac",
    clickHost: () => "click-mac",
    wake: async () => {},
    buildComputerUse: async () => "border binary",
    showComputerUse: async () => { calls.push("border"); },
    stopped: () => null,
    focus: async () => { calls.push("focus"); onFocus(calls); },
    window: async () => WINDOW,
    device,
    read: async () => ({ width: 2880, lines: [line(info, 26, 1400), line(`> ${TITLE}`, 1800, 1400), line("text", 2000, 1560)] }),
    captureRect: async (id, width, rect, file) => { calls.push(["capture", id, width, rect, file]); },
    hover: async (id, x, y) => { calls.push(["hover", id, x, y]); },
    click: async (id, x, y, ...gesture) => { calls.push(["click", id, x, y, ...gesture]); },
    drag: async (id, x, y, dx, dy, ...hold) => { calls.push(["drag", id, x, y, dx, dy, ...hold]); },
    clickDrag: async (...args) => { calls.push(["clickDrag", ...args]); return { gapMs: 151.2 }; },
    doubleClick: async (...args) => { calls.push(["doubleClick", ...args]); return { gapMs: 400.7, clicks: args.at(-1) }; },
  };
}

// What a run says once Stop on its pill has removed its click token, and once it can't tell
// that it wasn't stopped, for a reason.
const STOPPED = "harness-computer-use was stopped from its pill: this run clicks no more";
const cantTell = (why) => `harness-computer-use can't tell that it wasn't stopped (${why}), which counts as stopped: this run clicks no more`;

// Makes the machine one that asks, and returns the function that stops its run, as Stop on
// the pill does.
function stoppable(system) {
  Object.assign(system, { hostname: () => "another-mac", ask: async () => true });
  return () => { system.stopped = () => STOPPED; };
}

// The error of a click or a drag that Stop caught with only its release left (ADR-0012).
const happened = () => Object.assign(new DeviceUiError(STOPPED), { done: true });
const isHappened = (error) => error instanceof DeviceUiError && error.done === true && /stopped from its pill/.test(error.message);

// Runs `body` and resolves with what the harness warned meanwhile. Its lines start "warn".
async function warningsOf(body) {
  const error = console.error;
  const warnings = [];
  console.error = (...said) => (String(said[0]).startsWith("warn ") ? warnings.push(said[0]) : error(...said));
  try {
    await body();
  } finally {
    console.error = error;
  }
  return warnings;
}

// A client with only what device-ui.js uses: send, sync and query. `selected` is the track
// Live reads back as selected.
const fakeLive = (className = "MxDeviceAudioEffect") => {
  const live = {
    selected: 1,
    send: () => {},
    sync: async () => {},
    query: async (address) => {
      if (address === "/live/view/get/selected_track") return [live.selected];
      if (address === "/live/song/get/num_tracks") return [8];
      return address === "/live/device/get/class_name" ? [1, 1, className] : [1, "Drum Rack", TITLE];
    },
  };
  return live;
};

async function open(system, bytes = amxd()) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "device-ui-test-"));
  const build = path.join(folder, "Device.amxd");
  fs.writeFileSync(build, bytes);
  try {
    return await openDeviceUi(fakeLive(), { track: 1, device: 1, build }, system);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

// The panel's corner in points, from the device's frame.
const PANEL = { x: DEVICE.x + 3, y: DEVICE.y + 18 };

const clicks = (system) => system.calls.filter((call) => call[0] === "click");

test("readControls takes rectangles, Info View titles and a tab's items from the patcher", () => {
  const controls = readControls(amxd());
  assert.deepEqual([...controls.keys()], ["Tab", "Button", "Button Two"]);
  assert.equal(controls.get("Button").info, "Button");
  assert.equal(controls.get("Button").items, null);
  assert.deepEqual(controls.get("Tab").items, ["A", "B", "C"]);
});

test("readControls refuses a frozen device and a file with no patcher", () => {
  assert.throws(() => readControls(amxd(Buffer.from("mx@c...."))), DeviceUiError);
  assert.throws(() => readControls(chunk("ampf", Buffer.from("aaaa"))), DeviceUiError);
});

test("controlPoint finds a button's centre and each row of a tab", () => {
  const controls = readControls(amxd());
  assert.deepEqual(controlPoint(controls.get("Button")), [230, 80]);
  assert.deepEqual(controlPoint(controls.get("Tab"), "A"), [230, 17]);
  assert.deepEqual(controlPoint(controls.get("Tab"), "B"), [230, 33]);
  assert.deepEqual(controlPoint(controls.get("Tab"), "C"), [230, 49]);
});

test("controlPoint refuses a missing item, an item on a button and a layout it can't work out", () => {
  const controls = readControls(amxd());
  assert.throws(() => controlPoint(controls.get("Tab")), DeviceUiError);
  assert.throws(() => controlPoint(controls.get("Tab"), "Nope"), DeviceUiError);
  assert.throws(() => controlPoint(controls.get("Button"), "A"), DeviceUiError);
  assert.throws(() => controlPoint({ ...controls.get("Tab"), rows: 1 }, "A"), DeviceUiError);
});

test("infoTitle reads the leftmost text read from the Info View's title row", () => {
  assert.equal(infoTitle([line("Icon", 470, 4), line("Tab", 26, 6)]), "Tab");
  assert.equal(infoTitle([]), "");
});

test("a press reads the Info View from its title row only, left of the devices", async () => {
  const system = fakeMachine();
  const read = system.read;
  const crops = [];
  system.read = (id, crop) => { crops.push(crop); return read(id, crop); };
  const ui = await open(system);
  crops.length = 0;
  await ui.press("Button");
  // only the Info View's row is read: the device's title's top at 700 points, in a window
  // 1440 points wide
  assert.deepEqual(crops, [{ width: 1440, rect: [0, 696, 240, 18] }]);
});

test("a press clicks the control at the point worked out from the device's frame, last, after a second focus", async () => {
  const system = fakeMachine();
  const ui = await open(system);
  await ui.press("Button");
  const expected = [7, 0 + 1800 / 2 + 15 - 17 + 230, 25 + 1400 / 2 + 14 + 80];
  assert.deepEqual(system.calls, ["focus", ["hover", ...expected], "focus", ["click", ...expected]]);
});

test("a press asks for the device's frame by its title, and fails as the frame's lookup fails, clicking nothing", async () => {
  const asked = [];
  const system = fakeMachine({ device: async (title) => { asked.push(title); return DEVICE; } });
  const ui = await open(system);
  await ui.press("Button");
  assert.deepEqual(asked, [TITLE]);
  const failing = fakeMachine({ device: async () => { throw new DeviceUiError("Device Detail shows 2 devices named x"); } });
  await assert.rejects((await open(failing)).press("Button"), /2 devices named/);
  assert.deepEqual(clicks(failing), []);
});

test("a press on a tab's item goes to its row", async () => {
  const system = fakeMachine({ info: "Tab" });
  const ui = await open(system);
  await ui.press("Tab", "C");
  assert.equal(clicks(system)[0][3], 25 + 1400 / 2 + 14 + 49);
});

test("a press with double or shift hands the helper that gesture, at the same point, after the same checks", async () => {
  const expected = [7, 0 + 1800 / 2 + 15 - 17 + 230, 25 + 1400 / 2 + 14 + 80];
  for (const [options, gesture] of [[{ double: true }, "double"], [{ shift: true }, "shift"], [{}, undefined]]) {
    const system = fakeMachine();
    const ui = await open(system);
    await ui.press("Button", options);
    assert.deepEqual(system.calls, ["focus", ["hover", ...expected], "focus", ["click", ...expected, ...(gesture ? [gesture] : [])]]);
  }
  const system = fakeMachine({ info: "Tab" });
  const ui = await open(system);
  await ui.press("Tab", "C", { double: true });
  assert.deepEqual(clicks(system)[0].slice(3), [25 + 1400 / 2 + 14 + 49, "double"]);
});

test("a timed double-click goes to the helper as one call after the same checks, right and up as dx, dy, and resolves with what it measured (ADR-0023)", async () => {
  const expected = [7, 0 + 1800 / 2 + 15 - 17 + 230, 25 + 1400 / 2 + 14 + 80];
  const system = fakeMachine();
  const ui = await open(system);
  const result = await ui.press("Button", { double: { ms: 400, right: 1.5, up: -2.25, clicks: 1 } });
  assert.deepEqual(system.calls, ["focus", ["hover", ...expected], "focus", ["doubleClick", ...expected, 400, 1.5, 2.25, 1]]);
  assert.deepEqual(result, { gapMs: 400.7, clicks: 1 });
  system.calls.length = 0;
  assert.deepEqual(await ui.press("Button", { double: { ms: 1 } }), { gapMs: 400.7, clicks: 2 });
  assert.deepEqual(system.calls.pop(), ["doubleClick", ...expected, 1, 0, 0, 2]);
  const tab = fakeMachine({ info: "Tab" });
  await (await open(tab)).press("Tab", "C", { double: { ms: 2000, up: 20 } });
  assert.deepEqual(tab.calls.pop().slice(3), [25 + 1400 / 2 + 14 + 49, 2000, 0, -20, 2]);
});

test("a timed double-click is refused before anything moves unless its ms, offset and clicks are within their limits", async () => {
  const system = fakeMachine();
  const ui = await open(system);
  for (const double of [{}, { ms: 0 }, { ms: 2001 }, { ms: 400.5 }, { ms: "400" }, { ms: 400, right: 20.5 }, { ms: 400, up: -21 },
    { ms: 400, right: Number.NaN }, { ms: 400, up: "1" }, { ms: 400, clicks: 3 }, { ms: 400, clicks: 0 }, { ms: 400, down: 1 }]) {
    await assert.rejects(ui.press("Button", { double }),
      /a timed double-click needs double: \{ ms, right, up, clicks \}, whole ms from 1 to 2000, right and up at most 20 points either way, clicks 1 or 2\. Not clicked/);
  }
  for (const double of [400, "400", null]) {
    await assert.rejects(ui.press("Button", { double }), /a timed double-click needs double: \{ ms, right, up, clicks \}/);
  }
  await assert.rejects(ui.press("Button", { double: { ms: 400 }, shift: true }), /a double-click or a Shift-click, not both\. Not clicked/);
  assert.deepEqual(system.calls, []);
});

test("a press refuses double and shift together, and an option it doesn't know, before anything moves", async () => {
  const system = fakeMachine();
  const ui = await open(system);
  await assert.rejects(ui.press("Button", { double: true, shift: true }), /a double-click or a Shift-click, not both\. Not clicked/);
  await assert.rejects(ui.press("Button", { triple: true }), /no option triple \(double, shift\)\. Not clicked/);
  assert.deepEqual(system.calls, []);
});

test("no click when the Info View names something else or nothing", async () => {
  for (const info of ["Something", ""]) {
    const system = fakeMachine({ info });
    const ui = await open(system);
    await assert.rejects(ui.press("Button"), /Not clicked/);
    assert.equal(clicks(system).length, 0);
  }
});

test("no click when Live loses the front after the hover", async () => {
  const system = fakeMachine({
    onFocus: (calls) => { if (calls.filter((c) => c === "focus").length === 2) throw new DeviceUiError("Live isn't frontmost. Not clicked"); },
  });
  const ui = await open(system);
  await assert.rejects(ui.press("Button"), /frontmost/);
  assert.equal(clicks(system).length, 0);
});

test("no click when the hover is refused", async () => {
  const system = fakeMachine();
  system.hover = async () => { throw new DeviceUiError("The window at the point is Finder 3, not 7"); };
  const ui = await open(system);
  await assert.rejects(ui.press("Button"), /Finder/);
  assert.equal(clicks(system).length, 0);
});

test("no click on a control the build lacks or one with no Info View title", async () => {
  const system = fakeMachine();
  const ui = await open(system);
  await assert.rejects(ui.press("Nope"), /no control/);
  await assert.rejects(ui.press("Button Two"), /annotation_name/);
  assert.equal(system.calls.length, 0);
});

test("a press on the click host doesn't ask, and builds nothing ahead of the press", async () => {
  const system = {
    ...fakeMachine(),
    ask: async () => assert.fail("asked on the click host"),
    buildComputerUse: async () => assert.fail("built on the click host"),
  };
  const ui = await open(system);
  await ui.press("Button");
  assert.equal(clicks(system).length, 1);
});

test("a press on another machine builds, asks and shows the border it built, once, before the hover, and clicks after Allow", async () => {
  const system = fakeMachine();
  Object.assign(system, {
    hostname: () => "another-mac",
    buildComputerUse: async () => { system.calls.push("build"); return "border binary"; },
    ask: async () => { system.calls.push("ask"); return true; },
    showComputerUse: async (binary) => { system.calls.push(`border from ${binary}`); },
  });
  const ui = await open(system);
  await ui.press("Button");
  await ui.press("Button");
  assert.deepEqual(system.calls.slice(0, 3), ["build", "ask", "border from border binary"]);
  const times = (name) => system.calls.filter((call) => call === name).length;
  assert.deepEqual([times("build"), times("ask"), times("border from border binary")], [1, 1, 1]);
  assert.equal(clicks(system).length, 2);
});

test("a helper that can't be built fails the press before anyone is asked", async () => {
  const system = fakeMachine();
  Object.assign(system, {
    hostname: () => "another-mac",
    buildComputerUse: async () => { throw new DeviceUiError("swiftc failed"); },
    ask: async () => assert.fail("asked with no helper to click with"),
  });
  await assert.rejects((await open(system)).press("Button"), /swiftc failed/);
  assert.equal(system.calls.length, 0);
});

test("a border that can't be built is left out, and the run asks and clicks without it", async () => {
  const system = fakeMachine();
  Object.assign(system, { hostname: () => "another-mac", ask: async () => true, buildComputerUse: async () => null });
  await (await open(system)).press("Button");
  assert.equal(system.calls.includes("border"), false);
  assert.equal(clicks(system).length, 1);
});

test("the run gives the dialog its border's program, or null when none was built", async () => {
  for (const binary of ["border binary", null]) {
    const system = fakeMachine();
    const told = [];
    Object.assign(system, { hostname: () => "another-mac", buildComputerUse: async () => binary, ask: async (...given) => { told.push(given); return true; } });
    await (await open(system)).press("Button");
    assert.deepEqual(told, [[binary]]);
  }
});

test("after Stop on the pill, no press of the run hovers or clicks again", async () => {
  const system = fakeMachine();
  const stop = stoppable(system);
  const ui = await open(system);
  await ui.press("Button");
  stop();
  const before = system.calls.length;
  await assert.rejects(ui.press("Button"), /stopped from its pill/);
  assert.equal(system.calls.length, before);
  assert.equal(clicks(system).length, 1);
});

test("after Stop on the pill, no press in a plug-in's window clicks", async () => {
  const system = fakePluginMachine();
  const stop = stoppable(system);
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  await window.press("Button");
  stop();
  await assert.rejects(window.press("Button"), /stopped from its pill/);
  assert.equal(clicks(system).length, 1);
});

test("Stop between a press's hover and its click stops the click, and Live isn't brought to the front again", async () => {
  const system = fakeMachine();
  const stop = stoppable(system);
  const hover = system.hover;
  system.hover = async (...args) => { await hover(...args); stop(); };
  const ui = await open(system);
  await assert.rejects(ui.press("Button"), (error) => error instanceof DeviceUiError && /stopped from its pill/.test(error.message));
  assert.equal(clicks(system).length, 0);
  assert.equal(system.calls.at(-1)[0], "hover");
});

// A machine whose read of Live's window, once `slow()` says so, takes until the test ends it,
// or 3 s at most, as a read in Live does, with Stop 50 ms into it. `reading` is that read;
// `finish` ends it.
function slowRead(system, stop, slow) {
  const read = system.read;
  const held = { reading: null, finish: null };
  system.read = (...args) => {
    if (!slow() || held.reading) return read(...args);
    setTimeout(stop, 50);
    const fallback = setTimeout(() => held.finish(), 3000);
    held.reading = new Promise((resolve) => {
      held.finish = () => { clearTimeout(fallback); resolve(); };
    }).then(() => read(...args));
    return held.reading;
  };
  return held;
}

test("Stop during a press's Info View read stops the press at once, not when the read ends", async () => {
  const system = fakeMachine();
  const stop = stoppable(system);
  const hover = system.hover;
  let hovered = false;
  system.hover = async (...args) => { await hover(...args); hovered = true; };
  const held = slowRead(system, stop, () => hovered);
  const ui = await open(system);
  const start = Date.now();
  await assert.rejects(ui.press("Button"), { message: `${STOPPED}. Not clicked` });
  const ms = Date.now() - start;
  held.finish();
  await held.reading;
  assert.ok(ms < 1000, `the press threw ${ms} ms after it started`);
  assert.equal(clicks(system).length, 0);
});

test("a press stopped before it finds the device starts no read", async () => {
  let stop;
  // Stop as Live is brought to the front, before the read that finds the device.
  const system = fakeMachine({ onFocus: () => stop() });
  stop = stoppable(system);
  const read = system.read;
  let reads = 0;
  system.read = (...args) => { reads += 1; return read(...args); };
  const ui = await open(system);
  reads = 0;
  await assert.rejects(ui.press("Button"), { message: `${STOPPED}. Not clicked` });
  assert.equal(reads, 0);
  assert.equal(system.calls.some((call) => call[0] === "hover"), false);
});

test("a press stopped before its Info View read starts none", async () => {
  const system = fakeMachine();
  const stop = stoppable(system);
  const [hover, read] = [system.hover, system.read];
  let reads = 0;
  system.hover = async (...args) => { await hover(...args); stop(); };
  system.read = (...args) => { reads += 1; return read(...args); };
  const ui = await open(system);
  await assert.rejects(ui.press("Button"), { message: `${STOPPED}. Not clicked` });
  assert.equal(reads, 0);
  assert.equal(clicks(system).length, 0);
});

test("Stop that comes while a press brings Live forward is seen by the function the machine is handed, which it calls before it activates Live", async () => {
  const system = fakeMachine();
  const stop = stoppable(system);
  let stopping = false;
  system.focus = async (refuse) => {
    if (stopping) stop();
    refuse();
    system.calls.push("focus");
  };
  const ui = await open(system);
  await ui.press("Button");
  stopping = true;
  const before = system.calls.length;
  await assert.rejects(ui.press("Button"), { message: `${STOPPED}. Live not brought to the front` });
  assert.equal(system.calls.length, before);
});

test("a press and a drag that Stop caught with only the release left reject with that error, which says done", async () => {
  const system = fakeMachine();
  system.click = system.drag = async () => { throw happened(); };
  const ui = await open(system);
  await assert.rejects(ui.press("Button"), isHappened);
  await assert.rejects(ui.drag("Button", { up: 40 }), isHappened);
  const editor = fakePluginMachine();
  editor.clickEditor = editor.dragEditor = editor.dragFileEditor = async () => { throw happened(); };
  const window = await openPluginWindow(slotLive(), PLUGIN, editor);
  await assert.rejects(window.press("Button"), isHappened);
  await assert.rejects(window.drag("Button", { up: 10 }), isHappened);
  await assert.rejects(window.dragFile("Button", { track: 1, scene: 0 }), isHappened);
});

// The machine's calls that never move the pointer or press its button, so need no permit.
const OTHER_CALLS = [
  "hostname", "clickHost", "ask", "buildComputerUse", "showComputerUse", "stopped", "wake", "focus", "window", "windows", "device", "capture", "read",
  "pluginWindow", "editor", "moveEditor", "frontmost", "escape", "escapeIfInFront", "waitForNoModifiers", "giveBack", "captureRect", "readScreen",
];

test("every call of the machine is either one that takes the pointer, which passes permit, or listed as one that never does", () => {
  assert.deepEqual([...MACHINE_CALLS].sort(), [...POINTER_CALLS, ...OTHER_CALLS].sort());
});

test("the module exports nothing that carries a call that takes the pointer, which would skip permit", () => {
  for (const [name, exported] of Object.entries(require("../device-ui.js"))) {
    for (const call of POINTER_CALLS) assert.equal(call in Object(exported), false, `${name}.${call}`);
  }
});

test("the run's click token exists from when it is first asked for, and is never made again: once it is gone the run stays stopped", () => {
  const token = clickToken();
  try {
    assert.equal(fs.existsSync(token), true);
    assert.equal(stopped(), null);
    fs.rmSync(token);
    assert.equal(clickToken(), token);
    assert.equal(fs.existsSync(token), false);
    assert.equal(stopped(), STOPPED);
  } finally {
    // The test's own repair, for the tests after it. A run never does this.
    fs.writeFileSync(token, "");
  }
});

test("a run may click while its token can be read and the token's folder written to, and every loss counts as stopped and says which it was", () => {
  const folderOf = path.dirname;
  for (const [lose, said] of [
    [(token) => fs.rmSync(token), () => STOPPED],
    [(token) => fs.rmSync(folderOf(token), { recursive: true }), (token) => cantTell(`the token's folder ${folderOf(token)} is gone`)],
    [(token) => fs.chmodSync(folderOf(token), 0o500), (token) => cantTell(`the folder ${folderOf(token)} can't be written to, so Stop couldn't remove the token`)],
    [(token) => fs.chmodSync(folderOf(token), 0o600), (token) => cantTell(`the folder ${folderOf(token)} can't be written to, so Stop couldn't remove the token`)],
    [(token) => fs.chmodSync(token, 0o000), (token) => cantTell(`the token ${token} can't be read`)],
  ]) {
    const token = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "device-ui-test-")), "token");
    fs.writeFileSync(token, "");
    try {
      assert.equal(stopped(token), null);
      lose(token);
      assert.equal(stopped(token), said(token));
    } finally {
      if (fs.existsSync(folderOf(token))) fs.chmodSync(folderOf(token), 0o700);
      fs.rmSync(folderOf(token), { recursive: true, force: true });
    }
  }
});

test("a press of a run that can't tell that it wasn't stopped says why, and neither hovers nor clicks", async () => {
  const system = fakeMachine();
  const why = cantTell("the token's folder /tmp/harness-computer-use-1 is gone");
  Object.assign(system, { hostname: () => "another-mac", ask: async () => true, stopped: () => why });
  await assert.rejects((await open(system)).press("Button"), { message: `${why}. Not clicked` });
  assert.deepEqual(system.calls, ["border"]);
});

test("the click host shows no border, and a border that fails to show doesn't stop the clicks", async () => {
  const host = fakeMachine();
  await (await open(host)).press("Button");
  assert.equal(host.calls.includes("border"), false);
  const other = fakeMachine();
  Object.assign(other, { hostname: () => "another-mac", ask: async () => true, showComputerUse: async () => { throw new Error("no window server"); } });
  const warnings = await warningsOf(async () => (await open(other)).press("Button"));
  assert.deepEqual(warnings, ["warn harness-computer-use couldn't show its border: no window server. The run clicks without it"]);
  assert.equal(clicks(other).length, 1);
});

test("no hover or click when the person at another machine doesn't allow it", async () => {
  const system = fakeMachine();
  Object.assign(system, { hostname: () => "another-mac", ask: async () => false });
  const ui = await open(system);
  await assert.rejects(ui.press("Button"), /Clicks in Live on another-mac weren't allowed \(ADR-0006\)\. Not clicked/);
  assert.equal(system.calls.length, 0);
});

test("with no click host set, every machine asks", async () => {
  let asked = 0;
  const system = { ...fakeMachine(), clickHost: () => null, ask: async () => { asked += 1; return true; } };
  const ui = await open(system);
  await ui.press("Button");
  assert.equal(asked, 1);
});

test("runName names a project's check from tests/live, any other script by its file, and inline code not at all", () => {
  assert.equal(runName("/a/repo/tests/live/sub/check.js"), "tests/live/sub/check.js");
  assert.equal(runName("/a/repo/harness/cli.js"), "cli.js");
  assert.equal(runName(null), null);
});

test("runScript is null for code given with -e or -p or on stdin, whatever argument follows it", () => {
  assert.equal(runScript([], ["node", "/a/check.js"]), "/a/check.js");
  assert.equal(runScript([], ["node", "-", "a", "b"]), null);
  assert.equal(runScript([], ["node"]), null);
  assert.equal(runScript(["-e"], ["node", "/tmp/all"]), null);
  assert.equal(runScript(["--eval=1"], ["node"]), null);
  assert.equal(runScript(["-p"], ["node", "x"]), null);
  assert.equal(runScript(["-pe", "1"], ["node", "a", "b"]), null);
  assert.equal(runScript(["--enable-source-maps"], ["node", "/a/check.js"]), "/a/check.js");
});

test("the click host is read from local.json; no file or no key is none", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "device-ui-test-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, "local.json");
  assert.equal(readClickHost(file), null);
  fs.writeFileSync(file, '{"remote": "user@click-mac"}');
  assert.equal(readClickHost(file), null);
  fs.writeFileSync(file, '{"remote": "user@click-mac", "clickHost": "click-mac"}');
  assert.equal(readClickHost(file), "click-mac");
  fs.writeFileSync(file, "{");
  assert.throws(() => readClickHost(file), /local\.json isn't valid JSON/);
});

test("text returns the lines inside a rectangle of the panel, top first", async () => {
  const system = fakeMachine();
  const ui = await open(system);
  assert.deepEqual(await ui.text([0, 0, 190, 160]), ["text"]);
  assert.deepEqual(await ui.text([200, 0, 60, 20]), []);
});

// A stand-in for captureWindow's system: Live's main window is 7, and `capture` writes the
// window's id to the file it is given, or with `writes` false writes nothing, as screencapture
// does when it can't write the file.
const captureSystem = ({ writes = true } = {}) => ({
  wake: async () => {},
  window: async () => ({ id: 7, x: 0, y: 0, w: 800, h: 600 }),
  windows: async () => [{ id: 9, title: "Save", x: 10, y: 10, w: 300, h: 200 }, { id: 7, title: "Set", x: 0, y: 0, w: 800, h: 600 }],
  capture: async (id, file) => { if (writes) fs.writeFileSync(file, `window ${id}`); },
});

const inTempFolder = async (run) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "capture-window-"));
  try {
    await run(folder);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
};

test("captureWindow captures Live's main window, or one of Live's windows by id, and refuses another id", () => inTempFolder(async (folder) => {
  const { captureWindow } = require("../device-ui.js");
  const system = captureSystem();
  const [main, panel, other] = ["main.png", "panel.png", "other.png"].map((name) => path.join(folder, name));
  assert.equal((await captureWindow(main, {}, system)).id, 7);
  assert.equal((await captureWindow(panel, { window: 9 }, system)).title, "Save");
  await assert.rejects(captureWindow(other, { window: 4 }, system), /Live has no window 4 on screen/);
  assert.equal(fs.readFileSync(main, "utf8"), "window 7");
  assert.equal(fs.readFileSync(panel, "utf8"), "window 9");
  assert.deepEqual(fs.readdirSync(folder).sort(), ["main.png", "panel.png"]);
}));

test("captureWindow replaces a file already there", () => inTempFolder(async (folder) => {
  const { captureWindow } = require("../device-ui.js");
  const file = path.join(folder, "live.png");
  fs.writeFileSync(file, "old");
  await captureWindow(file, {}, captureSystem());
  assert.equal(fs.readFileSync(file, "utf8"), "window 7");
  assert.deepEqual(fs.readdirSync(folder), ["live.png"]);
}));

test("captureWindow throws DeviceUiError naming the file when the capture writes nothing, and leaves a file already there as it was", () => inTempFolder(async (folder) => {
  const { captureWindow } = require("../device-ui.js");
  const file = path.join(folder, "live.png");
  const names = (error) => error instanceof DeviceUiError && error.message.includes(file);
  await assert.rejects(captureWindow(file, {}, captureSystem({ writes: false })), names);
  assert.deepEqual(fs.readdirSync(folder), []);
  fs.writeFileSync(file, "old");
  await assert.rejects(captureWindow(file, {}, captureSystem({ writes: false })), names);
  assert.equal(fs.readFileSync(file, "utf8"), "old");
  assert.deepEqual(fs.readdirSync(folder), ["live.png"]);
}));

test("two captures of Live's windows at once, to a.png and a.jpg in one folder, each save their own window", () => inTempFolder(async (folder) => {
  const { captureWindow } = require("../device-ui.js");
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const system = { ...captureSystem(), capture: async (id, file) => { await tick(); fs.writeFileSync(file, `window ${id}`); await tick(); } };
  const [a, b] = [path.join(folder, "a.png"), path.join(folder, "a.jpg")];
  await Promise.all([captureWindow(a, {}, system), captureWindow(b, { window: 9 }, system)]);
  assert.equal(fs.readFileSync(a, "utf8"), "window 7");
  assert.equal(fs.readFileSync(b, "utf8"), "window 9");
  assert.deepEqual(fs.readdirSync(folder).sort(), ["a.jpg", "a.png"]);
}));

test("what a killed window capture wrote is never reported as a later capture of the same file that writes nothing", () => inTempFolder(async (folder) => {
  const { captureWindow } = require("../device-ui.js");
  const file = path.join(folder, "live.png");
  let written;
  const wrote = new Promise((resolve) => { written = resolve; });
  // A capture that never ends stands for a run killed after its picture was written.
  const killed = { ...captureSystem(), capture: async (id, at) => { fs.writeFileSync(at, "stale"); written(at); await new Promise(() => {}); } };
  captureWindow(file, {}, killed);
  const stale = await wrote;
  try {
    await assert.rejects(captureWindow(file, {}, captureSystem({ writes: false })), (error) => error instanceof DeviceUiError && error.message.includes(file));
    assert.equal(fs.existsSync(file), false);
  } finally {
    // The folder the capture that never ends would have removed.
    fs.rmSync(path.dirname(stale), { recursive: true, force: true });
  }
}));

test("a window capture that never ends, as one whose run was killed, is being written in the harness's temp folder, with nothing beside the file", () => inTempFolder(async (folder) => {
  const { captureWindow } = require("../device-ui.js");
  const { inHarnessTemp } = require("../macos.js");
  const file = path.join(folder, "live.png");
  let written;
  const wrote = new Promise((resolve) => { written = resolve; });
  const killed = { ...captureSystem(), capture: async (id, at) => { fs.writeFileSync(at, "partial"); written(at); await new Promise(() => {}); } };
  captureWindow(file, {}, killed);
  const at = await wrote;
  try {
    assert.deepEqual(fs.readdirSync(folder), []);
    assert.equal(inHarnessTemp(at), true);
  } finally {
    if (inHarnessTemp(at)) fs.rmSync(path.dirname(at), { recursive: true, force: true });
  }
}));

test("captureWindow throws DeviceUiError naming the file when its folder is missing or the capture fails, and leaves nothing in the harness's temp folder", () => inTempFolder(async (folder) => {
  const { captureWindow } = require("../device-ui.js");
  const names = (file, reason) => (error) => error instanceof DeviceUiError && error.message.includes(file) && reason.test(error.message);
  const used = [];
  const system = { ...captureSystem(), capture: async (id, at) => { used.push(path.dirname(at)); fs.writeFileSync(at, `window ${id}`); } };
  const missing = path.join(folder, "missing", "live.png");
  await assert.rejects(captureWindow(missing, {}, system), names(missing, /ENOENT/));
  assert.deepEqual(fs.readdirSync(folder), []);
  const file = path.join(folder, "live.png");
  const failing = { ...captureSystem(), capture: async (id, at) => { used.push(path.dirname(at)); throw new DeviceUiError("could not create image from window"); } };
  await assert.rejects(captureWindow(file, {}, failing), names(file, /could not create image from window/));
  assert.deepEqual(fs.readdirSync(folder), []);
  assert.equal(used.length, 2);
  assert.deepEqual(used.filter((at) => fs.existsSync(at)), []);
}));

test("captureWindow saves to a file on another volume than the harness's temp folder, by a copy beside the file, hidden and not named as a picture, that is renamed over it", () => inTempFolder(async (folder) => {
  const { captureWindow } = require("../device-ui.js");
  const file = path.join(folder, "live.png");
  fs.writeFileSync(file, "old");
  const [rename, copy] = [fs.renameSync, fs.copyFileSync];
  const [renamed, copied] = [[], []];
  // The first rename, from the temp folder, fails as one across volumes does.
  fs.renameSync = (from, to) => {
    renamed.push([path.dirname(from) === folder, to]);
    if (renamed.length === 1) throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
    return rename(from, to);
  };
  fs.copyFileSync = (from, to) => {
    copied.push(to);
    return copy(from, to);
  };
  try {
    await captureWindow(file, {}, captureSystem());
  } finally {
    [fs.renameSync, fs.copyFileSync] = [rename, copy];
  }
  assert.deepEqual(renamed, [[false, file], [true, file]]);
  // What a run killed during the copy would leave: beside the file, since only a rename on
  // the file's own volume replaces it whole, but hidden, and no .png.
  assert.equal(copied.length, 1);
  assert.equal(path.dirname(copied[0]), folder);
  assert.match(path.basename(copied[0]), /^\.live\.png\.capturing-[0-9a-f]{8}$/);
  assert.equal(fs.readFileSync(file, "utf8"), "window 7");
  assert.deepEqual(fs.readdirSync(folder), ["live.png"]);
}));

test("a capture of Live's window given no path that writes nothing throws DeviceUiError naming the captures folder, not the hidden one in it, and leaves nothing in the captures folder", () => inTempFolder(async (root) => {
  const { captureWindow } = require("../device-ui.js");
  const { saveCapture } = require("../captures.js");
  const save = () => saveCapture(undefined, { name: "live-window", ext: ".png", root }, (to) => captureWindow(to, {}, captureSystem({ writes: false })));
  await assert.rejects(save(), (error) => error instanceof DeviceUiError && error.message.includes(`${root}${path.sep}2`)
    && !error.message.includes(".unfinished"));
  assert.deepEqual(fs.readdirSync(root), [".unfinished"]);
  assert.deepEqual(fs.readdirSync(path.join(root, ".unfinished")), []);
}));

test("readPanelWidth is the right edge of the rightmost object in presentation", () => {
  assert.equal(readPanelWidth(amxd()), 260);
});

test("pointControls takes each point as a control's centre, and refuses one without x and y", () => {
  const controls = pointControls({ Knob: { x: 50, y: 36, info: "Knob" } });
  assert.deepEqual(controlPoint(controls.get("Knob")), [50, 36]);
  assert.equal(controls.get("Knob").info, "Knob");
  assert.throws(() => pointControls({ Knob: { x: 50 } }), /needs x and y/);
});

test("a press on a device given as points clicks the point from the panel's corner", async () => {
  const system = fakeMachine({ info: "Knob" });
  const ui = await openDeviceUi(fakeLive(), { track: 1, device: 1, controls: { Knob: { x: 50, y: 36, info: "Knob" } } }, system);
  await ui.press("Knob");
  assert.deepEqual(clicks(system), [["click", 7, PANEL.x + 50, PANEL.y + 36]]);
});

test("a plug-in's panel corner is found from its frame as any device's", async () => {
  for (const className of ["AuPluginDevice", "PluginDevice"]) {
    const system = fakeMachine({ info: "Knob" });
    const ui = await openDeviceUi(fakeLive(className), { track: 1, device: 1, controls: { Knob: { x: 50, y: 36, info: "Knob" } } }, system);
    await ui.press("Knob");
    assert.deepEqual(clicks(system), [["click", 7, PANEL.x + 50, PANEL.y + 36]]);
  }
});

test("a point with no Info View title is never clicked", async () => {
  const system = fakeMachine({ info: "Knob" });
  const ui = await openDeviceUi(fakeLive(), { track: 1, device: 1, controls: { Knob: { x: 50, y: 36 } } }, system);
  await assert.rejects(ui.press("Knob"), /no Info View title/);
  assert.equal(system.calls.length, 0);
});

test("with neither build nor controls, a measured device's points come from its class", async () => {
  const system = fakeMachine({ info: "Filter Frequency" });
  const ui = await openDeviceUi(fakeLive("AutoFilter2"), { track: 1, device: 1 }, system);
  await ui.press("Frequency");
  const { x, y } = MEASURED_DEVICES.AutoFilter2.controls.Frequency;
  assert.deepEqual(clicks(system), [["click", 7, PANEL.x + x, PANEL.y + y]]);
  assert.equal(ui.width, MEASURED_DEVICES.AutoFilter2.width);
});

test("with neither build nor controls, a device the harness hasn't measured is refused", async () => {
  await assert.rejects(openDeviceUi(fakeLive("Compressor2"), { track: 1, device: 1 }, fakeMachine()), /no measured points for .* \(Compressor2\)/);
});

// A device whose panel's corner is `x` - 30, `y` pixels into the window's capture (where its
// title's first word was read, before ADR-0020), and where its frame then starts, in points
// from the window's top. The device the other tests press is too low in the window for a
// capture, since its frame, 192 points high, ends 11 points below the window.
const titleAt = (x, y) => ({ device: async () => ({ x: (x + 30) / 2 - 17 - 3, y: 25 + y / 2 + 14 - 18, w: 300, h: 190 }) });
const frameTop = (y) => y / 2 + 14 - 20;

test("capture crops the window to the device's frame, in points from the window's corner, its width from the build", async () => {
  const system = fakeMachine(titleAt(1800, 1300));
  const ui = await open(system);
  await ui.capture("/out/device.png");
  assert.deepEqual(system.calls, [["capture", 7, 1440, [PANEL.x - 5, frameTop(1300), 260 + 22, 192], "/out/device.png"]]);
});

test("capture uses the width given, and refuses a device whose width isn't known", async () => {
  const system = fakeMachine(titleAt(1800, 1300));
  const given = await openDeviceUi(fakeLive(), { track: 1, device: 1, controls: {}, width: 300 }, system);
  await given.capture("/out/device.png");
  assert.equal(system.calls[0][3][2], 300 + 22);
  const unknown = await openDeviceUi(fakeLive(), { track: 1, device: 1, controls: {} }, system);
  await assert.rejects(unknown.capture("/out/device.png"), /give openDeviceUi a width/);
});

test("capture takes a device whose frame ends at the window's edge", async () => {
  // The frame's bottom at 875 points, the window's height.
  const system = fakeMachine(titleAt(1800, 1378));
  await (await open(system)).capture("/out/device.png");
  assert.deepEqual(system.calls.map((call) => call[3][1] + call[3][3]), [875]);
});

test("capture refuses a device whose frame isn't wholly inside Live's window, naming it and saying to bring it into view, and captures nothing", async () => {
  // Below the window's bottom edge, past its right edge, and above its top.
  for (const where of [titleAt(1800, 1400), titleAt(2400, 1300), titleAt(1800, 10)]) {
    const system = fakeMachine(where);
    const ui = await open(system);
    await assert.rejects(ui.capture("/out/device.png"), (error) => error instanceof DeviceUiError
      && error.message === `${TITLE} isn't wholly inside Live's window: bring the whole device into view. Not captured`);
    assert.deepEqual(system.calls, []);
  }
});

const pluginLive = (className = "AuPluginDevice") => {
  const live = {
    sent: [],
    selected: 0,
    send(...message) { this.sent.push(message); },
    sync: async () => {},
    query: async (address) => ({
      "/live/track/get/devices/name": [0, "Plugin"],
      "/live/device/get/class_name": [0, 0, className],
      "/live/track/get/name": [0, "1-MIDI"],
      "/live/view/get/selected_track": [live.selected],
    })[address],
  };
  return live;
};

const EDITOR = { id: 11, x: 40, y: 60, w: 400, h: 139, editor: { x: 40, y: 79, w: 400, h: 120 } };

function fakePluginMachine({ open = false, shown = [EDITOR] } = {}) {
  const calls = [];
  const system = {
    calls,
    hostname: () => "click-mac",
    clickHost: () => "click-mac",
    wake: async () => {},
    buildComputerUse: async () => "border binary",
    showComputerUse: async () => { calls.push("border"); },
    stopped: () => null,
    focus: async () => { calls.push("focus"); },
    pluginWindow: async (action, device) => {
      calls.push(["button", action, device]);
      if (action !== "state") open = action === "open";
      return open;
    },
    editor: async (title) => {
      calls.push(["editor", title]);
      const next = shown.length > 1 ? shown.shift() : shown[0];
      if (!next) throw new DeviceUiError(`The plug-in window ${title} isn't on screen`);
      return next;
    },
    clickEditor: async (title, x, y, size, ...button) => { calls.push(["click", title, x, y, size, ...button]); },
    dragEditor: async (title, x, y, size, dx, dy) => { calls.push(["drag", title, x, y, size, dx, dy]); },
    dragFileEditor: async (title, x, y, size, slot) => { calls.push(["drag file", title, x, y, size, slot]); },
    moveEditor: async (title, x, y) => {
      calls.push(["move", title, x, y]);
      return { ...EDITOR, x, y, editor: { ...EDITOR.editor, x, y: y + 19 } };
    },
    frontmost: async () => "com.example.terminal",
    giveBack: async (id) => { calls.push(["give back", id]); },
    captureRect: async (id, width, rect, file) => { calls.push(["capture", id, width, rect, file]); },
  };
  return system;
}

const { openPluginWindow } = require("../device-ui.js");
const PLUGIN = { track: 0, device: 0, size: [400, 120], controls: { Button: { x: 100, y: 40 } } };

test("openPluginWindow selects the device, opens its window and names it <device>/<track>", async () => {
  const live = pluginLive();
  const system = fakePluginMachine();
  const window = await openPluginWindow(live, PLUGIN, system);
  assert.equal(window.title, "Plugin/1-MIDI");
  assert.deepEqual(live.sent, [["/live/view/set/selected_track", 0], ["/live/view/set/selected_device", 0, 0]]);
  assert.deepEqual(system.calls, [["button", "open", "Plugin"]]);
});

// What a call throws when Live reads another track back as selected than the device's.
const isUnselected = (track, selected) => (error) => error instanceof DeviceUiError
  && error.message === `Track ${track} could not be selected: track ${selected} is`;

test("a plug-in's window isn't opened or closed while Live leaves another track selected", async () => {
  const system = fakePluginMachine();
  await assert.rejects(openPluginWindow(Object.assign(pluginLive(), { selected: 3 }), PLUGIN, system), isUnselected(0, 3));
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  window.live.selected = 3;
  await assert.rejects(window.close(), isUnselected(0, 3));
  assert.deepEqual(system.calls, [["button", "open", "Plugin"]]);
});

test("a device on a track given from the end, as Live takes an index below 0, is pressed once Live reads that track back from the start, and refused on another", async () => {
  const system = fakeMachine({ info: "Knob" });
  const live = Object.assign(fakeLive(), { selected: 7 });
  const ui = await openDeviceUi(live, { track: -1, device: 1, controls: { Knob: { x: 50, y: 36, info: "Knob" } } }, system);
  await ui.press("Knob");
  assert.equal(clicks(system).length, 1);
  live.selected = 6;
  await assert.rejects(ui.press("Knob"), isUnselected(-1, 6));
  assert.equal(clicks(system).length, 1);
});

test("a press, a text read and a capture of a device are refused while Live leaves another track selected, with nothing hovered, read or captured", async () => {
  const system = fakeMachine();
  const ui = await open(system);
  ui.live.selected = 0;
  await assert.rejects(ui.press("Button"), isUnselected(1, 0));
  await assert.rejects(ui.text([0, 0, 10, 10]), isUnselected(1, 0));
  await assert.rejects(ui.capture("/out/device.png"), isUnselected(1, 0));
  assert.deepEqual(system.calls, ["focus"]);
});

test("openPluginWindow refuses a device that isn't a plug-in, a missing device and a bad size", async () => {
  await assert.rejects(openPluginWindow(pluginLive("AutoFilter2"), PLUGIN, fakePluginMachine()), /not a plug-in \(AutoFilter2\)/);
  await assert.rejects(openPluginWindow(pluginLive(), { ...PLUGIN, device: 3 }, fakePluginMachine()), /no device 3/);
  await assert.rejects(openPluginWindow(pluginLive(), { ...PLUGIN, size: [400] }, fakePluginMachine()), /size must be/);
});

test("a press in the editor goes to the helper with the point from the editor's corner and the size", async () => {
  const system = fakePluginMachine();
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  await window.press("Button");
  assert.deepEqual(system.calls.slice(1), ["focus", ["editor", "Plugin/1-MIDI"], ["click", "Plugin/1-MIDI", 100, 40, [400, 120]]]);
});

test("a press waits for the window to show once Live is in front", async () => {
  const system = fakePluginMachine({ shown: [null, EDITOR] });
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  await window.press("Button");
  assert.equal(system.calls.filter((call) => call[0] === "editor").length, 2);
  assert.equal(clicks(system).length, 1);
});

test("no press without a size, on an unknown control, or when the person at another machine says no", async () => {
  const system = fakePluginMachine();
  const sizeless = await openPluginWindow(pluginLive(), { ...PLUGIN, size: undefined }, system);
  await assert.rejects(sizeless.press("Button"), /give openPluginWindow a size/);
  await assert.rejects(sizeless.press("Nope"), /no control named Nope/);
  Object.assign(system, { hostname: () => "another-mac", ask: async () => false });
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  await assert.rejects(window.press("Button"), /weren't allowed/);
  assert.equal(clicks(system).length, 0);
});

test("capture crops to the editor, in points from the window's corner, gives the front back and resolves with the size", async () => {
  const system = fakePluginMachine();
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  assert.deepEqual(await window.capture("/out/editor.png"), { w: 400, h: 120 });
  assert.deepEqual(system.calls.slice(-2), [["capture", 11, 400, [0, 19, 400, 120], "/out/editor.png"], ["give back", "com.example.terminal"]]);
});

const gaveBack = (system) => system.calls.filter((call) => call[0] === "give back").map((call) => call[1]);

test("after Stop, a capture of a plug-in's window throws as stopped: Live isn't brought to the front, and the front is given back to no app", async () => {
  const system = fakePluginMachine();
  const stop = stoppable(system);
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  stop();
  await assert.rejects(window.capture("/out/editor.png"), (error) => error instanceof DeviceUiError && /stopped from its pill/.test(error.message));
  assert.equal(system.calls.includes("focus"), false);
  assert.equal(system.calls.some((call) => call[0] === "capture"), false);
  assert.deepEqual(gaveBack(system), []);
});

test("a capture gives the front back when it fails once Live is in front, and to no app when Live couldn't be brought there", async () => {
  const behind = fakePluginMachine();
  behind.focus = async () => { throw new DeviceUiError("Live isn't frontmost. Not clicked"); };
  await assert.rejects((await openPluginWindow(pluginLive(), PLUGIN, behind)).capture("/out/editor.png"), /isn't frontmost/);
  assert.deepEqual(gaveBack(behind), []);

  const unread = fakePluginMachine();
  unread.captureRect = async () => { throw new DeviceUiError("could not create image from window"); };
  await assert.rejects((await openPluginWindow(pluginLive(), PLUGIN, unread)).capture("/out/editor.png"), /could not create image/);
  assert.deepEqual(gaveBack(unread), ["com.example.terminal"]);
});

// Runs `body` on the machine itself, with a stand-in for its helper and for what it asks of
// macOS: `activate` takes the place of macos.js's.
async function withMachine(activate, body) {
  const real = { frontmostApp: mac.frontmostApp, giveBackFront: mac.giveBackFront, activate: mac.activate };
  Object.assign(mac, { frontmostApp: async () => "com.example.terminal", giveBackFront: async () => {}, activate });
  try {
    return await withHelper([`echo '{"open": true}'`], body);
  } finally {
    Object.assign(mac, real);
  }
}

test("the machine hands the function that refuses once the run is stopped on to the activation of Live", async () => {
  const token = clickToken();
  let activated = false;
  // As in macos.js, which calls the function just before it tells Live to activate. Here Stop
  // has come by then.
  const activate = async ({ refuse }) => {
    fs.rmSync(token);
    refuse();
    activated = true;
  };
  try {
    await withMachine(activate, async () => {
      const window = await openPluginWindow(pluginLive(), PLUGIN);
      await assert.rejects(window.capture("/out/editor.png"), { message: `${STOPPED}. Live not brought to the front` });
    });
    assert.equal(activated, false);
  } finally {
    fs.writeFileSync(token, "");
  }
});

test("a capture of a plug-in's window brings Live to the front without asking to click", async () => {
  const system = fakePluginMachine();
  Object.assign(system, { hostname: () => "another-mac", ask: async () => assert.fail("asked to click for a capture") });
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  await window.capture("/out/editor.png");
  assert.equal(system.calls.includes("focus"), true);
});

test("close asks the helper to close the window", async () => {
  const system = fakePluginMachine();
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  await window.close();
  assert.deepEqual(system.calls.at(-1), ["button", "close", "Plugin"]);
});

test("a drag goes from the control's point after the Info View check, up as negative dy", async () => {
  const system = fakeMachine();
  const ui = await open(system);
  await ui.drag("Button", { up: 40 });
  const point = [7, 0 + 1800 / 2 + 15 - 17 + 230, 25 + 1400 / 2 + 14 + 80];
  assert.deepEqual(system.calls, ["focus", ["hover", ...point], "focus", ["drag", ...point, 0, -40]]);
});

test("no drag when the Info View names something else", async () => {
  const system = fakeMachine({ info: "Something" });
  const ui = await open(system);
  await assert.rejects(ui.drag("Button", { up: 40 }), /Not clicked/);
  assert.equal(system.calls.some((call) => call[0] === "drag"), false);
});

test("a drag that is under 1 point, too long or a fraction of a point is refused before the pointer moves", async () => {
  const system = fakeMachine();
  const ui = await open(system);
  for (const distance of [{}, { up: 0, right: 0 }, { up: 401 }, { right: -500 }, { up: Number.NaN },
    { up: 0.4 }, { right: -0.9 }, { up: -1e-15 }, { up: 0.5, right: 0.5 }, { up: 1.4 }, { up: 10.5 }, { right: 7.5, up: -3 }]) {
    await assert.rejects(ui.drag("Button", distance), /in whole points, at least 1 on the longer axis and at most 400 on either\. Not dragged/);
  }
  assert.equal(system.calls.length, 0);
});

// Max's own controls ignore a drag that stays under 4 points from the press (live-notes.md).
test("a drag that stays under 4 points from the press is refused on a number box and a dial, and not on a slider or another control", async () => {
  const { box } = button("Button", [200, 70, 60, 20], "Button");
  const build = (maxclass) => amxd(Buffer.from(JSON.stringify({ patcher: { boxes: [{ box: { ...box, maxclass } }] } }) + "\0"));
  for (const maxclass of ["live.numbox", "live.dial"]) {
    const system = fakeMachine();
    const ui = await open(system, build(maxclass));
    for (const [distance, options] of [[{ up: 3 }], [{ up: -1 }], [{ right: 2, up: -3 }], [{ up: 2 }, { hold: 200, then: { up: 1 } }],
      [{ up: 3 }, { after: { click: "Button Two", ms: 150 } }]]) {
      await assert.rejects(ui.drag("Button", distance, options), (error) => error instanceof DeviceUiError
        && error.message === `Button is a ${maxclass}, which ignores a drag that stays under 4 points from the press. Not dragged`);
    }
    assert.deepEqual(system.calls, []);
    for (const [distance, options] of [[{ up: 4 }], [{ up: -3, right: 3 }], [{ up: 2 }, { hold: 200, then: { up: 2 } }]]) await ui.drag("Button", distance, options);
    assert.equal(system.calls.filter((call) => call[0] === "drag").length, 3);
  }
  for (const maxclass of ["live.slider", "live.text"]) {
    const system = fakeMachine();
    await (await open(system, build(maxclass))).drag("Button", { up: 1 });
    assert.equal(system.calls.filter((call) => call[0] === "drag").length, 1);
  }
});

// Max's number box and dial turn with a drag's vertical part only (live-notes.md).
test("a drag with no vertical part is refused on a number box and a dial, and not on a slider or another control", async () => {
  const { box } = button("Button", [200, 70, 60, 20], "Button");
  const build = (maxclass) => amxd(Buffer.from(JSON.stringify({ patcher: { boxes: [{ box: { ...box, maxclass } }] } }) + "\0"));
  for (const maxclass of ["live.numbox", "live.dial"]) {
    const system = fakeMachine();
    const ui = await open(system, build(maxclass));
    for (const [distance, options] of [[{ right: 10 }], [{ right: -4 }], [{ right: 5 }, { hold: 200, then: { right: 5 } }],
      [{ right: 10 }, { after: { click: "Button Two", ms: 150 } }]]) {
      await assert.rejects(ui.drag("Button", distance, options), (error) => error instanceof DeviceUiError
        && error.message === `Button is a ${maxclass}, which a drag with no vertical part doesn't turn. Not dragged`);
    }
    assert.deepEqual(system.calls, []);
    for (const [distance, options] of [[{ right: 10, up: 1 }], [{ right: 5 }, { hold: 200, then: { right: 5, up: -4 } }]]) await ui.drag("Button", distance, options);
    assert.equal(system.calls.filter((call) => call[0] === "drag").length, 2);
  }
  for (const maxclass of ["live.slider", "live.text"]) {
    const system = fakeMachine();
    await (await open(system, build(maxclass))).drag("Button", { right: 10 });
    assert.equal(system.calls.filter((call) => call[0] === "drag").length, 1);
  }
});

test("a held drag goes to the helper as one drag with its hold and its second move, up as negative dy (ADR-0021)", async () => {
  const system = fakeMachine();
  const ui = await open(system);
  await ui.drag("Button", { right: 12, up: 1 }, { hold: 400, then: { right: 3, up: 2 } });
  const point = [7, 0 + 1800 / 2 + 15 - 17 + 230, 25 + 1400 / 2 + 14 + 80];
  assert.deepEqual(system.calls, ["focus", ["hover", ...point], "focus", ["drag", ...point, 12, -1, "hold", 400, 3, -2]]);
});

test("a held drag whose hold or second move a drag can't make is refused before the pointer moves", async () => {
  const system = fakeMachine();
  const ui = await open(system);
  for (const hold of [0, 2001, 400.5, -1, Number.NaN, "400", undefined]) {
    await assert.rejects(ui.drag("Button", { up: 5 }, { hold, then: { up: 5 } }), /hold in whole ms, from 1 to 2000, and then, the move after it\. Not dragged/);
  }
  for (const then of [undefined, null, 5]) {
    await assert.rejects(ui.drag("Button", { up: 5 }, { hold: 400, then }), /then, the move after the hold, as \{ up, right \}\. Not dragged/);
  }
  for (const then of [{}, { up: 0.5 }, { right: 401 }]) {
    await assert.rejects(ui.drag("Button", { up: 5 }, { hold: 400, then }), /in whole points, at least 1 on the longer axis and at most 400 on either\. Not dragged/);
  }
  await assert.rejects(ui.drag("Button", { up: 5 }, { hold: 400, then: { up: 5 }, wait: 100 }), /takes \{ hold, then, after \}, not wait\. Not dragged/);
  await assert.rejects(ui.drag("Button", { up: 5 }, null), /hold in whole ms/);
  assert.equal(system.calls.length, 0);
});

test("a plug-in's window refuses every option but { right: true } before the pointer moves", async () => {
  const system = fakePluginMachine();
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  const before = system.calls.length;
  const options = [{ double: true }, { shift: true }, { double: { ms: 400 } }, { right: true, double: true }, { right: "yes" }, { right: false },
    {}, { right: undefined }, null, 0, 2, true, false, "", "right", [], [true], Object.assign([], { right: true })];
  for (const option of options) {
    await assert.rejects(window.press("Button", option), /takes a plain click or \{ right: true \}, not a double-click or a Shift-click \(ADR-0019, ADR-0023, ADR-0024\)\. Not clicked/);
  }
  assert.equal(system.calls.length, before);
});

test("a right-click in the editor goes to the helper as a click with the right button; no option is a plain click", async () => {
  const system = fakePluginMachine();
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  await window.press("Button", { right: true });
  await window.press("Button");
  assert.deepEqual(clicks(system), [["click", "Plugin/1-MIDI", 100, 40, [400, 120], "right"], ["click", "Plugin/1-MIDI", 100, 40, [400, 120]]]);
});

test("a plug-in's window refuses a held drag before the pointer moves", async () => {
  const system = fakePluginMachine();
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  const before = system.calls.length;
  await assert.rejects(window.drag("Button", { up: 5 }, { hold: 400, then: { up: 5 } }), /of one move only, not a held one \(ADR-0021\) or one after a click \(ADR-0022\)\. Not dragged/);
  await assert.rejects(window.drag("Button", { up: 5 }, { after: { click: "Button", ms: 150 } }), /or one after a click \(ADR-0022\)\. Not dragged/);
  assert.equal(system.calls.length, before);
});

test("moveTo brings Live to the front, moves the window through the helper and resolves with where it then is", async () => {
  const system = fakePluginMachine();
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  const moved = await window.moveTo({ x: 900, y: 500 });
  assert.deepEqual(system.calls.slice(1), ["focus", ["editor", "Plugin/1-MIDI"], ["move", "Plugin/1-MIDI", 900, 500]]);
  assert.deepEqual([moved.x, moved.y, moved.editor.x, moved.editor.y], [900, 500, 900, 519]);
});

test("moveTo refuses a place that isn't { x, y } in whole points before anything is asked of Live", async () => {
  const system = fakePluginMachine();
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  const before = system.calls.length;
  for (const place of [undefined, null, {}, { x: 1 }, { y: 1 }, { x: 1.5, y: 2 }, { x: "1", y: 2 }, { x: NaN, y: 2 }, { x: 1, y: 2, w: 3 }]) {
    await assert.rejects(window.moveTo(place), /needs \{ x, y \}, its top left in whole points on the screen\. Not moved/);
  }
  assert.equal(system.calls.length, before);
});

test("moveTo asks the person at another machine nothing, since it moves no pointer", async () => {
  const system = fakePluginMachine();
  Object.assign(system, { hostname: () => "another-mac", ask: async () => false });
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  await window.moveTo({ x: 10, y: 40 });
  assert.deepEqual(system.calls.at(-1), ["move", "Plugin/1-MIDI", 10, 40]);
});

test("after Stop, moveTo throws as stopped: Live isn't brought to the front, and the window isn't moved", async () => {
  const system = fakePluginMachine();
  const stop = stoppable(system);
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  stop();
  await assert.rejects(window.moveTo({ x: 10, y: 40 }), /stopped from its pill/);
  assert.equal(system.calls.includes("focus"), false);
  assert.equal(system.calls.some((call) => call[0] === "move"), false);
});

test("Stop while moveTo waits for the window throws as stopped, and the window isn't moved", async () => {
  const system = fakePluginMachine();
  const stop = stoppable(system);
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  const editor = system.editor;
  system.editor = async (title) => {
    stop();
    return editor(title);
  };
  await assert.rejects(window.moveTo({ x: 900, y: 500 }), /stopped from its pill: this run clicks no more\. Not moved/);
  assert.equal(system.calls.some((call) => call[0] === "move"), false);
});

// A set whose tracks and scenes have the names given, by index, for a file drag's slot, with
// a clip in the slots `full` lists as [track, scene].
function slotLive({ tracks = ["1-MIDI", "Drop"], scenes = ["", "", "Verse"], full = [] } = {}) {
  const live = pluginLive();
  const query = live.query;
  live.query = async (address, index, scene) => {
    if (address === "/live/track/get/name" && index > 0) return [index, tracks[index]];
    if (address === "/live/scene/get/name") return [index, scenes[index]];
    if (address === "/live/song/get/track_names") return tracks;
    if (address === "/live/clip_slot/get/has_clip") return [index, scene, full.some(([t, s]) => t === index && s === scene)];
    return query(address, index);
  };
  return live;
}

test("a file drag goes to the helper with the point in the editor, its size, and the title Live gives the empty clip slot", async () => {
  const system = fakePluginMachine();
  const window = await openPluginWindow(slotLive(), PLUGIN, system);
  await window.dragFile("Button", { track: 1, scene: 1 });
  await window.dragFile("Button", { track: 1, scene: 2 });
  assert.deepEqual(system.calls.filter((call) => call[0] === "drag file"), [
    ["drag file", "Plugin/1-MIDI", 100, 40, [400, 120], "in track Drop, scene 2"],
    ["drag file", "Plugin/1-MIDI", 100, 40, [400, 120], "in track Drop, scene 3 Verse"],
  ]);
});

test("a file drag refuses a target that isn't { track, scene } as indices, or a track or scene the set lacks, before the pointer moves", async () => {
  const system = fakePluginMachine();
  const window = await openPluginWindow(slotLive(), PLUGIN, system);
  const before = system.calls.length;
  for (const target of [undefined, null, {}, { track: 1 }, { scene: 0 }, { track: -1, scene: 0 }, { track: 1.5, scene: 0 }, { track: "1", scene: 0 },
    { track: 1, scene: 0, x: 3 }]) {
    await assert.rejects(window.dragFile("Button", target), /needs \{ track, scene \}, the indices of the clip slot to drop on\. Not dragged/);
  }
  await assert.rejects(window.dragFile("Button", { track: 5, scene: 0 }), /no track 5\. Not dragged/);
  await assert.rejects(window.dragFile("Button", { track: 1, scene: 7 }), /no scene 7\. Not dragged/);
  assert.equal(system.calls.filter((call) => call[0] === "drag file").length, 0);
  assert.equal(system.calls.slice(before).filter((call) => call === "focus").length, 0);
});

test("a file drag refuses a clip slot that holds a clip, or one whose track shares its name, empty namesake or not, before the pointer moves", async () => {
  const system = fakePluginMachine();
  const full = await openPluginWindow(slotLive({ full: [[1, 1]] }), PLUGIN, system);
  const before = system.calls.length;
  await assert.rejects(full.dragFile("Button", { track: 1, scene: 1 }), /The clip slot of track 1, scene 1 holds a clip: drop on an empty one\. Not dragged/);
  const twins = await openPluginWindow(slotLive({ tracks: ["1-MIDI", "Drop", "Drop"], full: [[1, 1]] }), PLUGIN, system);
  for (const track of [1, 2]) {
    await assert.rejects(twins.dragFile("Button", { track, scene: 1 }), /2 tracks are named Drop, so the clip slot can't be told from theirs: rename track \d\. Not dragged/);
  }
  assert.equal(system.calls.filter((call) => call[0] === "drag file").length, 0);
  assert.equal(system.calls.slice(before).filter((call) => call === "focus").length, 0);
  await full.dragFile("Button", { track: 1, scene: 0 });
  assert.equal(system.calls.filter((call) => call[0] === "drag file").length, 1);
});

// Two controls at points, each with its Info View title, which the fake reads after a hover
// over it.
const TWO = { Click: { x: 20, y: 10, info: "Click" }, Drag: { x: 60, y: 30, info: "Drag" } };
async function openTwo(system) {
  const hoveredOver = () => {
    const hover = system.calls.filter((call) => call[0] === "hover").pop();
    return hover && hover[2] === PANEL.x + TWO.Click.x ? "Click" : "Drag";
  };
  system.read = async () => ({ width: 2880, lines: [line(hoveredOver(), 26, 1400)] });
  return openDeviceUi(fakeLive(), { track: 1, device: 1, controls: TWO }, system);
}

test("a drag after a click checks both controls, the drag's first, then goes to the helper as one call and resolves with the time it measured (ADR-0022)", async () => {
  const system = fakeMachine();
  const ui = await openTwo(system);
  const result = await ui.drag("Drag", { right: 12, up: 1 }, { after: { click: "Click", ms: 150 }, hold: 400, then: { right: 3, up: 2 } });
  const drag = [PANEL.x + 60, PANEL.y + 30];
  const click = [PANEL.x + 20, PANEL.y + 10];
  assert.deepEqual(system.calls, ["focus", ["hover", 7, ...drag], "focus", "focus", ["hover", 7, ...click], "focus",
    ["clickDrag", 7, ...click, 150, ...drag, 12, -1, "hold", 400, 3, -2]]);
  assert.deepEqual(result, { gapMs: 151.2 });
  system.calls.length = 0;
  await ui.drag("Drag", { up: 5 }, { after: { click: "Click", ms: 1 } });
  assert.deepEqual(system.calls.pop(), ["clickDrag", 7, ...click, 1, ...drag, 0, -5]);
});

test("a drag after a click is refused before the pointer moves unless after is { click, ms } with whole ms from 1 to 2000 and another control", async () => {
  const system = fakeMachine();
  const ui = await openTwo(system);
  for (const after of [null, 5, {}, { click: "Click" }, { ms: 150 }, { click: "", ms: 150 }, { click: "Click", ms: 0 }, { click: "Click", ms: 2001 },
    { click: "Click", ms: 150.5 }, { click: "Click", ms: "150" }, { click: "Click", ms: 150, wait: 1 }]) {
    await assert.rejects(ui.drag("Drag", { up: 5 }, { after }), /after: \{ click, ms \}, the control to click and whole ms from 1 to 2000\. Not dragged/);
  }
  await assert.rejects(ui.drag("Drag", { up: 5 }, { after: { click: "Drag", ms: 150 } }), /clicks another control than Drag\. Not dragged/);
  await assert.rejects(ui.drag("Drag", { up: 5 }, { after: { click: "Click", ms: 150 }, hold: 400 }), /then, the move after the hold/);
  await assert.rejects(ui.drag("Drag", { up: 5 }, { after: { click: "Click", ms: 150 }, wait: 1 }), /takes \{ hold, then, after \}, not wait/);
  await assert.rejects(ui.drag("Drag", {}, { after: { click: "Click", ms: 150 } }), /in whole points/);
  assert.equal(system.calls.length, 0);
});

test("a drag after a click is refused before the click when the click's control isn't named in the Info View", async () => {
  const system = fakeMachine();
  const ui = await openTwo(system);
  system.read = async () => ({ width: 2880, lines: [line("Drag", 26, 1400)] });
  await assert.rejects(ui.drag("Drag", { up: 5 }, { after: { click: "Click", ms: 150 } }), /The Info View reads "Drag" over Click, expected "Click".*Not clicked/);
  assert.equal(system.calls.some((call) => call[0] === "clickDrag"), false);
});

test("a drag after a click is refused when the device moved between the two checks", async () => {
  let n = 0;
  const system = fakeMachine({ device: async () => (n++ === 0 ? DEVICE : { ...DEVICE, y: DEVICE.y + 40 }) });
  const ui = await openTwo(system);
  await assert.rejects(ui.drag("Drag", { up: 5 }, { after: { click: "Click", ms: 150 } }), /moved between the checks of Drag and Click\. Not clicked/);
  assert.equal(system.calls.some((call) => call[0] === "clickDrag"), false);
});

test("a drag in a plug-in's editor goes to the helper with the point, the size and right, down", async () => {
  const system = fakePluginMachine();
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  await window.drag("Button", { right: -60, up: 10 });
  assert.deepEqual(system.calls.at(-1), ["drag", "Plugin/1-MIDI", 100, 40, [400, 120], -60, -10]);
});

test("after Stop on the pill, no drag", async () => {
  const system = fakePluginMachine();
  const stop = stoppable(system);
  const window = await openPluginWindow(pluginLive(), PLUGIN, system);
  await window.drag("Button", { up: 10 });
  stop();
  await assert.rejects(window.drag("Button", { up: 10 }), /stopped from its pill/);
  assert.equal(system.calls.filter((call) => call[0] === "drag").length, 1);
});

// A device whose menu control opens a window of its own, as a Live chooser does.
function menuMachine(rows, { opens = true } = {}) {
  const system = fakeMachine({ info: "Menu" });
  const menu = { id: 9, title: "", layer: 101, x: 600, y: 900, w: 88, h: 122 };
  let open = false;
  Object.assign(system, {
    windows: async () => (open ? [menu, { ...WINDOW, layer: 0 }] : [{ ...WINDOW, layer: 0 }]),
    click: async (id, x, y) => { system.calls.push(["click", id, x, y]); if (id === 7 && opens) open = true; },
    escape: async () => { system.calls.push("escape"); },
    escapeIfInFront: async () => { system.calls.push("escapeIfInFront"); },
    waitForNoModifiers: async (ms) => { system.calls.push(["waitForNoModifiers", ms]); return true; },
  });
  const read = system.read;
  system.read = async (id) => (id === 9 ? { width: 176, lines: rows } : read(id));
  return system;
}

// A menu's row as text recognition reads it: its words, each with its left edge in pixels.
const row = (y, ...words) => ({
  text: words.map(([text]) => text).join(" "), x: words[0][1], y, w: 160, h: 24,
  words: words.map(([text, x]) => ({ text, x })),
});
// As read from a chooser's menu in Live, 176 pixels wide: each icon a word left of the column
// the rows' texts start in, and one row's icon not read.
const MENU_ROWS = [
  row(4, ["N", 10], ["Sine", 47.5]),
  row(34, ["Saw", 46.4]),
  row(184, ["w", 8], ["Wander", 48.5]),
  row(214, ["JF", 8], ["S&", 45.5], ["H", 85.5]),
];

test("choose opens the menu after the Info View check and clicks the row reading the item", async () => {
  const system = menuMachine(MENU_ROWS);
  const ui = await openDeviceUi(fakeLive(), { track: 1, device: 1, controls: { Menu: { x: 10, y: 10, info: "Menu" } } }, system);
  await ui.choose("Menu", "Wander");
  assert.deepEqual(clicks(system).at(-1), ["click", 9, 600 + 88 / 2, 900 + (184 + 12) / 2]);
  assert.equal(clicks(system).length, 2);
});

test("choose closes the menu and clicks nothing more when no row, or two, read the item", async () => {
  for (const rows of [MENU_ROWS, [...MENU_ROWS, row(244, ["Wander", 47])]]) {
    const system = menuMachine(rows);
    const ui = await openDeviceUi(fakeLive(), { track: 1, device: 1, controls: { Menu: { x: 10, y: 10, info: "Menu" } } }, system);
    await assert.rejects(ui.choose("Menu", rows === MENU_ROWS ? "Triangle" : "Wander"), /Not chosen/);
    assert.equal(clicks(system).length, 1);
    assert.equal(system.calls.at(-1), "escape");
  }
});

test("choose refuses when no menu opens", async () => {
  const system = menuMachine(MENU_ROWS, { opens: false });
  const ui = await openDeviceUi(fakeLive(), { track: 1, device: 1, controls: { Menu: { x: 10, y: 10, info: "Menu" } } }, system);
  await assert.rejects(ui.choose("Menu", "Wander"), /No menu opened/);
});

const openMenu = (system) => openDeviceUi(fakeLive(), { track: 1, device: 1, controls: { Menu: { x: 10, y: 10, info: "Menu" } } }, system);

// Chooses `item` from a menu reading `rows`, and resolves with the y of the row clicked.
async function chosenRow(rows, item) {
  const system = menuMachine(rows);
  await (await openMenu(system)).choose("Menu", item);
  assert.equal(clicks(system).length, 2);
  return (clicks(system).at(-1)[3] - 900) * 2 - 12;
}

test("choose takes a row's text from the column the rows' texts start in, leaving out the icon left of it", async () => {
  const refused = menuMachine(MENU_ROWS);
  await assert.rejects((await openMenu(refused)).choose("Menu", "H"), /0 items reading "H"/);
  assert.equal(clicks(refused).length, 1);
  for (const [item, y] of [["Sine", 4], ["Saw", 34], ["Wander", 184], ["S& H", 214]]) {
    assert.equal(await chosenRow(MENU_ROWS, item), y);
  }
});

test("choose never takes the start of a row's own text as its icon, however short", async () => {
  const rows = [
    row(4, ["N", 10], ["Sine", 47.5]),
    row(34, ["w", 8], ["Wander", 48.5]),
    row(64, ["S&", 45.5], ["H", 85.5]),
    row(94, ["Hi", 46], ["Shelf", 70]),
  ];
  for (const item of ["H", "Shelf"]) {
    const system = menuMachine(rows);
    await assert.rejects((await openMenu(system)).choose("Menu", item), new RegExp(`0 items reading "${item}"`));
    assert.equal(clicks(system).length, 1);
  }
  assert.equal(await chosenRow(rows, "S& H"), 64);
  assert.equal(await chosenRow(rows, "Hi Shelf"), 94);
});

test("choose leaves out an icon whatever it reads: three characters, two words, or close to the text", async () => {
  const rows = [
    row(4, ["==>", 8], ["Ramp", 48], ["Down", 108]),
    row(34, ["-", 9], ["1", 20], ["Ramp", 48.5], ["Up", 109]),
    row(64, ["•", 35.9], ["Triangle", 46.9]),
    row(94, ["Saw", 43.9]),
  ];
  for (const [item, y] of [["Ramp Down", 4], ["Ramp Up", 34], ["Triangle", 64], ["Saw", 94]]) {
    assert.equal(await chosenRow(rows, item), y);
  }
});

test("choose finds the texts' column when every icon is read and when the menu has none", async () => {
  const icons = [row(4, ["/", 10], ["Sine", 47.5]), row(34, ["^", 11.9], ["Triangle", 47.6]), row(64, ["1", 16], ["Saw", 48.5])];
  assert.equal(await chosenRow(icons, "Triangle"), 34);
  const plain = [row(4, ["Low", 46], ["Pass", 80]), row(34, ["Band", 46], ["Pass", 92]), row(64, ["Notch", 46])];
  assert.equal(await chosenRow(plain, "Low Pass"), 4);
  const system = menuMachine(plain);
  await assert.rejects((await openMenu(system)).choose("Menu", "Pass"), /0 items reading "Pass"/);
});

test("choose closes the menu when its read fails or its item's click is refused", async () => {
  const reading = menuMachine(MENU_ROWS);
  const read = reading.read;
  reading.read = async (id) => { if (id === 9) throw new DeviceUiError("could not create image from window"); return read(id); };
  await assert.rejects((await openMenu(reading)).choose("Menu", "Wander"), /could not create image/);
  assert.equal(reading.calls.at(-1), "escape");

  const clicking = menuMachine(MENU_ROWS);
  const click = clicking.click;
  clicking.click = async (id, x, y) => { if (id === 9) throw new DeviceUiError("The window at the point is Finder 3, not 9"); return click(id, x, y); };
  await assert.rejects((await openMenu(clicking)).choose("Menu", "Wander"), /Finder 3/);
  assert.equal(clicking.calls.at(-1), "escape");
});

test("choose refuses a missing item before anything is clicked", async () => {
  const system = menuMachine(MENU_ROWS);
  const ui = await openMenu(system);
  for (const item of [undefined, "", 3]) {
    await assert.rejects(ui.choose("Menu", item), (error) => error instanceof DeviceUiError && /Not clicked/.test(error.message));
  }
  assert.equal(system.calls.length, 0);
});

test("Stop while choose reads the menu leaves its closing to the one call that types Escape only if Live is in front, without bringing Live forward", async () => {
  const system = menuMachine(MENU_ROWS);
  const stop = stoppable(system);
  const read = system.read;
  system.read = async (id) => { if (id === 9) stop(); return read(id); };
  await assert.rejects((await openMenu(system)).choose("Menu", "Wander"), /stopped from its pill/);
  assert.equal(clicks(system).length, 1);
  assert.equal(system.calls.at(-1), "escapeIfInFront");
  assert.equal(system.calls.includes("escape"), false);
});

test("after Stop, the Escape that closes choose's menu waits until no modifier key is held, 2 s at most, is left out with a warning if one still is, and is typed with a warning if they can't be read", async () => {
  const cases = [
    { wait: async () => true, typed: true, warnings: [] },
    { wait: async () => false, typed: false,
      warnings: ["warn harness-computer-use didn't type Escape to close the menu: a modifier key was still held after 2000 ms. The menu may stay open"] },
    { wait: async () => { throw new Error("osascript failed"); }, typed: true,
      warnings: ["warn harness-computer-use couldn't read the modifier keys (osascript failed). Escape typed to close the menu"] },
  ];
  for (const { wait, typed, warnings: expected } of cases) {
    const system = menuMachine(MENU_ROWS);
    system.waitForNoModifiers = async (ms) => { system.calls.push(["waitForNoModifiers", ms]); return wait(); };
    const stop = stoppable(system);
    const read = system.read;
    system.read = async (id) => { if (id === 9) stop(); return read(id); };
    const warnings = await warningsOf(async () => {
      await assert.rejects((await openMenu(system)).choose("Menu", "Wander"), /stopped from its pill/);
    });
    assert.deepEqual(system.calls.slice(typed ? -2 : -1), [["waitForNoModifiers", 2000], ...(typed ? ["escapeIfInFront"] : [])]);
    assert.deepEqual(warnings, expected);
  }
});

test("Stop that comes while Live is brought forward for the Escape that closes choose's menu leaves the closing to that one call", async () => {
  const system = menuMachine(MENU_ROWS);
  const stop = stoppable(system);
  // As on the machine, which calls the function it is handed before it activates Live or types.
  system.escape = async (refuse) => { stop(); refuse(); system.calls.push("escape"); };
  const warnings = await warningsOf(async () => {
    await assert.rejects((await openMenu(system)).choose("Menu", "Triangle"), /0 items reading "Triangle"/);
  });
  assert.deepEqual(warnings, []);
  assert.equal(system.calls.at(-1), "escapeIfInFront");
  assert.equal(system.calls.includes("escape"), false);
});

test("Stop that catches choose's opening click with only its release left: the click throws done, and the menu it opened is closed without bringing Live forward", async () => {
  const system = menuMachine(MENU_ROWS);
  const stop = stoppable(system);
  const click = system.click;
  system.click = async (...args) => { await click(...args); stop(); throw happened(); };
  await assert.rejects((await openMenu(system)).choose("Menu", "Wander"), isHappened);
  assert.deepEqual(clicks(system).map((call) => call[1]), [7]);
  assert.equal(system.calls.at(-1), "escapeIfInFront");
  assert.equal(system.calls.includes("escape"), false);
});

test("Stop that catches choose's click on the item with only its release left: the item was chosen and its menu has closed, so nothing is typed", async () => {
  const system = menuMachine(MENU_ROWS);
  const stop = stoppable(system);
  const click = system.click;
  system.click = async (id, ...at) => {
    await click(id, ...at);
    if (id !== 9) return;
    stop();
    throw happened();
  };
  await assert.rejects((await openMenu(system)).choose("Menu", "Wander"), isHappened);
  assert.deepEqual(clicks(system).map((call) => call[1]), [7, 9]);
  assert.equal(system.calls.includes("escape") || system.calls.includes("escapeIfInFront"), false);
});

test("an opening click of choose that fails without done types nothing", async () => {
  const system = menuMachine(MENU_ROWS);
  system.click = async () => { throw new DeviceUiError("The window at the point is Finder 3, not 7"); };
  await assert.rejects((await openMenu(system)).choose("Menu", "Wander"), (error) => /Finder 3/.test(error.message) && !("done" in error));
  assert.equal(system.calls.includes("escape") || system.calls.includes("escapeIfInFront"), false);
});

// A plug-in's window whose control opens a native context menu on a right-click (ADR-0024): a
// window of its own over the editor, at layer 101, until a click on a row or Escape closes it.
// closeMenu waits to its time as the helper does, failing as the helper does when the run is
// stopped meanwhile, when the menu has closed by itself (`closesBy`), or when it stays open after
// Escape (`stays`).
function contextMenuMachine(rows, { opens = true, stays = false, closesBy = false } = {}) {
  const system = fakePluginMachine();
  const menu = { id: 9, title: "", layer: 101, x: 140, y: 119, w: 88, h: 122 };
  const plugin = { id: EDITOR.id, title: "Plugin/1-MIDI", layer: 3, x: EDITOR.x, y: EDITOR.y, w: EDITOR.w, h: EDITOR.h };
  let open = false;
  Object.assign(system, {
    windows: async () => (open ? [menu, plugin] : [plugin]),
    closeMenu: async (id, at) => {
      system.calls.push(["close menu", id]);
      while (Date.now() < at) {
        if (system.stopped()) throw new DeviceUiError(`${system.stopped()}, and the helper held no button`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      if (closesBy) open = false;
      if (!open) throw new DeviceUiError(`The menu ${id} isn't open`);
      const escapedAt = Date.now();
      if (stays) throw new DeviceUiError(`The menu ${id} was still open 2000 ms after Escape`);
      open = false;
      return { escapedAt };
    },
    read: async (id) => { system.calls.push(["read", id]); return { width: 640, lines: [] }; },
    readScreen: async (rect) => { system.calls.push(["read screen", rect]); return { width: 176, lines: rows }; },
    clickEditor: async (title, x, y, size, ...button) => {
      system.calls.push(["click", title, x, y, size, ...button]);
      if (button[0] === "right" && opens) open = true;
    },
    click: async (id, x, y) => { system.calls.push(["click", id, x, y]); if (id === 9) open = false; },
    escape: async () => { system.calls.push("escape"); if (!stays) open = false; },
    escapeIfInFront: async () => { system.calls.push("escapeIfInFront"); open = false; },
    waitForNoModifiers: async () => true,
  });
  return system;
}

const PLUGIN_MENU = { ...PLUGIN, controls: { Button: { x: 100, y: 40 } } };

test("contextMenu right-clicks the control in the editor and clicks the row reading the item", async () => {
  const system = contextMenuMachine(MENU_ROWS);
  await (await openPluginWindow(pluginLive(), PLUGIN_MENU, system)).contextMenu("Button", "Wander");
  assert.deepEqual(clicks(system), [["click", "Plugin/1-MIDI", 100, 40, [400, 120], "right"], ["click", 9, 140 + 88 / 2, 119 + (184 + 12) / 2]]);
  assert.equal(system.calls.includes("escape"), false);
});

test("contextMenu reads the menu from a capture of its part of the screen, not of its window", async () => {
  const system = contextMenuMachine(MENU_ROWS);
  await (await openPluginWindow(pluginLive(), PLUGIN_MENU, system)).contextMenu("Button", "Wander");
  assert.deepEqual(system.calls.filter((call) => call[0] === "read screen" || call[0] === "read"), [["read screen", [140, 119, 88, 122]]]);
});

test("choose and contextMenu refuse, closing the menu, a capture that isn't the menu's width at a whole number of pixels per point", async () => {
  const chooser = menuMachine(MENU_ROWS);
  const read = chooser.read;
  chooser.read = async (id) => (id === 9 ? { width: 640, lines: MENU_ROWS } : read(id));
  await assert.rejects((await openMenu(chooser)).choose("Menu", "Wander"), /is 640 pixels wide, not the menu's 88 points at a whole number of pixels per point\. Not chosen/);
  assert.equal(clicks(chooser).length, 1);
  assert.equal(chooser.calls.at(-1), "escape");
  const editor = contextMenuMachine(MENU_ROWS);
  editor.readScreen = async () => ({ width: 87, lines: MENU_ROWS });
  await assert.rejects((await openPluginWindow(pluginLive(), PLUGIN_MENU, editor)).contextMenu("Button", "Wander"), /is 87 pixels wide/);
  assert.equal(clicks(editor).length, 1);
  assert.equal(editor.calls.at(-1), "escape");
});

test("contextMenu closes the menu with Escape and clicks no row when no row, or two, read the item", async () => {
  for (const rows of [MENU_ROWS, [...MENU_ROWS, row(244, ["Wander", 47])]]) {
    const system = contextMenuMachine(rows);
    const window = await openPluginWindow(pluginLive(), PLUGIN_MENU, system);
    await assert.rejects(window.contextMenu("Button", rows === MENU_ROWS ? "Triangle" : "Wander"), /Not chosen/);
    assert.equal(clicks(system).length, 1);
    assert.equal(system.calls.at(-1), "escape");
  }
});

test("contextMenu refuses when no menu opens, after Escape for one that opens late", async () => {
  const system = contextMenuMachine(MENU_ROWS, { opens: false });
  await assert.rejects((await openPluginWindow(pluginLive(), PLUGIN_MENU, system)).contextMenu("Button", "Wander"), /No menu opened over Button\. Not chosen/);
  assert.equal(clicks(system).length, 1);
  assert.equal(system.calls.at(-1), "escape");
});

test("contextMenu refuses a missing row's text before anything is clicked", async () => {
  const system = contextMenuMachine(MENU_ROWS);
  const window = await openPluginWindow(pluginLive(), PLUGIN_MENU, system);
  const before = system.calls.length;
  for (const item of [undefined, "", 3]) {
    await assert.rejects(window.contextMenu("Button", item), (error) => error instanceof DeviceUiError && /Not clicked/.test(error.message));
  }
  assert.equal(system.calls.length, before);
});

test("Stop while contextMenu reads the menu closes it only if Live is in front, without bringing Live forward", async () => {
  const system = contextMenuMachine(MENU_ROWS);
  const stop = stoppable(system);
  const read = system.readScreen;
  system.readScreen = async (rect) => { stop(); return read(rect); };
  await assert.rejects((await openPluginWindow(pluginLive(), PLUGIN_MENU, system)).contextMenu("Button", "Wander"), /stopped from its pill/);
  assert.equal(clicks(system).length, 1);
  assert.equal(system.calls.at(-1), "escapeIfInFront");
  assert.equal(system.calls.includes("escape"), false);
});

test("Stop that catches contextMenu's right-click with only its release left: it throws done, and the menu it opened is closed", async () => {
  const system = contextMenuMachine(MENU_ROWS);
  const stop = stoppable(system);
  const clickEditor = system.clickEditor;
  system.clickEditor = async (...args) => { await clickEditor(...args); stop(); throw happened(); };
  await assert.rejects((await openPluginWindow(pluginLive(), PLUGIN_MENU, system)).contextMenu("Button", "Wander"), isHappened);
  assert.equal(system.calls.at(-1), "escapeIfInFront");
});

test("contextMenu with hold has the helper close the menu that long after the right-click, clicks no row, and resolves with the time to the Escape", async () => {
  const system = contextMenuMachine(MENU_ROWS);
  const started = Date.now();
  const { openMs } = await (await openPluginWindow(pluginLive(), PLUGIN_MENU, system)).contextMenu("Button", { hold: 250 });
  assert.ok(openMs >= 250 && openMs < 350, `${openMs}`);
  assert.ok(Date.now() - started >= 250);
  assert.deepEqual(clicks(system), [["click", "Plugin/1-MIDI", 100, 40, [400, 120], "right"]]);
  assert.deepEqual(system.calls.filter((call) => call[0] === "close menu"), [["close menu", 9]]);
  assert.equal(system.calls.includes("escape"), false);
  assert.equal(system.calls.some((call) => call[0] === "read" || call[0] === "read screen"), false);
});

test("contextMenu with hold refuses a hold that isn't whole ms from 1 to 10000, and anything else, before anything is clicked", async () => {
  const system = contextMenuMachine(MENU_ROWS);
  const window = await openPluginWindow(pluginLive(), PLUGIN_MENU, system);
  const before = system.calls.length;
  for (const what of [{ hold: 0 }, { hold: 10001 }, { hold: 1.5 }, { hold: "2000" }, { hold: 2000, then: 1 }, {}, null]) {
    await assert.rejects(window.contextMenu("Button", what), /needs the row's text, or \{ hold \} in whole ms from 1 to 10000\. Not clicked/);
  }
  assert.equal(system.calls.length, before);
});

test("contextMenu with hold fails when the menu closed by itself during the hold, or is still open after the helper's Escape, and types Escape after either", async () => {
  const gone = contextMenuMachine(MENU_ROWS, { closesBy: true });
  await assert.rejects((await openPluginWindow(pluginLive(), PLUGIN_MENU, gone)).contextMenu("Button", { hold: 50 }), /The menu 9 isn't open/);
  assert.equal(gone.calls.at(-1), "escape");
  const stays = contextMenuMachine(MENU_ROWS, { stays: true });
  await assert.rejects((await openPluginWindow(pluginLive(), PLUGIN_MENU, stays)).contextMenu("Button", { hold: 20 }), /still open 2000 ms after Escape/);
  assert.equal(stays.calls.at(-1), "escape");
});

test("contextMenu with hold refuses when no menu opens", async () => {
  const system = contextMenuMachine(MENU_ROWS, { opens: false });
  await assert.rejects((await openPluginWindow(pluginLive(), PLUGIN_MENU, system)).contextMenu("Button", { hold: 20 }), /No menu opened over Button\. Not held/);
});

test("Stop during contextMenu's hold ends the helper's wait and closes the menu only if Live is in front, without bringing Live forward", async () => {
  const system = contextMenuMachine(MENU_ROWS);
  const stop = stoppable(system);
  const window = await openPluginWindow(pluginLive(), PLUGIN_MENU, system);
  setTimeout(stop, 400);
  const started = Date.now();
  await assert.rejects(window.contextMenu("Button", { hold: 5000 }), /stopped from its pill: this run clicks no more, and the helper held no button/);
  assert.ok(Date.now() - started < 1000);
  assert.equal(system.calls.at(-1), "escapeIfInFront");
  assert.equal(system.calls.includes("escape"), false);
});

test("choose keeps its failure, with a warning, when Escape fails too", async () => {
  const system = menuMachine(MENU_ROWS);
  system.escape = async () => { throw new Error("System Events got an error"); };
  const warnings = [];
  const warn = console.error;
  console.error = (message) => warnings.push(message);
  try {
    await assert.rejects((await openMenu(system)).choose("Menu", "Triangle"), /0 items reading "Triangle"/);
  } finally {
    console.error = warn;
  }
  assert.match(warnings.join("\n"), /couldn't close the menu over Menu: System Events got an error/);
});

test("Stop between choose's Info View check and its opening click stops the click", async () => {
  const system = menuMachine(MENU_ROWS);
  const stop = stoppable(system);
  const windows = system.windows;
  system.windows = async () => { stop(); return windows(); };
  await assert.rejects((await openMenu(system)).choose("Menu", "Wander"), /stopped from its pill/);
  assert.equal(clicks(system).length, 0);
});

const tools = require("../tools.js");
const mac = require("../macos.js");

// Runs `body` with the build of the Swift source named `failing` failing, and every other
// build resolving with its source's name. Resolves with what was warned meanwhile.
async function withBuilds(failing, body) {
  const [build, warn] = [tools.helperBinary, console.error];
  const warnings = [];
  tools.helperBinary = async (source) => {
    if (path.basename(source) === failing) throw new Error(`swiftc failed on ${failing}\n  error: the rest of what the compiler said`);
    return path.basename(source, ".swift");
  };
  console.error = (message) => warnings.push(message);
  try {
    await body();
  } finally {
    [tools.helperBinary, console.error] = [build, warn];
  }
  return warnings;
}

test("buildComputerUse resolves with the border's binary once the helper and the border are built", async () => {
  const warnings = await withBuilds(null, async () => assert.equal(await buildComputerUse(), "computer-use-overlay"));
  assert.deepEqual(warnings, []);
});

test("buildComputerUse warns and resolves with no border when only the border can't be built", async () => {
  const warnings = await withBuilds("computer-use-overlay.swift", async () => assert.equal(await buildComputerUse(), null));
  assert.deepEqual(warnings, ["warn harness-computer-use couldn't show its border: swiftc failed on computer-use-overlay.swift. The run clicks without it"]);
});

test("buildComputerUse rejects when the helper can't be built", async () => {
  const warnings = await withBuilds("device-ui.swift", async () => {
    await assert.rejects(buildComputerUse(), (error) => error instanceof DeviceUiError && /swiftc failed on device-ui\.swift/.test(error.message));
  });
  assert.deepEqual(warnings, []);
});

// A stand-in for the overlay: a shell script of `lines`, run with the overlay's arguments,
// that first writes its pid beside itself. Returns its path. Each is a link to one program,
// made and run once for the file, which runs the lines saved beside the link. macOS scans a
// new program the first time it runs, which took about 0.6 s on an Intel Mac, longer than
// the 500 ms a border is given below, and a link to a program it has run started in 0.02 s.
const STAND_INS = fs.mkdtempSync(path.join(os.tmpdir(), "device-ui-test-"));
process.on("exit", () => fs.rmSync(STAND_INS, { recursive: true, force: true }));
const STAND_IN = path.join(STAND_INS, "overlay");
fs.writeFileSync(STAND_IN, ["#!/bin/sh", 'echo $$ > "$0.pid"', '. "$0.sh"', ""].join("\n"), { mode: 0o755 });
fs.writeFileSync(`${STAND_IN}.sh`, "");
require("node:child_process").execFileSync(STAND_IN);
let standIns = 0;
function standIn(...lines) {
  const file = path.join(STAND_INS, `overlay-${standIns++}`);
  fs.symlinkSync(STAND_IN, file);
  fs.writeFileSync(`${file}.sh`, [...lines, ""].join("\n"));
  return file;
}
// Stays until the run it was given, its first argument, has gone, as the overlay does.
const STAYS = 'while kill -0 "$1" 2>/dev/null; do sleep 0.1; done';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(done) {
  for (const deadline = Date.now() + 3000; !done(); await pause(20)) {
    if (Date.now() > deadline) throw new Error("Not within 3 s");
  }
}
// Whether the stand-in at `file` has ended. One that never started fails the test as that,
// since it shows nothing of how a stand-in is ended.
const gone = (file) => {
  if (!fs.existsSync(`${file}.pid`)) throw new Error(`The stand-in ${path.basename(file)} never started`);
  const pid = Number(fs.readFileSync(`${file}.pid`, "utf8"));
  try { process.kill(pid, 0); return false; } catch { return true; }
};

test("showComputerUse resolves once the border says it has shown, having given it the click token the run reads", async () => {
  const slow = standIn("sleep 0.3", ': > "$0.shown"', "echo shown", 'rm "$2"', STAYS);
  try {
    const warnings = await warningsOf(async () => {
      await showComputerUse(slow);
      assert.equal(fs.existsSync(`${slow}.shown`), true);
      await until(() => stopped());
    });
    assert.deepEqual(warnings, []);
  } finally {
    fs.writeFileSync(clickToken(), "");
  }
});

test("a border that couldn't claim its stop key is warned of", async () => {
  const border = standIn('echo "no stop key: another program holds Control-Option-Command-Space"', "echo shown", STAYS);
  const warnings = await warningsOf(() => showComputerUse(border));
  assert.deepEqual(warnings, ["warn harness-computer-use couldn't claim its stop key (another program holds Control-Option-Command-Space). Stop on its pill still stops the run"]);
});

test("the click token exists before a border is started", async () => {
  const border = standIn('test -r "$2" && : > "$0.readable"', "echo shown", STAYS);
  await showComputerUse(border);
  assert.equal(fs.existsSync(`${border}.readable`), true);
});

test("every border the run shows is given the run's one click token, so Stop on any of their pills stops it", async () => {
  const borders = [1, 2].map(() => standIn('echo "$2" > "$0.token"', "echo shown", STAYS));
  for (const border of borders) await showComputerUse(border);
  const [first, second] = borders.map((border) => fs.readFileSync(`${border}.token`, "utf8").trim());
  assert.equal(second, first);
  assert.equal(first, clickToken());
});

test("the stop key's words are read from the border's program, and are null, with a warning, when it can't say them in time", async () => {
  const says = standIn('test "$1" = --stop-key || exit 2', `echo '{"code":7,"modifiers":["control"],"words":"Control-X","symbols":"^X"}'`);
  assert.deepEqual(await warningsOf(async () => assert.equal(await stopKeyOf(says), "Control-X")), []);
  for (const lines of [["exit 1"], ["echo not json"], ["echo '{}'"], ["sleep 5"]]) {
    const warnings = await warningsOf(async () => assert.equal(await stopKeyOf(standIn(...lines), { timeoutMs: 300 }), null));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^warn harness-computer-use couldn't read its stop key \(.+\)\. The dialog doesn't name it$/);
  }
});

test("showComputerUse leaves this process's environment as it was", async () => {
  const before = { ...process.env };
  await showComputerUse(standIn("echo shown", STAYS));
  assert.deepEqual({ ...process.env }, before);
});

test("the dialog says that the glow will show and names the stop key or, with no border built, that nothing on screen will show the run may take the pointer and that there will be no Stop and no stop key", async () => {
  const run = tools.run;
  const texts = [];
  tools.run = async (command, args) => {
    assert.equal(command, "osascript");
    texts.push(args.at(-1));
    return "button returned:Allow, gave up:false\n";
  };
  try {
    assert.equal(await askToClick("tests/live/check.js", true, "Control-Option-Command-Space"), true);
    assert.equal(await askToClick("tests/live/check.js", true, null), true);
    assert.equal(await askToClick(null, false, null), true);
  } finally {
    tools.run = run;
  }
  assert.deepEqual(texts, [
    "harness-computer-use wants to click in Live on this Mac for tests/live/check.js. It moves the pointer until the run ends, while a purple glow shows around the screen. "
      + "Stop on its pill, or the key it shows (Control-Option-Command-Space), takes the mouse back.",
    "harness-computer-use wants to click in Live on this Mac for tests/live/check.js. It moves the pointer until the run ends, while a purple glow shows around the screen.",
    "harness-computer-use wants to click in Live on this Mac. It moves the pointer until the run ends. Nothing on screen will show that it may take the pointer, and there will be no Stop and no stop key.",
  ]);
});

// Runs `body`, given the helper, with the machine's helper a stand-in: a shell script of `lines`.
async function withHelper(lines, body) {
  const [build, wake] = [tools.helperBinary, mac.wakeDisplay];
  const helper = standIn(...lines);
  tools.helperBinary = async () => helper;
  mac.wakeDisplay = async () => {};
  try {
    return await body(helper);
  } finally {
    [tools.helperBinary, mac.wakeDisplay] = [build, wake];
  }
}

test("a run whose Live lost the front again just after it was activated clicks nothing and says Live isn't frontmost", async () => {
  const activate = mac.activate;
  try {
    for (const [inFront, refusal] of [[false, /^Live isn't frontmost\. Not clicked$/], [true, null]]) {
      mac.activate = async () => inFront;
      const located = withHelper([`printf '{"open":true,"id":7}'`], async () => (await openPluginWindow(pluginLive(), PLUGIN)).locate());
      if (refusal) await assert.rejects(located, (error) => error instanceof DeviceUiError && refusal.test(error.message));
      else assert.equal((await located).id, 7);
    }
  } finally {
    mac.activate = activate;
  }
});

// The error a call of the machine rejects with when its helper is a stand-in of `lines`.
const helperFailing = (...lines) => withHelper(lines, () => liveWindows().then(() => assert.fail("the helper's failure didn't reject"), (error) => error));

// The same when the stand-in writes `said` to stderr and exits with `status`.
const helperEnding = (status, said) => helperFailing(`echo "${said}" >&2`, `exit ${status}`);

test("a helper that exits 4, stopped with only a button's release left, rejects with done; one that exits 3 or 1 doesn't", async () => {
  const error = await helperEnding(4, "harness-computer-use was stopped from its pill: this run clicks no more, and the click had happened");
  assert.equal(isHappened(error), true);
  assert.match(error.message, /the click had happened$/);
  for (const status of [3, 1]) {
    const other = await helperEnding(status, "said");
    assert.equal(other instanceof DeviceUiError, true);
    assert.equal("done" in other, false);
  }
});

// A run of its own, started with `env` added to its environment, whose helper is a stand-in
// that answers `windows` with the click token its own environment names. Resolves with why
// the run is stopped (null if it isn't), the token its helper was given ("" for none) and,
// with `asked`, the run's own token, which it then makes first.
function runStartedWith(env, asked = false) {
  const helper = standIn(`printf '[{"title":"%s"}]' "$HARNESS_COMPUTER_USE_TOKEN"`);
  const run = `
    const [tools, mac, ui] = ["tools", "macos", "device-ui"].map((name) => require(${JSON.stringify(path.join(__dirname, ".."))} + "/" + name + ".js"));
    tools.helperBinary = async () => process.argv[1];
    mac.wakeDisplay = async () => {};
    const token = process.argv[2] ? ui.clickToken() : null;
    ui.liveWindows().then(([window]) => console.log(JSON.stringify({ stopped: ui.stopped(), given: window.title, token })));`;
  return new Promise((resolve, reject) => {
    require("node:child_process").execFile(process.execPath, ["-e", run, helper, ...(asked ? ["asked"] : [])], { env: { ...process.env, ...env }, timeout: 10000 },
      (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout))));
  });
}

// As a run started by another run would be, were the other's token named in its environment:
// one that Stop has removed, which a run that read it would take as its own Stop.
async function withInheritedToken(body) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "device-ui-test-"));
  try {
    await body(path.join(folder, "token"));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

test("a click token named in the environment a run starts with, which is gone, neither stops the run nor reaches its helper", async () => {
  await withInheritedToken(async (inherited) => {
    assert.deepEqual(await runStartedWith({ HARNESS_COMPUTER_USE_TOKEN: inherited }), { stopped: null, given: "", token: null });
  });
});

test("the helper is given the run's own click token, whatever token the run's environment names", async () => {
  await withInheritedToken(async (inherited) => {
    const run = await runStartedWith({ HARNESS_COMPUTER_USE_TOKEN: inherited }, true);
    assert.notEqual(run.token, inherited);
    assert.deepEqual(run, { stopped: null, given: run.token, token: run.token });
  });
});

test("showComputerUse rejects with the reason a border gives as it ends, or else with how it ended", async () => {
  const sessionless = standIn("echo a line from the system >&2", "echo this process has no desktop session >&2", "exit 1");
  await assert.rejects(showComputerUse(sessionless), { message: "this process has no desktop session" });
  await assert.rejects(showComputerUse(standIn("exit 1")), { message: "it ended with status 1" });
  await assert.rejects(showComputerUse(standIn("kill -9 $$")), { message: "it ended with SIGKILL" });
});

test("showComputerUse ends a border that says nothing in time, and rejects", async () => {
  const silent = standIn("exec sleep 30");
  await assert.rejects(showComputerUse(silent, { shownMs: 500 }), { message: "it didn't show within 500 ms" });
  await until(() => gone(silent));
});

// What the run warns of while it shows a border, a stand-in that says it has shown and then
// ends as `ends` has it, until that border has gone.
async function warningsOfBorder(...ends) {
  const shown = standIn("echo shown", ...ends);
  return warningsOf(async () => {
    await showComputerUse(shown);
    await until(() => gone(shown));
    await pause(100);
  });
}

test("a border that goes after it has shown, while the run goes on and wasn't stopped, is warned of once, however it ended", async () => {
  for (const [ends, how] of [
    [["sleep 0.2", "exit 1"], "status 1"],
    [["exit 1"], "status 1"],
    [["sleep 0.2", "kill -9 $$"], "SIGKILL"],
    [["sleep 0.2", "exit 0"], "status 0"],
  ]) {
    assert.deepEqual(await warningsOfBorder(...ends), [`warn harness-computer-use's border has gone (${how}). The run clicks without it`]);
  }
});

test("a border that goes once the run is stopped is not warned of, however it ended", async () => {
  for (const status of [0, 1]) {
    try {
      assert.deepEqual(await warningsOfBorder("sleep 0.2", 'rm "$2"', `exit ${status}`), []);
    } finally {
      fs.writeFileSync(clickToken(), "");
    }
  }
});

test("a run that has shown its border still ends by itself", async () => {
  const run = `require(${JSON.stringify(path.join(__dirname, "..", "device-ui.js"))}).showComputerUse(process.argv[1]).then(() => console.log("shown"))`;
  const printed = await new Promise((resolve, reject) => {
    require("node:child_process").execFile(process.execPath, ["-e", run, standIn("echo shown", STAYS)], { timeout: 10000 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
  assert.equal(printed, "shown\n");
});

// A run of its own within this process: a fresh copy of device-ui.js, so that the tests after
// don't inherit what Stop's signal does to a run for good. The copies loaded before don't
// hear the SIGUSR2 emitted meanwhile.
async function inFreshRun(body) {
  const file = require.resolve("../device-ui.js");
  const [loaded, listeners] = [require.cache[file], process.listeners("SIGUSR2")];
  process.removeAllListeners("SIGUSR2");
  delete require.cache[file];
  try {
    await body(require(file));
  } finally {
    process.removeAllListeners("SIGUSR2");
    for (const listener of listeners) process.on("SIGUSR2", listener);
    require.cache[file] = loaded;
  }
}

test("a run listens for Stop's signal from when it makes its click token, once, however often the token is asked for or a border shown", () => inFreshRun(async (ui) => {
  assert.equal(process.listenerCount("SIGUSR2"), 0);
  ui.clickToken();
  ui.clickToken();
  for (const border of [1, 2].map(() => standIn("echo shown", STAYS))) await ui.showComputerUse(border);
  assert.equal(process.listenerCount("SIGUSR2"), 1);
}));

test("after Stop's signal the run counts as stopped from its pill, though its token can be read and the token's folder written to", () => inFreshRun((ui) => {
  const token = ui.clickToken();
  assert.equal(ui.stopped(), null);
  process.emit("SIGUSR2");
  assert.equal(ui.stopped(), STOPPED);
  fs.accessSync(path.dirname(token), fs.constants.W_OK | fs.constants.X_OK);
  fs.closeSync(fs.openSync(token, "r"));
}));

test("after Stop's signal no press of the run hovers or clicks, and a capture doesn't bring Live to the front", () => inFreshRun(async (ui) => {
  const system = fakeMachine({ info: "Knob" });
  // A machine that asks, and whose run is stopped when this copy of the module is.
  Object.assign(system, { hostname: () => "another-mac", ask: async () => true, showComputerUse: async () => { ui.clickToken(); }, stopped: ui.stopped });
  const device = await ui.openDeviceUi(fakeLive(), { track: 1, device: 1, controls: { Knob: { x: 50, y: 36, info: "Knob" } } }, system);
  await device.press("Knob");
  process.emit("SIGUSR2");
  const before = system.calls.length;
  await assert.rejects(device.press("Knob"), { message: `${STOPPED}. Not clicked` });
  assert.equal(system.calls.length, before);
  assert.equal(clicks(system).length, 1);
  const editor = Object.assign(fakePluginMachine(), { stopped: ui.stopped });
  const window = await ui.openPluginWindow(pluginLive(), PLUGIN, editor);
  await assert.rejects(window.capture("/out/editor.png"), { message: `${STOPPED}. Live not brought to the front` });
  assert.equal(editor.calls.includes("focus"), false);
}));

test("Stop's signal is passed on to a helper that is running, and the run goes on", () => inFreshRun((ui) => withHelper(
  ["trap 'echo \"[]\"; exit 0' USR2", ': > "$0.started"', "while :; do sleep 0.05; done"],
  async (helper) => {
    ui.clickToken();
    const windows = ui.liveWindows();
    windows.catch(() => {});
    try {
      await until(() => fs.existsSync(`${helper}.started`));
      process.emit("SIGUSR2");
      assert.deepEqual(await Promise.race([windows, pause(3000).then(() => "the helper wasn't signalled")]), []);
    } finally {
      if (!gone(helper)) process.kill(Number(fs.readFileSync(`${helper}.pid`, "utf8")));
    }
  },
)));

test("a helper that Stop's signal ended, before it could handle it, fails its call as stopped, saying that it had posted nothing", async () => {
  const error = await helperFailing("kill -USR2 $$");
  assert.equal(error instanceof DeviceUiError, true);
  assert.equal(error.message, `${STOPPED}, and the helper had posted nothing`);
  assert.equal("done" in error, false);
});

test("a run that listens for Stop's signal still ends by itself", async () => {
  const run = `require(${JSON.stringify(path.join(__dirname, "..", "device-ui.js"))}).clickToken(); console.log(process.listenerCount("SIGUSR2"))`;
  const printed = await new Promise((resolve, reject) => {
    require("node:child_process").execFile(process.execPath, ["-e", run], { timeout: 10000 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
  assert.equal(printed, "1\n");
});

test("a run that can't remove its token's folder as it ends still ends with its own status, saying nothing", async () => {
  const run = `const fs = require("node:fs"); const path = require("node:path");
    const folder = path.dirname(require(${JSON.stringify(path.join(__dirname, "..", "device-ui.js"))}).clickToken());
    fs.chmodSync(folder, 0o500);
    console.log(folder);`;
  const ended = await new Promise((resolve) => {
    require("node:child_process").execFile(process.execPath, ["-e", run], { timeout: 10000 },
      (error, stdout, stderr) => resolve({ status: error ? error.code : 0, folder: stdout.trim(), stderr }));
  });
  try {
    assert.deepEqual({ status: ended.status, stderr: ended.stderr }, { status: 0, stderr: "" });
  } finally {
    fs.chmodSync(ended.folder, 0o700);
    fs.rmSync(ended.folder, { recursive: true });
  }
});

const { hasDeveloperTools } = require("./developer-tools.js");

// The border's program, built with swiftc if it isn't cached, says its stop key without a
// window server. The dialog asks it before the border shows (ADR-0017).
test("the border's program gives its stop key, Control-Option-Command-Space, as the key the check presses and as the dialog's and the pill's words", { skip: !hasDeveloperTools && "no developer tools", timeout: 300000 }, async () => {
  const overlay = await tools.helperBinary(path.join(__dirname, "..", "computer-use-overlay.swift"));
  assert.deepEqual(JSON.parse(await tools.run(overlay, ["--stop-key"])),
    { code: 49, modifiers: ["control", "option", "command"], words: "Control-Option-Command-Space", symbols: "\u2303\u2325\u2318Space" });
  assert.equal(await stopKeyOf(overlay), "Control-Option-Command-Space");
});

// Runs the real helper, built with swiftc if it isn't cached. A drag refused for its distance
// posts no event; nor would one that got past that check, as no window has the id -1.
test("the helper refuses a drag under 1 point or by a fraction of a point", { skip: !hasDeveloperTools && "no developer tools", timeout: 300000 }, async () => {
  const helper = await tools.helperBinary(path.join(__dirname, "..", "device-ui.swift"));
  for (const [dx, dy] of [[0, -1e-15], [0, -0.4], [0.9, 0], [0.5, -0.5], [0, -1.4], [0, -10.5], [7.5, -3]]) {
    await assert.rejects(tools.run(helper, ["drag", -1, 100, 100, dx, dy]), /whole points, at least 1 on its longer axis and at most 400 on either/);
  }
});

// As above, for a held drag (ADR-0021): its hold and its second move are refused before any event.
test("the helper refuses a held drag whose hold isn't whole ms from 1 to 2000 or whose second move a drag can't make", { skip: !hasDeveloperTools && "no developer tools", timeout: 300000 }, async () => {
  const helper = await tools.helperBinary(path.join(__dirname, "..", "device-ui.swift"));
  for (const ms of [0, 2001, 400.5]) {
    await assert.rejects(tools.run(helper, ["drag", -1, 100, 100, 5, 0, "hold", ms, 5, 0]), /holds still for whole ms, from 1 to 2000/);
  }
  for (const [dx, dy] of [[0, 0], [0.5, 0], [0, 401]]) {
    await assert.rejects(tools.run(helper, ["drag", -1, 100, 100, 5, 0, "hold", 400, dx, dy]), /whole points, at least 1 on its longer axis and at most 400 on either/);
  }
  await assert.rejects(tools.run(helper, ["drag", -1, 100, 100, 5, 0, "wait", 400, 5, 0]), /usage: device-ui drag <window> <x> <y> <dx> <dy> \[hold <ms> <dx2> <dy2>\]/);
});

// As above, for a drag after a click (ADR-0022): its wait, its drag and its hold are refused
// before any event.
test("the helper refuses a click-drag whose wait isn't whole ms from 1 to 2000 or whose drag or hold a drag can't make", { skip: !hasDeveloperTools && "no developer tools", timeout: 300000 }, async () => {
  const helper = await tools.helperBinary(path.join(__dirname, "..", "device-ui.swift"));
  for (const ms of [0, 2001, 150.5]) {
    await assert.rejects(tools.run(helper, ["click-drag", -1, 100, 100, ms, 120, 100, 5, 0]), /waits whole ms, from 1 to 2000/);
  }
  await assert.rejects(tools.run(helper, ["click-drag", -1, 100, 100, 150, 120, 100, 0.5, 0]), /whole points, at least 1 on its longer axis/);
  await assert.rejects(tools.run(helper, ["click-drag", -1, 100, 100, 150, 120, 100, 5, 0, "hold", 0, 5, 0]), /holds still for whole ms, from 1 to 2000/);
  await assert.rejects(tools.run(helper, ["click-drag", -1, 100, 100, 150, 120, 100, 5, 0, "hold", 400, 0, 401]), /whole points, at least 1 on its longer axis/);
  await assert.rejects(tools.run(helper, ["click-drag", -1, 100, 100, 150, 120, 100, 5]), /usage: device-ui click-drag <window> <cx> <cy> <ms> <x> <y> <dx> <dy> \[hold <ms> <dx2> <dy2>\]/);
});

// As above, for a timed double-click (ADR-0023): its wait, its offset and its click count are
// refused before any event.
test("the helper's close-menu refuses a time more than 10 s ahead, a window that isn't an open menu of Live's, and bad arguments, posting nothing", { skip: !hasDeveloperTools && "no developer tools", timeout: 300000 }, async () => {
  const helper = await tools.helperBinary(path.join(__dirname, "..", "device-ui.swift"));
  await assert.rejects(tools.run(helper, ["close-menu", 9, Date.now() + 10500]), /close-menu's time is at most 10000 ms ahead/);
  await assert.rejects(tools.run(helper, ["close-menu", -1, Date.now()]), /The menu -1 isn't open/);
  for (const args of [["9"], ["x", Date.now()], [9, "soon"]]) {
    await assert.rejects(tools.run(helper, ["close-menu", ...args]), /usage: device-ui close-menu <window> <at>/);
  }
});

test("the helper's close-menu stopped during its wait posts no Escape and exits 3", { skip: !hasDeveloperTools && "no developer tools", timeout: 300000 }, async () => {
  const helper = await tools.helperBinary(path.join(__dirname, "..", "device-ui.swift"));
  const token = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "close-menu-")), "token");
  fs.writeFileSync(token, "");
  try {
    const started = Date.now();
    const ran = tools.run(helper, ["close-menu", -1, Date.now() + 3000], { env: { ...process.env, HARNESS_COMPUTER_USE_TOKEN: token } });
    setTimeout(() => fs.rmSync(token), 500);
    await assert.rejects(ran, (error) => error.cause?.code === 3 && /stopped from its pill: this run clicks no more, and the helper held no button/.test(error.message));
    assert.ok(Date.now() - started < 2000);
  } finally {
    fs.rmSync(path.dirname(token), { recursive: true, force: true });
  }
});

test("the helper refuses a timed double-click whose wait, offset or click count is outside its limits", { skip: !hasDeveloperTools && "no developer tools", timeout: 300000 }, async () => {
  const helper = await tools.helperBinary(path.join(__dirname, "..", "device-ui.swift"));
  for (const ms of [0, 2001, 400.5]) {
    await assert.rejects(tools.run(helper, ["click", -1, 100, 100, "double", ms, 0, 0, 2]), /second press comes whole ms after the first release, from 1 to 2000/);
  }
  for (const [dx, dy] of [[20.5, 0], [0, -21], ["nan", 0], [0, "inf"]]) {
    await assert.rejects(tools.run(helper, ["click", -1, 100, 100, "double", 400, dx, dy, 2]), /at most 20 points from its first either way/);
  }
  for (const clicks of [0, 3, 1.5]) {
    await assert.rejects(tools.run(helper, ["click", -1, 100, 100, "double", 400, 0, 0, clicks]), /carries click count 1 or 2/);
  }
  for (const args of [["double", 400, 0, 0], ["triple", 400, 0, 0, 2]]) {
    await assert.rejects(tools.run(helper, ["click", -1, 100, 100, ...args]), /usage: device-ui click <window> <x> <y> \[double \[<ms> <dx> <dy> <clicks>\] \| shift\]/);
  }
});

// Runs the real helper on frames Accessibility gave for stock effects' windows and their close
// buttons (live-notes.md), one with a group over part of its editor, one with none.
test("the helper takes all of a plug-in's window below its title bar for the editor, wherever the window is", { skip: !hasDeveloperTools && "no developer tools", timeout: 300000 }, async () => {
  const helper = await tools.helperBinary(path.join(__dirname, "..", "device-ui.swift"));
  const editor = async (window, button) => JSON.parse(await tools.run(helper, ["editor-frame", ...window, ...button]));
  assert.deepEqual(await editor([140, 160, 484, 274], [146, 168, 7, 3]), { x: 140, y: 179, w: 484, h: 255 });
  assert.deepEqual(await editor([140, 160, 447, 186], [146, 168, 7, 3]), { x: 140, y: 179, w: 447, h: 167 });
  assert.deepEqual(await editor([-900, -300, 339, 139], [-894, -292, 7, 3]), { x: -900, y: -281, w: 339, h: 120 });
});

test("the helper finds no editor in a window whose close button has no frame, or one outside the window or too low for a title bar", { skip: !hasDeveloperTools && "no developer tools", timeout: 300000 }, async () => {
  const helper = await tools.helperBinary(path.join(__dirname, "..", "device-ui.swift"));
  for (const button of [[0, 0, 0, 0], [146, 160, 0, 0], [146, 150, 7, 3], [146, 300, 7, 3]]) {
    await assert.rejects(tools.run(helper, ["editor-frame", 140, 160, 484, 274, ...button]), /No title bar can be told from a close button/);
  }
  await assert.rejects(tools.run(helper, ["editor-frame", 140, 160, 484, 274]), /usage: device-ui editor-frame/);
});

// A PNG's chunk, and a grey PNG `width` x `height` pixels that gives its resolution as
// `perMetre` pixels, both ways.
function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const [length, check] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  check.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, body, check]);
}
function png(width, height, perMetre) {
  const [header, resolution] = [Buffer.alloc(13), Buffer.alloc(9)];
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits per pixel, of the one grey channel
  resolution.writeUInt32BE(perMetre, 0);
  resolution.writeUInt32BE(perMetre, 4);
  resolution[8] = 1; // per metre
  const rows = require("node:zlib").deflateSync(Buffer.alloc(height * (1 + width), 0x80));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header), pngChunk("pHYs", resolution), pngChunk("IDAT", rows), pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// A PNG file's size in pixels and the resolution it gives, in pixels per metre, null if it
// gives none.
function pngSize(file) {
  const bytes = fs.readFileSync(file);
  const size = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), perMetre: null };
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    if (bytes.toString("latin1", at + 4, at + 8) === "pHYs") size.perMetre = bytes.readUInt32BE(at + 8);
  }
  return size;
}

// Runs the real helper on a 20 x 10 pixel image at 144 dpi, 5669 pixels per metre, as a
// capture of a window 10 points wide on a display with 2 pixels per point.
test("the helper's crop keeps the image's resolution, takes the rectangle in points and rounds each of its edges to a pixel", {
  skip: !hasDeveloperTools && "no developer tools", timeout: 300000,
}, async (t) => {
  const helper = await tools.helperBinary(path.join(__dirname, "..", "device-ui.swift"));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "device-ui-test-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const [image, out] = [path.join(folder, "image.png"), path.join(folder, "out.png")];
  fs.writeFileSync(image, png(20, 10, 5669));
  await tools.run(helper, ["crop", image, 10, 2, 1, 6, 3, out]);
  assert.deepEqual(pngSize(out), { width: 12, height: 6, perMetre: 5669 });
  // Inside the image, from pixel 0.5 to pixel 20: pixels 1 to 20, 19 wide. Its width rounded
  // by itself is 20 pixels, which from pixel 1 would end one past the image's edge.
  await tools.run(helper, ["crop", image, 10, 0.25, 0, 9.75, 5, out]);
  assert.deepEqual(pngSize(out), { width: 19, height: 10, perMetre: 5669 });
  await assert.rejects(tools.run(helper, ["crop", image, 10, 5, 0, 6, 5, out]), /isn't inside the 10(\.0)? x 5(\.0)? point image/);
});
