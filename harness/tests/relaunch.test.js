"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const dgram = require("node:dgram");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { answerFor, tempProjectsSince, crashPrefix, parseArgs, warmUp, waitUp, waitForUpdate, updaterRuns, updateRuns, updateReady, pendingUpdate, SUITE, installedLives, readApp, chooseLive } = require("../relaunch.js");
const { Live } = require("../live.js");
const { encode, decode } = require("../osc.js");
const { tempFolder } = require("./temp-folder.js");

test("warmUp creates and deletes an audio and a MIDI track, waiting past the client's timeout", async () => {
  // A fake AbletonOSC whose first track creation holds it for 500 ms, as Live does when the
  // default track loads plug-ins, against a client that gives up after 200 ms.
  const PORT = 21010;
  const REPLY_PORT = 21011;
  const seen = [];
  let tracks = 1;
  let busyUntil = 0;
  const server = dgram.createSocket("udp4");
  server.on("message", (data) => {
    const { address, args } = decode(data);
    seen.push([address, ...args]);
    if (address === "/live/song/create_audio_track" || address === "/live/song/create_midi_track") {
      if (tracks === 1 && busyUntil === 0) busyUntil = Date.now() + 500;
      tracks++;
    }
    if (address === "/live/song/delete_track") tracks--;
    const reply = address === "/live/song/get/num_tracks" ? [address, tracks] : address === "/live/test" ? [address, "ok"] : null;
    if (reply) setTimeout(() => server.send(encode(reply[0], reply.slice(1)), REPLY_PORT, "127.0.0.1"), Math.max(0, busyUntil - Date.now()));
  });
  await new Promise((resolve) => server.bind(PORT, "127.0.0.1", resolve));
  const live = await new Live({ port: PORT, replyPort: REPLY_PORT, timeout: 200 }).open();
  try {
    await warmUp(live, 2000);
  } finally {
    live.close();
    server.close();
  }
  assert.deepEqual(seen, [
    ["/live/song/create_audio_track", -1],
    ["/live/song/get/num_tracks"],
    ["/live/song/delete_track", 1],
    ["/live/song/create_midi_track", -1],
    ["/live/song/get/num_tracks"],
    ["/live/song/delete_track", 1],
    ["/live/test"],
  ]);
  assert.equal(tracks, 1);
});

// What waitUp uses of the machine: whether Live's updater runs, look by look, and the text in
// Live's windows, a function. `looks` counts the reads of that text.
function startingMac(updater, text = () => "") {
  const system = { looks: 0, updaterRuns: async () => updater.shift() ?? false, windowText: async () => { system.looks++; return text(); } };
  return system;
}
const silent = { query: async () => { throw new Error("No reply"); } };
const UPDATING = "Live There is an automatic update of Live currently in progress. Press OK to close this dialog and "
  + "then wait a few moments before trying to restart Live again. OK";

test("waitUp stops at Live's message that an update is in progress, and names it", async () => {
  // The updater has ended by the time the message is read; Live still shows it.
  const system = startingMac([true], () => UPDATING);
  await assert.rejects(waitUp(silent, Date.now(), "/set.als", { system, timeout: 20000 }), /automatic update of it was being put in place.*run relaunch\.js again/);
  assert.equal(system.looks, 1);
});

test("waitUp goes on past an updater that ran while Live started, once Live answers", async () => {
  const file = __filename;
  let asked = 0;
  const live = { query: async () => { if (asked++ === 0) throw new Error("No reply"); }, dialog: async () => null, get: async () => file };
  await waitUp(live, Date.now(), file, { system: startingMac([true]), timeout: 20000 });
  assert.equal(asked, 2);
});

test("waitUp with no answer from AbletonOSC reads Live's windows only if the updater ran, and names the update then if it can't read them", async () => {
  const quiet = startingMac([], () => UPDATING);
  await assert.rejects(waitUp(silent, Date.now(), "/set.als", { system: quiet, timeout: 500 }),
    (error) => /AbletonOSC may not be a Control Surface/.test(error.message) && !/update/.test(error.message));
  assert.equal(quiet.looks, 0);
  const unreadable = startingMac([true], () => { throw new Error("no Screen Recording"); });
  await assert.rejects(waitUp(silent, Date.now(), "/set.als", { system: unreadable, timeout: 500 }),
    /Live's updater ran as Live started.*Live's windows couldn't be read: no Screen Recording/);
});

// A read of Live's windows that goes on until it is stopped, as a stuck capture does.
const stuckRead = (system) => (signal) => {
  system.looks++;
  return new Promise((resolve, reject) => signal?.addEventListener("abort", () => { system.stopped = true; reject(new Error("stopped")); }));
};

test("waitUp gives up at its time while a read of Live's windows is stuck, and stops the read", { timeout: 8000 }, async () => {
  const system = startingMac([true]);
  system.windowText = stuckRead(system);
  const began = Date.now();
  await assert.rejects(waitUp(silent, began, "/set.als", { system, timeout: 1500 }), /AbletonOSC didn't answer within 1.5 s/);
  assert.ok(Date.now() - began < 5000);
  assert.deepEqual([system.looks, system.stopped], [1, true]);
});

test("waitUp goes on asking Live while a slow read of its windows runs, and stops the read once Live is up", { timeout: 8000 }, async () => {
  const system = startingMac([true]);
  system.windowText = stuckRead(system);
  const began = Date.now();
  const live = { query: async () => { if (Date.now() - began < 1500) throw new Error("No reply"); }, dialog: async () => null, get: async () => __filename };
  assert.ok(await waitUp(live, began, __filename, { system, timeout: 20000 }) < 5000);
  assert.deepEqual([system.looks, system.stopped], [1, true]);
});

test("waitUp asks Live once more at the end of its time if the updater ran, and only then", async () => {
  // Live answers from the second time it is asked, which comes after waitUp's time.
  const live = () => {
    let asked = 0;
    return { query: async () => { if (asked++ === 0) throw new Error("No reply"); }, dialog: async () => null, get: async () => __filename };
  };
  await waitUp(live(), Date.now(), __filename, { system: startingMac([true]), timeout: 500 });
  await assert.rejects(waitUp(live(), Date.now(), __filename, { system: startingMac([]), timeout: 500 }), /AbletonOSC didn't answer/);
});

// waitForUpdate on a machine where looks[0] is what of an update runs at its first look
// (updateRuns), or the error it fails with, looks[1] at its second, and so on, the last staying:
// what it says, the apps it asks about, how many looks are left, and its promise.
const UPDATER = { updater: true, connector: false };
const CONNECTOR = { updater: false, connector: true };
const NOTHING = { updater: false, connector: false };
function waitingFor([...looks], { pending = null, ...options } = {}) {
  const said = [];
  const asked = new Set();
  const runs = async (app) => {
    asked.add(app);
    const look = looks.length > 1 ? looks.shift() : looks[0];
    if (look instanceof Error) throw look;
    return look;
  };
  return { said, asked, left: () => looks.length, waited: waitForUpdate(pending, (text) => said.push(text), { runs, everyMs: 5, ...options }) };
}
const APP = "/Applications/Ableton Live 12 Standard.app";

test("waitForUpdate says nothing and goes on after one look when no update is pending and no updater runs", async () => {
  // The connector runs for the first seconds of every Live, with no update.
  for (const look of [NOTHING, CONNECTOR]) {
    const { said, asked, waited } = waitingFor([look, UPDATER]);
    await waited;
    assert.deepEqual([said, [...asked]], [[], [null]]);
  }
});

test("waitForUpdate waits until Live's updater has ended, and says so, whether or not an update was pending", async () => {
  for (const pending of [null, APP]) {
    const { said, waited } = waitingFor([UPDATER, UPDATER, NOTHING], { pending });
    await waited;
    assert.equal(said.length, 2);
    assert.match(said[0], /^info an update of Live is being put in place: waiting up to 60 s for it to finish/);
    assert.match(said[1], /^info the update has finished, after \d+\.\d s$/);
  }
});

test("waitForUpdate with an update pending waits for the connector to start the updater, and for that to end", async () => {
  const { said, asked, waited } = waitingFor([CONNECTOR, CONNECTOR, UPDATER, UPDATER, NOTHING], { pending: APP });
  await waited;
  assert.match(said.at(-1), /the update has finished/);
  assert.deepEqual([...asked], [APP]);
});

test("waitForUpdate starts Live when the connector starts no updater within its time", async () => {
  const { said, waited } = waitingFor([CONNECTOR], { pending: APP, connectorMs: 30 });
  await waited;
  assert.match(said.at(-1), /^info no updater has started after \d+\.\d s: starting Live$/);
});

test("waitForUpdate throws at its limit only with the updater still running", async () => {
  const { waited } = waitingFor([UPDATER], { timeout: 30 });
  await assert.rejects(waited, /still being put in place after 0\.03 s.*Live isn't started.*run relaunch\.js again/);
  await waitingFor([CONNECTOR], { pending: APP, timeout: 10, connectorMs: 30 }).waited;
});

test("updateRuns tells the updater, and the connector of the app given only, from one listing", async () => {
  const connector = (app) => `${app}/Contents/App-Resources/Extensions/WebConnector/Ableton Web Connector`;
  const other = "/Applications/Ableton Live 12 Standard.app.Old";
  const updater = "/private/var/folders/x/T/tmpabc/Ableton Swapper";
  let listings = 0;
  const of = (...lines) => updateRuns(APP, async () => { listings++; return `${["/sbin/launchd", ...lines].join("\n")}\n`; });
  assert.deepEqual(await of(connector(APP), updater), { updater: true, connector: true });
  assert.deepEqual(await of(connector(APP)), CONNECTOR);
  assert.deepEqual(await of(connector(other), `${updater} Two`), NOTHING);
  assert.equal(listings, 3);
});

test("updateRuns finds the connector of an app whose path isn't ASCII, whatever the locale", async (t) => {
  // ps gives a program's name as it was started; each app's name is written in either Unicode form.
  const { LANG, LC_ALL, LC_CTYPE } = process.env;
  t.after(() => { for (const [name, value] of Object.entries({ LANG, LC_ALL, LC_CTYPE })) if (value !== undefined) process.env[name] = value; });
  for (const name of ["LANG", "LC_ALL", "LC_CTYPE"]) delete process.env[name];
  const app = `/Applications/M\u00fcsik ${process.pid}/Ableton Live 12 Standard.app`;
  const child = spawn("/bin/sleep", ["30"], { argv0: `${app}/Contents/Ableton Web Connector`, stdio: "ignore" });
  t.after(() => child.kill());
  await new Promise((resolve) => child.once("spawn", resolve));
  assert.equal((await updateRuns(app)).connector, true);
  assert.equal((await updateRuns(app.normalize("NFD"))).connector, true);
});

test("a look at what runs that fails isn't taken for nothing running", async () => {
  await assert.rejects(updateRuns(APP, async () => { throw new Error("no more processes"); }), /no more processes/);
  // pgrep exits with 1 when nothing matches, and with another status or none when it fails.
  const failing = (code) => () => Promise.reject(new Error("pgrep failed", { cause: { code } }));
  assert.equal(await updaterRuns(failing(1)), false);
  assert.equal(await updaterRuns(async () => "101\n"), true);
  await assert.rejects(updaterRuns(failing(3)), /pgrep failed/);
  await assert.rejects(updaterRuns(failing("EAGAIN")), /pgrep failed/);
});

test("waitForUpdate looks again after a look that failed, and throws at its limit if it still can't tell", async () => {
  const failed = new Error("no more processes");
  const seen = waitingFor([UPDATER, failed, UPDATER, NOTHING]);
  await seen.waited;
  assert.equal(seen.left(), 1);
  assert.match(seen.said.at(-1), /the update has finished/);
  const quiet = waitingFor([failed, NOTHING]);
  await quiet.waited;
  assert.deepEqual(quiet.said, []);
  await assert.rejects(waitingFor([failed], { timeout: 30 }).waited, /Can't tell whether an update of Live is being put in place: no more processes.*Live isn't started/);
});

test("pendingUpdate is the Live that ran, or the one about to start if none did, when its connector had an update ready", async (t) => {
  const folder = tempFolder(t);
  const ready = "INFO:2030-01-02 03:04:05,678:abl.webconnector.main:Start\nINFO:2030-01-02 03:04:06,678:abl.webconnector.main:Notifying Live that the update is ready to apply\n";
  // Each app's preferences folder is found before Live quits: the update then changes its version.
  let updated = false;
  const folderOf = async (app) => path.join(folder, `${path.basename(app)}${updated ? " new" : ""}`);
  for (const name of ["Old.app", "New.app"]) fs.mkdirSync(path.join(folder, name));
  const pending = async (running, app) => {
    updated = false;
    const find = await pendingUpdate(running, app, folderOf);
    updated = true;
    return find();
  };
  assert.equal(await pending("/A/Old.app", "/A/New.app"), null);
  fs.writeFileSync(path.join(folder, "Old.app", "wc.log"), ready);
  assert.equal(await pending("/A/Old.app", "/A/New.app"), "/A/Old.app");
  assert.equal(await pending(null, "/A/New.app"), null);
  assert.equal(await pending(null, "/A/Old.app"), "/A/Old.app");
  assert.equal(await (await pendingUpdate(null, "/A/Old.app", async () => { throw new Error("no Info.plist"); }))(), null);
});

test("updateReady reads the last session of the connector's log only", (t) => {
  const log = path.join(tempFolder(t), "wc.log");
  const line = (text) => `INFO:2030-01-02 03:04:05,678:abl.webconnector.${text}\n`;
  const started = line("main:Start");
  const ready = line("main:Notifying Live that the update is ready to apply");
  const written = (text) => { fs.writeFileSync(log, text); return updateReady(log); };
  assert.equal(written(started + ready + line("main:Waiting for Live to terminate")), true);
  assert.equal(written(`${started}${ready}${line("main:End")}`), true);
  assert.equal(written(started + ready + started), false);
  assert.equal(written(started + line("auto_updates:Found update to 12.4.5")), false);
  assert.equal(updateReady(`${log}.missing`), false);
});

test("answerFor discards changes and deletes temp recordings, and knows no other dialog", () => {
  // Messages as Live 12.4.25b1 showed them on quitting.
  assert.equal(answerFor('Save changes to "Untitled" before closing?'), 0);
  assert.equal(answerFor("Would you like to delete the temporary files in "
    + "/Users/someone/Music/Ableton/Live Recordings/2026-11-01 220000 Temp Project?"), 2);
  assert.equal(answerFor("This action will stop audio. Proceed?"), null);
  assert.equal(answerFor(""), null);
});

test("tempProjectsSince keeps the Temp Projects named at or after the start's second", () => {
  const names = [
    "2026-11-01 221000 Temp Project",
    "2026-11-01 222000 Temp Project",
    "2026-11-01 223000 Temp Project",
    "2026-11-01 224000 My Set Project",
    ".DS_Store",
  ];
  const started = new Date(2026, 10, 1, 22, 15, 1, 500).getTime();
  assert.deepEqual(tempProjectsSince(names, started), ["2026-11-01 222000 Temp Project", "2026-11-01 223000 Temp Project"]);
  assert.deepEqual(tempProjectsSince(names, new Date(2026, 10, 1, 22, 10, 0).getTime()).length, 3);
});

test("crashPrefix names a time as Live's Crash folder does", () => {
  assert.equal(crashPrefix(new Date(2026, 10, 1, 9, 5, 7)), "2026_11_01__09_05_07_");
});

test("parseArgs reads --kill, --suite, --app <path> and --plugin <name>, and refuses anything else", () => {
  assert.deepEqual(parseArgs([]), { kill: false, suite: false, plugin: null, app: null });
  assert.equal(parseArgs(["--app", "/Applications/Live.app"]).app, "/Applications/Live.app");
  assert.throws(() => parseArgs(["--app"]), /needs the path/);
  assert.deepEqual(parseArgs(["--kill", "--plugin", "Other Plugin", "--suite"]), { kill: true, suite: true, plugin: "Other Plugin", app: null });
  assert.throws(() => parseArgs(["--plugin"]), /needs the plug-in's name/);
  assert.throws(() => parseArgs(["--plugin", "--kill"]), /needs the plug-in's name/);
  assert.throws(() => parseArgs(["--plugin=Plugin"]), /Unknown option --plugin=Plugin/);
  assert.throws(() => parseArgs(["--plugins", "Plugin"]), /Unknown option --plugins/);
  assert.throws(() => parseArgs(["--suite", "--app", "/Applications/Live.app"]), /pass one/);
});

test("chooseLive takes --app, then --suite, then local.json's app, then the running Live, then the only one installed", () => {
  const installed = ["/Applications/Ableton Live 12 Standard.app", "/Applications/Ableton Live 12 Suite.app"];
  const all = { local: "/Apps/Local.app", running: "/Apps/Running.app", installed };
  assert.equal(chooseLive({ app: "/Apps/Given.app", suite: false }, all), "/Apps/Given.app");
  assert.equal(chooseLive({ app: null, suite: true }, all), SUITE);
  assert.equal(chooseLive({}, all), "/Apps/Local.app");
  assert.equal(chooseLive({}, { ...all, local: null }), "/Apps/Running.app");
  assert.equal(chooseLive({}, { local: null, running: null, installed: [installed[0]] }), installed[0]);
});

test("chooseLive refuses to guess between Lives, or with none installed, and says how to name one", () => {
  const installed = ["/Applications/Ableton Live 12 Standard.app", "/Applications/Ableton Live 12 Suite.app"];
  assert.throws(() => chooseLive({}, { local: null, running: null, installed }),
    /2 are installed \(Ableton Live 12 Standard, Ableton Live 12 Suite\): set "app" in harness\/local.json/);
  assert.throws(() => chooseLive({}, { local: null, running: null, installed: [] }), /none is installed/);
});

test("readApp reads app from local.json, null with no file or no key, and refuses a broken file", (t) => {
  const folder = tempFolder(t);
  const file = path.join(folder, "local.json");
  assert.equal(readApp(file), null);
  fs.writeFileSync(file, JSON.stringify({ clickHost: "click-mac" }));
  assert.equal(readApp(file), null);
  fs.writeFileSync(file, JSON.stringify({ app: "/Applications/Ableton Live 12 Standard.app" }));
  assert.equal(readApp(file), "/Applications/Ableton Live 12 Standard.app");
  fs.writeFileSync(file, "{");
  assert.throws(() => readApp(file), /isn't valid JSON/);
});

test("installedLives lists only the Ableton Live apps in a folder", (t) => {
  const folder = tempFolder(t);
  for (const name of ["Ableton Live 12 Suite.app", "Ableton Live 12 Standard.app", "Max.app", "Ableton Live 12 Suite.txt"]) fs.mkdirSync(path.join(folder, name));
  assert.deepEqual(installedLives(folder), [path.join(folder, "Ableton Live 12 Standard.app"), path.join(folder, "Ableton Live 12 Suite.app")]);
});
