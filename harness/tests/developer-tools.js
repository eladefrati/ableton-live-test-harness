"use strict";

// Whether Xcode or the Command Line Tools are installed, which a test that builds a Swift
// helper needs. xcode-select fails without them, where swiftc would open the install dialog.
const { execFileSync } = require("node:child_process");

const hasDeveloperTools = (() => {
  try { execFileSync("xcode-select", ["-p"], { stdio: "ignore" }); return true; } catch { return false; }
})();

module.exports = { hasDeveloperTools };
