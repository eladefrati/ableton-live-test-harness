#!/usr/bin/env node
"use strict";

// Puts the modification times of a repo's copy on another Mac in the order the originals have,
// for remote.sh. Its sync leaves an unchanged file's time alone and gives a changed one the time
// it arrived, so that a build on the remote compiles what changed. rsync writes files in the
// order of their paths, build/ before src/, so a program copied with its sources would look
// older than they are, and a check that refuses a program built before its sources' last change
// would refuse a good one. A program built again to the same bytes isn't copied again, and would
// look older than a source that changed.
//
// Files under build/ and build-*/ in the repo's folder are products, and the others sources.
// After `order`:
//   - the sources that arrived since `start` are in the order they changed in here;
//   - a product is newer than each source that isn't newer than it here, and older than each
//     source that changed after it was made. A product already so keeps its time.
// A source with a new time here but the same content counts as unchanged.
//
//   node harness/copied-times.js list <folder>            each file and its time, for `order`
//   node harness/copied-times.js order <folder> <start>   sets the times in the copy <folder>,
//                                                         from `list` on stdin; <start> is the
//                                                         copy's clock before the sync, in ms

const fs = require("node:fs");
const path = require("node:path");

const SKIPPED = new Set([".git", ".venv", "node_modules", "__pycache__"]);
// In ms. A product goes between two sources that arrived together, so its gap is the smaller.
// Both are well above what a time in ms as a double can tell apart (0.0002).
const SOURCE_GAP = 0.01;
const PRODUCT_GAP = 0.003;

const isProduct = (file) => /^build(-[^/]*)?\//.test(file);

// Every file in `folder` as [its path there, its time in ms], without what is never synced.
function listTimes(folder) {
  const files = [];
  const walk = (inside) => {
    for (const entry of fs.readdirSync(path.join(folder, inside), { withFileTypes: true })) {
      if (SKIPPED.has(entry.name)) continue;
      const file = path.join(inside, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) files.push([file, fs.lstatSync(path.join(folder, file)).mtimeMs]);
    }
  };
  walk("");
  return files;
}

// The new times of the copy's files, as [path, ms], for those that need one. Each file is
// { file, here, there }: its path, and its time in ms in the original and in the copy.
function orderedTimes(files, start) {
  const sources = files.filter((f) => !isProduct(f.file)).sort((a, b) => a.here - b.here);
  const changes = [];
  let arrived = 0;
  for (const source of sources) {
    if (source.there < start) continue;
    source.there = start + SOURCE_GAP * arrived++;
    changes.push([source.file, source.there]);
  }
  for (const { file, here, there } of files.filter((f) => isProduct(f.file))) {
    let newest = -Infinity;
    for (const source of sources) if (source.here <= here) newest = Math.max(newest, source.there);
    const changedSince = sources.some((s) => s.here > here && s.there > newest && s.there <= there);
    if (newest !== -Infinity && (there <= newest || changedSince)) changes.push([file, newest + PRODUCT_GAP]);
  }
  return changes;
}

function order(folder, start, listed) {
  const files = [];
  for (const [file, here] of listed) {
    const stat = fs.lstatSync(path.join(folder, file), { throwIfNoEntry: false });
    if (stat?.isFile()) files.push({ file, here, there: stat.mtimeMs });
  }
  for (const [file, ms] of orderedTimes(files, start)) fs.utimesSync(path.join(folder, file), ms / 1000, ms / 1000);
}

if (require.main === module) {
  const [command, folder, start] = process.argv.slice(2);
  if (command === "list" && folder) {
    process.stdout.write(JSON.stringify(listTimes(folder)));
  } else if (command === "order" && folder && Number(start) > 0) {
    order(folder, Number(start), JSON.parse(fs.readFileSync(0, "utf8")));
  } else {
    console.error("usage: copied-times.js list <folder> | order <folder> <start>");
    process.exitCode = 2;
  }
}

module.exports = { orderedTimes };
