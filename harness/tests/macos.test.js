"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { inHarnessTemp, emptyHarnessTemp, livePids, keepDisplayOn, MacError } = require("../macos.js");

test("inHarnessTemp takes files inside the root only, through /var's link, and refuses what is missing", () => {
  // Under os.tmpdir(), which is /var/folders/..., a link to /private/var/folders/...
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "harness-test-"));
  try {
    const root = path.join(base, "ableton-harness");
    const sibling = path.join(base, "ableton-harness-x");
    fs.mkdirSync(path.join(root, "plugin-a"), { recursive: true });
    fs.mkdirSync(sibling);
    const inside = path.join(root, "plugin-a", "set.als");
    fs.writeFileSync(inside, "");
    fs.writeFileSync(path.join(sibling, "set.als"), "");
    assert.equal(inHarnessTemp(inside, root), true);
    assert.equal(inHarnessTemp(fs.realpathSync(inside), root), true);
    assert.equal(inHarnessTemp(path.join(sibling, "set.als"), root), false);
    assert.equal(inHarnessTemp(root, root), false);
    assert.equal(inHarnessTemp(path.join(root, "plugin-a", "gone.als"), root), false);
    assert.equal(inHarnessTemp("", root), false);
    assert.equal(inHarnessTemp(inside, path.join(base, "no-such-root")), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("emptyHarnessTemp deletes every folder in the temp folder and says how many", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "harness-test-"));
  try {
    fs.mkdirSync(path.join(root, "relaunch-a"));
    fs.mkdirSync(path.join(root, "save-b", "Set Project"), { recursive: true });
    fs.writeFileSync(path.join(root, "save-b", "Set Project", "Set.als"), "");
    const said = [];
    emptyHarnessTemp((text) => said.push(text), root);
    assert.deepEqual(fs.readdirSync(root), []);
    assert.deepEqual(said, [`info deleted 2 items in ${root}`]);
    emptyHarnessTemp((text) => said.push(text), path.join(root, "missing"));
    assert.equal(said.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a scratch folder goes as the process exits, on process.exit too, and a temp folder stays", async () => {
  // A system temp folder of the test's own, which os.tmpdir() reads from TMPDIR.
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "harness-test-"));
  try {
    const script = `const mac = require(${JSON.stringify(require.resolve("../macos.js"))});
      const fs = require("node:fs"); const path = require("node:path");
      const made = [mac.scratchFolder("read-"), mac.scratchFolder("read-")];
      made.forEach((folder) => fs.writeFileSync(path.join(folder, "window.png"), ""));
      // relaunch.js empties the harness's temp folder while its process goes on.
      mac.emptyHarnessTemp(() => {});
      made.push(mac.scratchFolder("read-"), mac.tempFolder("set-"));
      fs.writeFileSync(path.join(made[2], "window.png"), "");
      console.log(JSON.stringify(made));
      process.exit(3);`;
    const { code, out } = await new Promise((resolve) => execFile(process.execPath, ["-e", script], { env: { ...process.env, TMPDIR: base } },
      (error, stdout, stderr) => resolve({ code: error?.code ?? 0, out: stdout + stderr })));
    assert.equal(code, 3, out);
    const made = JSON.parse(out);
    assert.equal(new Set(made).size, 4, "each a folder of its own");
    assert.deepEqual(fs.readdirSync(path.join(base, "ableton-harness")), [path.basename(made[3])]);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("livePids reads pgrep's exit 1 as no Live, and refuses to guess on any other failure", async () => {
  const failing = (code) => () => Promise.reject(new Error("pgrep -x Live failed", { cause: { code } }));
  assert.deepEqual(await livePids(() => Promise.resolve("101\n202\n")), [101, 202]);
  assert.deepEqual(await livePids(failing(1)), []);
  await assert.rejects(livePids(failing(3)), (error) => error instanceof MacError && /Can't tell whether Live is running/.test(error.message));
  await assert.rejects(livePids(failing("ENOENT")), MacError);
});

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function gone(pid) {
  for (const deadline = Date.now() + 2000; Date.now() < deadline; await new Promise((r) => setTimeout(r, 50))) {
    if (!alive(pid)) return true;
  }
  return false;
}

test("keepDisplayOn holds the display on after waking it, until stop", async () => {
  let woke = false;
  const display = await keepDisplayOn({ wake: async () => { woke = true; } });
  assert.ok(woke);
  assert.ok(alive(display.pid));
  display.stop();
  assert.ok(await gone(display.pid));
  display.stop();
});

test("keepDisplayOn lets go of the display when waking it fails", async () => {
  const { spawn } = require("node:child_process");
  let held;
  await assert.rejects(keepDisplayOn({
    hold: () => (held = spawn("sleep", ["30"], { stdio: "ignore" })),
    wake: async () => { throw new MacError("no app is frontmost"); },
  }), /no app is frontmost/);
  assert.ok(await gone(held.pid));
});

// macos.js as it loads over a stand-in for osascript: `answer` is given every AppleScript it
// would run and returns what the script prints, and `jxa` the arguments after every
// JavaScript and the script, returning what it prints, "" by default, or undefined for one
// that never answers.
function macOver(answer, jxa = () => "") {
  const childProcess = require("node:child_process");
  const file = require.resolve("../macos.js");
  const [execFile, loaded] = [childProcess.execFile, require.cache[file]];
  childProcess.execFile = (command, args, done) => {
    assert.equal(command, "osascript");
    // A script `jxa` gives no answer for never answers.
    const said = args[0] === "-l" ? jxa(args.slice(4), args[3]) : answer(args.at(-1));
    if (said !== undefined) setImmediate(() => done(null, `${said}\n`, ""));
    return { kill: () => {} };
  };
  delete require.cache[file];
  try {
    return require(file);
  } finally {
    childProcess.execFile = execFile;
    require.cache[file] = loaded;
  }
}

// System Events as the scripts of macos.js find it, with Live in front or behind another app.
// `did` lists the scripts that act, in order: every one but those that only look. The first
// `lostFront` scripts that look for Live in front and type find another app there, as when
// the user clicks away after Live has come forward. `looks` counts the scripts that wake the
// display and look, and `after` is what the script that activates Live says.
function fakeSystemEvents({ front = false, lostFront = 0, running = true, after = "true" } = {}) {
  const did = [];
  const answer = (script) => {
    if (/^tell application "System Events"\nif frontmost of process "Live" then\n/.test(script)) {
      if (lostFront > 0) {
        lostFront--;
        front = false;
        return "";
      }
      did.push(script);
      return front ? "typed" : "";
    }
    did.push(script);
    return "";
  };
  const events = { did, looks: 0 };
  const jxa = (args, script) => {
    if (/IOPMAssertionDeclareUserActivity/.test(script)) {
      events.looks++;
      return JSON.stringify({ app: true, live: running ? { id: "com.example.live", front } : null });
    }
    assert.match(script, /\.activate\(\)/);
    did.push(`activate ${args[0]}`);
    front = after === "true";
    return after;
  };
  return Object.assign(events, { mac: () => macOver(answer, jxa) });
}

const ACTIVATE = "activate com.example.live";

test("wakeDisplay with no app frontmost says that, and nothing of Live, which a caller may not be bringing to the front", async () => {
  await assert.rejects(macOver(() => "", () => '{"app":false,"live":null}').wakeDisplay({ timeoutMs: 100 }),
    (error) => error.message === "No app is frontmost 100 ms after declaring user activity");
});

test("activate calls the function it is given just before it tells Live to activate, and tells Live nothing if the function throws", async () => {
  const events = fakeSystemEvents();
  await events.mac().activate({ refuse: () => events.did.push("asked") });
  assert.deepEqual(events.did, ["asked", ACTIVATE]);

  const refused = fakeSystemEvents();
  await assert.rejects(refused.mac().activate({ refuse: () => { throw new Error("stopped"); } }), /^Error: stopped$/);
  assert.deepEqual(refused.did, []);
});

test("activate wakes the display and looks once, activates nothing with Live in front, and says whether Live stayed there", async () => {
  const inFront = fakeSystemEvents({ front: true });
  assert.equal(await inFront.mac().activate(), true);
  assert.deepEqual([inFront.looks, inFront.did], [1, []]);

  const behind = fakeSystemEvents();
  assert.equal(await behind.mac().activate(), true);
  assert.deepEqual([behind.looks, behind.did], [1, [ACTIVATE]]);

  assert.equal(await fakeSystemEvents({ after: "false" }).mac().activate(), false);
  await assert.rejects(fakeSystemEvents({ after: "late" }).mac().activate({ timeoutMs: 100 }), /^Error: Timed out after 100 ms waiting for Live to come to the front$/);
  await assert.rejects(fakeSystemEvents({ running: false }).mac().activate(), /^Error: Live isn't running$/);
});

test("wakeDisplay resolves with no Live running, as before Live is started", async () => {
  assert.equal(await fakeSystemEvents({ running: false }).mac().wakeDisplay(), null);
});

test("typeInLive calls the function it is given before Live is activated and again just before the keys, and types nothing if it throws then", async () => {
  const events = fakeSystemEvents();
  await events.mac().typeInLive("key code 53", { refuse: () => events.did.push("asked") });
  assert.equal(events.did.length, 4);
  assert.deepEqual(events.did.slice(0, 3), ["asked", ACTIVATE, "asked"]);
  assert.match(events.did[3], /key code 53/);

  // Refused once Live has come forward, as when Stop comes meanwhile.
  const refused = fakeSystemEvents();
  let asked = 0;
  const refuse = () => { if (++asked === 2) throw new Error("stopped"); };
  await assert.rejects(refused.mac().typeInLive("key code 53", { refuse }), /^Error: stopped$/);
  assert.deepEqual(refused.did, [ACTIVATE]);

  // And with Live in front already, where nothing is activated.
  const inFront = fakeSystemEvents({ front: true });
  await assert.rejects(inFront.mac().typeInLive("key code 53", { refuse: () => { throw new Error("stopped"); } }), /^Error: stopped$/);
  assert.deepEqual(inFront.did, []);
});

test("typeInLive types only in the script that finds Live in front, activating it again if another app came forward", async () => {
  const events = fakeSystemEvents({ lostFront: 1 });
  await events.mac().typeInLive("key code 53");
  assert.equal(events.did.length, 3);
  assert.deepEqual(events.did.slice(0, 2), [ACTIVATE, ACTIVATE]);
  assert.match(events.did[2], /key code 53/);

  const lost = fakeSystemEvents({ lostFront: 3 });
  await assert.rejects(lost.mac().typeInLive("key code 53"), /Live didn't stay in front after 3 tries, so nothing was typed/);
  assert.deepEqual(lost.did, [ACTIVATE, ACTIVATE, ACTIVATE]);
});

test("typeIfLiveInFront looks for Live in front and types in one script, and activates nothing", async () => {
  for (const front of [true, false]) {
    const events = fakeSystemEvents({ front });
    await events.mac().typeIfLiveInFront("key code 53");
    assert.deepEqual(events.did, ['tell application "System Events" to if frontmost of process "Live" then key code 53']);
  }
});

test("waitForNoModifiers refuses a time that is no finite number of ms, and gives up on a script that doesn't answer 1 s after its time", async () => {
  const mac = macOver(() => "", () => undefined);
  for (const ms of [undefined, NaN, -1, Infinity]) await assert.rejects(mac.waitForNoModifiers(ms), /time to wait/);
  const started = Date.now();
  await assert.rejects(mac.waitForNoModifiers(50), /didn't answer/);
  assert.ok(Date.now() - started < 3000);
});

test("waitForNoModifiers gives its script the time to wait, and resolves with whether no modifier key was held by then", async () => {
  for (const [said, free] of [["free", true], ["held", false]]) {
    const given = [];
    const mac = macOver(() => "", (args) => { given.push(args); return said; });
    assert.equal(await mac.waitForNoModifiers(2000), free);
    assert.deepEqual(given, [["2000"]]);
  }
});
