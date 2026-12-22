"use strict";

// Builds, installs and removes the plug-in that checks/context-menu.js runs on: an Audio Unit
// effect whose editor opens a native context menu on a right-click, which no Mac has by
// default (ADR-0024). Its component is menu-plugin.c, compiled with clang, and its editor
// menu-plugin-view.swift, compiled with swiftc; clang links the two into the bundle's one
// binary, so nothing is fetched. The bundle goes into the user's Components folder, where
// Live finds it at its next start, and is signed ad hoc, as a development build is.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const tools = require("../tools.js");

const { escapeXml } = tools;

// As Live shows it: the name after the colon of the component's "Maker: Name".
const NAME = "Menu Plugin";
const MAKER = "Harness";
const CODES = { type: "aufx", subtype: "Menu", manufacturer: "Hrns" };
const BUNDLE_ID = "local.ableton-live-test-harness.menu-plugin";
const BUNDLE = "Harness Menu Plugin.component";
const EXECUTABLE = "menu-plugin";
// The name menu-plugin.c gives its factory function.
const FACTORY = "MenuPluginFactory";
const COMPONENTS = path.join(os.homedir(), "Library", "Audio", "Plug-Ins", "Components");
const CORE = path.join(__dirname, "menu-plugin.c");
const VIEW = path.join(__dirname, "menu-plugin-view.swift");

// The editor as menu-plugin-view.swift lays it out, in points from its top left: its size,
// the middle of the half whose right-click opens the menu and of the half whose right-click
// opens nothing, and the menu's rows, which are Pick's values from 1 on.
const EDITOR = {
  size: [320, 120],
  controls: { Menu: { x: 80, y: 60 }, "No menu": { x: 240, y: 60 } },
  rows: ["Alpha", "Beta", "Gamma"],
};
// The parameters menu-plugin.c publishes, by name, with the highest value of each float:
// over the LOM a plug-in's float reads from 0 to 1 across its range.
const PARAMETERS = { pick: "Pick", openMs: "Open ms", menus: "Menus", rightClicks: "Right-Clicks" };
const RANGES = { [PARAMETERS.openMs]: 20000, [PARAMETERS.menus]: 100, [PARAMETERS.rightClicks]: 100 };

class MenuPluginError extends Error {}

const run = (cmd, args) => tools.run(cmd, args).catch((e) => {
  throw new MenuPluginError(e.message, { cause: e });
});

// The bundle's Info.plist: what macOS needs to list the component, and the factory function
// it calls to make one.
function infoPlist() {
  const string = (key, value) => `<key>${key}</key><string>${escapeXml(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${string("CFBundleIdentifier", BUNDLE_ID)}
${string("CFBundleName", NAME)}
${string("CFBundleExecutable", EXECUTABLE)}
${string("CFBundlePackageType", "BNDL")}
${string("CFBundleVersion", "1")}
${string("CFBundleShortVersionString", "1")}
<key>AudioComponents</key><array><dict>
${string("type", CODES.type)}
${string("subtype", CODES.subtype)}
${string("manufacturer", CODES.manufacturer)}
${string("name", `${MAKER}: ${NAME}`)}
${string("description", NAME)}
${string("factoryFunction", FACTORY)}
<key>version</key><integer>65536</integer>
<key>sandboxSafe</key><true/>
</dict></array>
</dict></plist>
`;
}

// Whether the bundle at `bundle` is this plug-in: one whose Info.plist carries its identifier,
// as infoPlist writes it.
function isMenuPlugin(bundle) {
  try {
    return fs.readFileSync(path.join(bundle, "Contents", "Info.plist"), "utf8")
      .includes(`<key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>`);
  } catch {
    return false;
  }
}

// Builds the bundle in `folder` and resolves with its path. The link is clang's, given the
// folders that hold Swift's libraries: the SDK's, and the toolchain's for the ones that are
// linked in.
async function build(folder) {
  await run("xcode-select", ["-p"]).catch(() => {
    throw new MenuPluginError(`Building ${NAME} needs Xcode or the Command Line Tools (xcode-select --install)`);
  });
  const sdk = (await run("xcrun", ["--show-sdk-path"])).trim();
  const toolchain = path.join(path.dirname((await run("xcrun", ["-f", "swiftc"])).trim()), "..", "lib", "swift", "macosx");
  const bundle = path.join(folder, BUNDLE);
  const contents = path.join(bundle, "Contents");
  fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
  const [core, view] = [path.join(folder, "core.o"), path.join(folder, "view.o")];
  await Promise.all([
    run("clang", ["-c", "-O2", CORE, "-o", core]),
    run("swiftc", ["-O", "-parse-as-library", "-module-name", "MenuPluginView", "-emit-object", VIEW, "-o", view]),
  ]);
  await run("clang", ["-bundle", "-o", path.join(contents, "MacOS", EXECUTABLE), core, view,
    `-L${path.join(sdk, "usr", "lib", "swift")}`, `-L${toolchain}`, "-framework", "AudioToolbox", "-framework", "CoreFoundation"]);
  fs.writeFileSync(path.join(contents, "Info.plist"), infoPlist());
  await run("codesign", ["--force", "--sign", "-", bundle]);
  return bundle;
}

// Builds the plug-in and puts it in `components`, the user's Components folder, and resolves
// with the installed bundle's path. A bundle of this plug-in already there, as a run that was
// killed leaves one, is replaced. Anything else at that path is refused and left as it is.
async function install({ components = COMPONENTS, make = build } = {}) {
  const bundle = path.join(components, BUNDLE);
  if (fs.existsSync(bundle) && !isMenuPlugin(bundle)) {
    throw new MenuPluginError(`${bundle} isn't the harness's ${NAME}, so it is left as it is and nothing is installed`);
  }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "menu-plugin-"));
  try {
    const built = await make(folder);
    fs.rmSync(bundle, { recursive: true, force: true });
    fs.mkdirSync(components, { recursive: true });
    fs.cpSync(built, bundle, { recursive: true });
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
  return bundle;
}

// Deletes the installed plug-in from `components`, and says whether one was there. Anything
// else at its path is left.
function remove({ components = COMPONENTS } = {}) {
  const bundle = path.join(components, BUNDLE);
  if (!isMenuPlugin(bundle)) return false;
  fs.rmSync(bundle, { recursive: true, force: true });
  return true;
}

module.exports = {
  MenuPluginError, NAME, MAKER, CODES, BUNDLE, BUNDLE_ID, COMPONENTS, EDITOR, PARAMETERS, RANGES,
  infoPlist, isMenuPlugin, build, install, remove,
};
