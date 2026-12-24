"use strict";

// A temp folder of the test `t`'s own, deleted with what is in it when the test ends.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function tempFolder(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "harness-test-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

module.exports = { tempFolder };
