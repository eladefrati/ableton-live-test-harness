"use strict";

const { execFileSync } = require("node:child_process");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { componentsNamed } = require("../plugin.js");
const { hasDeveloperTools } = require("./developer-tools.js");
const { NAME, MAKER, CODES, BUNDLE, BUNDLE_ID, infoPlist, isMenuPlugin, build, install, remove } = require("../checks/menu-plugin.js");

// A Components folder of the test's own, deleted after it.
function componentsFolder(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "menu-plugin-test-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

// A stand-in for the build: a bundle holding only the plug-in's Info.plist and `mark`.
const builds = (mark, made = []) => async (folder) => {
  made.push(folder);
  const bundle = path.join(folder, BUNDLE);
  fs.mkdirSync(path.join(bundle, "Contents"), { recursive: true });
  fs.writeFileSync(path.join(bundle, "Contents", "Info.plist"), infoPlist());
  fs.writeFileSync(path.join(bundle, "Contents", "mark"), mark);
  return bundle;
};
const markOf = (components) => fs.readFileSync(path.join(components, BUNDLE, "Contents", "mark"), "utf8");

test("install puts the built bundle in the Components folder, which it makes, and deletes the folder it built in", async (t) => {
  const components = path.join(componentsFolder(t), "Components");
  const made = [];
  const bundle = await install({ components, make: builds("first", made) });
  assert.equal(bundle, path.join(components, BUNDLE));
  assert.equal(markOf(components), "first");
  assert.ok(isMenuPlugin(bundle));
  assert.deepEqual(made.map((folder) => fs.existsSync(folder)), [false]);
});

test("install replaces a bundle of the plug-in that an earlier run left", async (t) => {
  const components = componentsFolder(t);
  await install({ components, make: builds("left") });
  await install({ components, make: builds("new") });
  assert.equal(markOf(components), "new");
});

test("install refuses a bundle at its path that isn't the plug-in's, building nothing and leaving it", async (t) => {
  const components = componentsFolder(t);
  const other = path.join(components, BUNDLE, "Contents");
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, "Info.plist"), infoPlist().replace(BUNDLE_ID, "com.example.other"));
  const made = [];
  await assert.rejects(install({ components, make: builds("new", made) }), /isn't the harness's Menu Plugin, so it is left as it is and nothing is installed$/);
  assert.deepEqual(made, []);
  assert.ok(fs.readFileSync(path.join(other, "Info.plist"), "utf8").includes("com.example.other"));
});

test("an install whose build fails leaves the bundle an earlier run left, and no folder it built in", async (t) => {
  const components = componentsFolder(t);
  await install({ components, make: builds("left") });
  let folder;
  await assert.rejects(install({ components, make: async (given) => { folder = given; throw new Error("no compiler"); } }), /no compiler/);
  assert.equal(markOf(components), "left");
  assert.equal(fs.existsSync(folder), false);
});

test("an install whose copy is cut short leaves the bundle an earlier run left, and nothing else in the Components folder", async (t) => {
  const components = componentsFolder(t);
  await install({ components, make: builds("left") });
  // A file the copy can't read ends it part of the way through the bundle.
  const unreadable = async (folder) => {
    const bundle = await builds("new")(folder);
    fs.mkdirSync(path.join(bundle, "Contents", "MacOS"));
    fs.writeFileSync(path.join(bundle, "Contents", "MacOS", "binary"), "code", { mode: 0o000 });
    return bundle;
  };
  await assert.rejects(install({ components, make: unreadable }), /EACCES/);
  assert.equal(markOf(components), "left");
  assert.deepEqual(fs.readdirSync(components), [BUNDLE]);
});

test("install refuses a bundle put at its path during the build that isn't the plug-in's, leaving it", async (t) => {
  const components = componentsFolder(t);
  const other = path.join(components, BUNDLE, "Contents");
  const meanwhile = async (folder) => {
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(other, "Info.plist"), infoPlist().replace(BUNDLE_ID, "com.example.other"));
    return builds("new")(folder);
  };
  await assert.rejects(install({ components, make: meanwhile }), /isn't the harness's Menu Plugin, so it is left as it is and nothing is installed$/);
  assert.ok(fs.readFileSync(path.join(other, "Info.plist"), "utf8").includes("com.example.other"));
  assert.deepEqual(fs.readdirSync(components), [BUNDLE]);
});

test("install and remove each delete the half copy that a run killed during its install left", async (t) => {
  const components = componentsFolder(t);
  const half = path.join(components, `${BUNDLE}.installing`);
  fs.mkdirSync(path.join(half, "Contents"), { recursive: true });
  await install({ components, make: builds("new") });
  assert.deepEqual(fs.readdirSync(components), [BUNDLE]);
  fs.mkdirSync(path.join(half, "Contents"), { recursive: true });
  assert.equal(remove({ components }), true);
  assert.deepEqual(fs.readdirSync(components), []);
  fs.mkdirSync(path.join(half, "Contents"), { recursive: true });
  assert.equal(remove({ components }), false);
  assert.deepEqual(fs.readdirSync(components), []);
});

test("remove deletes the installed plug-in and says so, and leaves anything else at its path", async (t) => {
  const components = componentsFolder(t);
  assert.equal(remove({ components }), false);
  await install({ components, make: builds("first") });
  assert.equal(remove({ components }), true);
  assert.equal(fs.existsSync(path.join(components, BUNDLE)), false);
  const other = path.join(components, BUNDLE, "Contents");
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, "Info.plist"), infoPlist().replace(BUNDLE_ID, "com.example.other"));
  assert.equal(remove({ components }), false);
  assert.ok(fs.existsSync(path.join(other, "Info.plist")));
});

// Builds the real plug-in with clang and swiftc.
test("build makes a signed bundle that names one effect, Menu Plugin, and exports the factory function its Info.plist names",
  { skip: !hasDeveloperTools && "no developer tools", timeout: 300000 }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "menu-plugin-test-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const bundle = await build(folder);
  const plist = path.join(bundle, "Contents", "Info.plist");
  const components = JSON.parse(execFileSync("plutil", ["-extract", "AudioComponents", "json", "-o", "-", plist], { encoding: "utf8" }));
  assert.deepEqual(componentsNamed([{ bundle, components }], NAME), { found: [{ bundle, ...CODES, maker: MAKER, name: NAME }], others: [] });
  const executable = execFileSync("plutil", ["-extract", "CFBundleExecutable", "raw", "-o", "-", plist], { encoding: "utf8" }).trim();
  const exported = execFileSync("nm", ["-gU", path.join(bundle, "Contents", "MacOS", executable)], { encoding: "utf8" });
  assert.match(exported, new RegExp(` T _${components[0].factoryFunction}$`, "m"));
  execFileSync("codesign", ["--verify", bundle]);
});
