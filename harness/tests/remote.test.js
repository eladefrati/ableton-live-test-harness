"use strict";

// remote.sh with two local folders standing in for the two Macs. `ssh` and `rsync` on PATH
// are stand-ins that run the remote's side in a folder of its own, as its home.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const HOST = "stand-in";

// ssh <host> <words...>: runs the words in the remote's home, as ssh runs them in a shell
// there, with only stdin, stdout and stderr, as ssh closes any other open file. With LOGIN set,
// the command's session makes the file LOGIN.waiting and goes on once LOGIN exists, as a slow
// login does. rsync: a
// "<host>:<path>" argument becomes that path in the remote's home. Each fails as a dropped
// connection does when its words hold SSH_FAILS or RSYNC_FAILS.
const SSH = `#!/bin/zsh
while [[ $1 == -o ]]; do shift 2; done
shift
if [[ -n $SSH_FAILS && "$*" == *$SSH_FAILS* ]]; then print -u2 "Connection closed by stand-in"; exit 255; fi
cd "$THERE" && HOME="$THERE" TMPDIR="$THERE_TMP" exec \\
  perl -MPOSIX -e 'POSIX::close($_) for 3..63;
    if ($ENV{LOGIN} && $ARGV[2] =~ /LIVE_HARNESS/) {
      open(my $f, ">", "$ENV{LOGIN}.waiting"); close $f; select(undef, undef, undef, 0.02) until -e $ENV{LOGIN};
    }
    exec @ARGV' zsh -c "$*"
`;
const RSYNC = `#!/bin/zsh
if [[ -n $RSYNC_FAILS && "$*" == *$RSYNC_FAILS* ]]; then print -u2 "rsync: connection unexpectedly closed"; exit 12; fi
args=()
for a in "$@"; do
  if [[ $a == ${HOST}:* ]]; then
    p=\${a#${HOST}:}
    [[ $p == /* ]] || p=$THERE/$p
    args+=("$p")
  else
    args+=("$a")
  fi
done
exec /usr/bin/rsync "\${args[@]}"
`;

// The stand-ins, made once for the file, because macOS scans each new program the first time
// it runs, and a queue of scans held up other test files' programs past their tests' times.
const BIN = fs.mkdtempSync(path.join(os.tmpdir(), "remote-test-bin-"));
process.on("exit", () => fs.rmSync(BIN, { recursive: true, force: true }));
for (const [name, body] of [["ssh", SSH], ["rsync", RSYNC]]) {
  fs.writeFileSync(path.join(BIN, name), body, { mode: 0o755 });
}

// The two Macs, with this Mac's harness clone at `clone` (path parts under the test's folder;
// "here" is this Mac's home), which remote.sh is run from. It takes the folder holding the
// clone as the repos' folder.
function macs(t, clone = ["here", "dev", "ableton-live-test-harness"]) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "remote-test-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (...parts) => path.join(root, ...parts);
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  // The harness as remote.sh copies it: remote.sh itself, and what the remote's side runs of it.
  const remoteSh = at(...clone, "harness", "remote.sh");
  write(remoteSh, fs.readFileSync(path.join(__dirname, "..", "remote.sh")));
  for (const name of ["captures.js", "copied-times.js"]) {
    write(at(...clone, "harness", name), fs.readFileSync(path.join(__dirname, "..", name)));
  }
  // A git repo as remote.sh knows one: a folder with a .git in it, beside the clone.
  const repo = (...parts) => fs.mkdirSync(path.join(at(...clone), "..", ...parts, ".git"), { recursive: true });
  repo(clone[clone.length - 1]);
  fs.mkdirSync(at("there"));
  const environment = (env) => ({
    ...process.env, ZDOTDIR: undefined, HOME: at("here"), TMPDIR: `${at("here-tmp")}/`, LIVE_REMOTE: HOST,
    PATH: `${BIN}:${process.env.PATH}`, THERE: at("there"), THERE_TMP: `${at("there-tmp")}/`, ...env,
  });
  return {
    at, write, repo,
    hereCaptures: at("here-tmp", "ableton-harness-captures"),
    thereCaptures: at("there-tmp", "ableton-harness-captures"),
    // remote.sh run with `words`, and `env` added to its environment.
    runWith: (env, ...words) => spawnSync("zsh", [remoteSh, ...words], {
      encoding: "utf8",
      timeout: RUN_MS,
      env: environment(env),
    }),
    // remote.sh started with `words`, and `env` added to its environment, and left running: its
    // process, which leads a process group as a session's does on the remote, its end as `ended`, and as `closed` the end of all it started, with what they wrote; `said()`, what it wrote so far.
    startWith: (env, ...words) => {
      const child = spawn("zsh", [remoteSh, ...words], { stdio: ["ignore", "ignore", "pipe"], timeout: RUN_MS, env: environment(env), detached: true });
      let stderr = "";
      child.stderr.on("data", (text) => { stderr += text; });
      const at = (event) => new Promise((resolve) => child.on(event, (status) => resolve({ status, stderr })));
      return { child, ended: at("exit"), closed: at("close"), said: () => stderr };
    },
    // Sets a constant of this Mac's remote.sh, such as how often it says that it still waits.
    set: (name, value) => fs.writeFileSync(remoteSh, read(remoteSh).replace(new RegExp(`^${name}=\\d+$`, "m"), `${name}=${value}`)),
    // Whether a lock of remote.sh's on the remote is free.
    free: (lock) => spawnSync("lockf", ["-k", "-s", "-t", "0", at("there", ...LOCKS, lock), "true"]).status === 0,
  };
}

// A run takes about a second; one that hangs is ended, and its test fails, after this.
const RUN_MS = 60000;
const bareRepo = (folder) => assert.equal(spawnSync("git", ["init", "-q", "--bare", folder]).status, 0);
const LOCKS = ["Library", "Application Support", "ableton-live-test-harness"];
const run = (mac, ...words) => mac.runWith({}, ...words);

const read = (file) => fs.readFileSync(file, "utf8");

test("remote.sh copies the repo over, runs the command there, brings its logs back, and exits with its status", (t) => {
  const mac = macs(t);
  mac.repo("project");
  mac.write(mac.at("here", "dev", "project", "file.txt"), "here");
  const ran = run(mac, "project", "sh", "-c", "cat file.txt > ran.txt; mkdir -p tests/live/logs; echo log > tests/live/logs/run.log; exit 3");
  assert.equal(ran.status, 3, ran.stderr);
  assert.equal(read(mac.at("there", "dev", "project", "ran.txt")), "here");
  assert.equal(read(mac.at("here", "dev", "project", "tests", "live", "logs", "run.log")), "log\n");
  assert.ok(!fs.existsSync(mac.at("there", "dev", "project", "tests", "live", "logs", "run.log")), "moved, not copied");
});

const mtime = (file) => fs.statSync(file).mtimeMs;
const DAY_AGO = Date.now() / 1000 - 24 * 60 * 60;

test("remote.sh gives a file whose content changed the time it was copied, and leaves any other's time on the remote alone", (t) => {
  const mac = macs(t);
  mac.repo("project");
  const here = (name) => mac.at("here", "dev", "project", name);
  const there = (name) => mac.at("there", "dev", "project", name);
  for (const name of ["changed.c", "touched.c", "same.c"]) {
    mac.write(here(name), "one");
    fs.utimesSync(here(name), DAY_AGO, DAY_AGO);
  }
  const first = Date.now();
  assert.equal(run(mac, "project", "true").status, 0);
  const before = { touched: mtime(there("touched.c")), same: mtime(there("same.c")) };
  assert.ok(mtime(there("changed.c")) >= first, "a new file gets the time it was copied");
  // Of the same size, and older than the copy, as an edit made before the remote's last build is.
  mac.write(here("changed.c"), "two");
  fs.utimesSync(here("changed.c"), DAY_AGO, DAY_AGO);
  fs.utimesSync(here("touched.c"), new Date(), new Date());
  const second = Date.now();
  assert.equal(run(mac, "project", "true").status, 0);
  assert.equal(read(there("changed.c")), "two");
  assert.ok(mtime(there("changed.c")) >= second);
  assert.deepEqual({ touched: mtime(there("touched.c")), same: mtime(there("same.c")) }, before);
});

test("remote.sh leaves Xcode's intermediate files out and deletes them on the remote, and copies finished programs", (t) => {
  const mac = macs(t);
  mac.repo("project");
  const copied = ["build/Release/program", "build-tests/program", "build-tests/build/program", "build/build/Release/program", "src/x.build/file"];
  const left = ["build/build/Device.build/Release/file.o", "build/build/XCBuildData/data", "spike/build-x/build/Device.build/file.o"];
  for (const name of [...copied, ...left]) mac.write(mac.at("here", "dev", "project", name), "here");
  mac.write(mac.at("there", "dev", "project", "build/build/Old.build/file.o"), "there");
  const ran = run(mac, "project", "true");
  assert.equal(ran.status, 0, ran.stderr);
  for (const name of copied) assert.ok(fs.existsSync(mac.at("there", "dev", "project", name)), name);
  for (const name of [...left, "build/build/Old.build"]) assert.ok(!fs.existsSync(mac.at("there", "dev", "project", name)), name);
});

test("remote.sh keeps a copied program newer than the sources it was built from, and older than one changed since", (t) => {
  const mac = macs(t);
  mac.repo("project");
  const here = (name) => mac.at("here", "dev", "project", name);
  const there = (name) => mtime(mac.at("there", "dev", "project", name));
  let clock = DAY_AGO;
  const write = (name, text) => {
    mac.write(here(name), text);
    clock += 60;
    fs.utimesSync(here(name), clock, clock);
  };
  const sync = () => {
    const ran = run(mac, "project", "true");
    assert.equal(ran.status, 0, ran.stderr);
  };
  write("src/z.c", "one");
  write("src/a.c", "one");
  write("build/program", "one");
  write("docs/notes.txt", "one");
  sync();
  assert.ok(there("build/program") > there("src/a.c"), "first copy");
  assert.ok(there("build/program") > there("src/z.c"), "first copy, in another order than the paths'");
  assert.ok(there("build/program") < there("docs/notes.txt"), "a file changed after the build");
  const kept = there("build/program");
  sync();
  assert.equal(there("build/program"), kept, "nothing changed");

  write("src/a.c", "two");
  sync();
  assert.ok(there("build/program") < there("src/a.c"), "a source changed and not built");
  write("build/program", "one");
  sync();
  assert.ok(there("build/program") > there("src/a.c"), "built again to the same bytes");

  write("src/a.c", "three");
  write("build/program", "two");
  write("src/z.c", "two");
  sync();
  assert.ok(there("build/program") > there("src/a.c"), "source and program copied together");
  assert.ok(there("build/program") < there("src/z.c"), "a source changed after the build, copied with it");
});

test("remote.sh takes a repo one level down beside the clone, and leaves the other folders of its parent on the remote alone", (t) => {
  const mac = macs(t);
  mac.repo("product", "format");
  mac.write(mac.at("here", "dev", "product", "format", "file.txt"), "here");
  mac.write(mac.at("there", "dev", "product", "other", "keep.txt"), "kept");
  const ran = run(mac, "product/format", "sh", "-c", "cat file.txt > ran.txt; mkdir -p tests/live/logs; echo log > tests/live/logs/run.log; exit 3");
  assert.equal(ran.status, 3, ran.stderr);
  assert.equal(read(mac.at("there", "dev", "product", "format", "ran.txt")), "here");
  assert.equal(read(mac.at("there", "dev", "product", "other", "keep.txt")), "kept");
  assert.equal(read(mac.at("here", "dev", "product", "format", "tests", "live", "logs", "run.log")), "log\n");
  assert.ok(!fs.existsSync(mac.at("there", "dev", "product", "format", "tests", "live", "logs", "run.log")), "moved, not copied");
});

test("remote.sh takes a repo one level down whose parent the remote doesn't have yet", (t) => {
  const mac = macs(t);
  mac.repo("product", "format");
  const ran = run(mac, "product/format", "touch", "ran.txt");
  assert.equal(ran.status, 0, ran.stderr);
  assert.ok(fs.existsSync(mac.at("there", "dev", "product", "format", "ran.txt")));
});

test("remote.sh takes the repos from the folder holding a clone of any name, and the same folder on the remote, and gives the command LIVE_HARNESS", (t) => {
  const mac = macs(t, ["here", "code", "harness-clone"]);
  mac.repo("project");
  mac.write(mac.at("here", "code", "project", "file.txt"), "here");
  const ran = run(mac, "project", "sh", "-c", 'cat file.txt > ran.txt; echo "$LIVE_HARNESS" > harness.txt');
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(read(mac.at("there", "code", "project", "ran.txt")), "here");
  assert.equal(read(mac.at("there", "code", "project", "harness.txt")), `${mac.at("there", "code", "harness-clone", "harness")}\n`);
  assert.ok(fs.existsSync(mac.at("there", "code", "harness-clone", "harness", "captures.js")), "the clone synced");
  assert.ok(!fs.existsSync(mac.at("there", "dev")));
});

test("remote.sh run from a clone outside the home folder refuses, and touches nothing on the remote", (t) => {
  const mac = macs(t, ["elsewhere", "ableton-live-test-harness"]);
  mac.repo("project");
  const ran = run(mac, "project", "touch", "ran.txt");
  assert.equal(ran.status, 2, ran.stderr);
  assert.match(ran.stderr, /^remote\.sh: the harness clone must be in a folder under your home folder/);
  assert.deepEqual(fs.readdirSync(mac.at("there")), []);
});

test("remote.sh runs a folder that isn't a git repo, beside the clone or one level down, and brings its logs back", (t) => {
  const mac = macs(t);
  for (const folder of ["folder", "group/folder"]) {
    const parts = folder.split("/");
    mac.write(mac.at("here", "dev", ...parts, "src", "file.txt"), "here");
    const ran = run(mac, folder, "sh", "-c", "cat src/file.txt > ran.txt; mkdir -p tests/live/logs; echo log > tests/live/logs/run.log; exit 3");
    assert.equal(ran.status, 3, `${folder}: ${ran.stderr}`);
    assert.equal(read(mac.at("there", "dev", ...parts, "ran.txt")), "here", folder);
    assert.equal(read(mac.at("here", "dev", ...parts, "tests", "live", "logs", "run.log")), "log\n", folder);
  }
});

test("remote.sh takes a folder whose only repos are in folders the sync leaves alone", (t) => {
  const mac = macs(t);
  mac.repo("folder", "node_modules", "dependency");
  const ran = run(mac, "folder", "touch", "ran.txt");
  assert.equal(ran.status, 0, ran.stderr);
  assert.ok(fs.existsSync(mac.at("there", "dev", "folder", "ran.txt")));
});

test("remote.sh refuses a folder that a sync leaves alone, however it is spelled, and leaves the remote's as it is", (t) => {
  const mac = macs(t);
  for (const name of ["node_modules", ".venv", "__pycache__", "logs"]) {
    mac.write(mac.at("here", "dev", "folder", name, "here.txt"), "here");
    mac.write(mac.at("there", "dev", "folder", name, "there.txt"), "there");
  }
  mac.write(mac.at("here", "dev", "node_modules", "package", "here.txt"), "here");
  fs.symlinkSync(path.join("folder", "node_modules"), mac.at("here", "dev", "link"));
  for (const folder of ["folder/node_modules", "folder/.venv", "folder/__pycache__", "folder/logs", "folder/Node_Modules",
    "node_modules", "node_modules/package", "link"]) {
    const ran = run(mac, folder, "true");
    assert.equal(ran.status, 2, `${folder}: ${ran.stderr}`);
    assert.match(ran.stderr, /^remote\.sh: .* is in a folder named .*, which is never synced/, folder);
  }
  assert.deepEqual(fs.readdirSync(mac.at("there", "dev")), ["folder"]);
  for (const name of ["node_modules", ".venv", "__pycache__", "logs"]) {
    assert.deepEqual(fs.readdirSync(mac.at("there", "dev", "folder", name)), ["there.txt"], name);
  }
});

test("remote.sh refuses a folder that on the remote holds a repo, is in one, or is a link to one that does, and deletes nothing there", (t) => {
  const mac = macs(t);
  const there = (...parts) => mac.at("there", "dev", ...parts);
  for (const folder of ["product", "bare", "copy", "outer/inner", "link", "home", "node/linked"]) {
    mac.write(mac.at("here", "dev", ...folder.split("/"), "notes.txt"), "here");
  }
  // A repo here whose name on the remote is a folder that holds others.
  mac.repo("became-a-repo");
  mac.write(there("product", "format", ".git", "HEAD"), "kept");
  bareRepo(there("bare", "format.git"));
  mac.write(there("copy", ".git", "HEAD"), "kept");
  mac.write(there("outer", ".git", "HEAD"), "kept");
  mac.write(there("outer", "inner", "HEAD"), "kept");
  mac.write(there("became-a-repo", "format", ".git", "HEAD"), "kept");
  fs.symlinkSync("product", there("link"));
  fs.symlinkSync(mac.at("there"), there("home"));
  mac.write(there("node", "node_modules", "package", "HEAD"), "kept");
  fs.symlinkSync(path.join("node_modules", "package"), there("node", "linked"));
  for (const [folder, reason] of [
    ["product", /holds a git repo, .*product\/format:/],
    ["bare", /holds a git repo, .*bare\/format\.git:/],
    ["copy", /holds a git repo, .*copy:/],
    ["outer/inner", /is inside a git repo, .*outer:/],
    ["link", /holds a git repo, .*product\/format:/],
    ["home", /holds the repos' folder/],
    ["node/linked", /is in a folder named node_modules/],
    ["became-a-repo", /holds a git repo, .*became-a-repo\/format:/],
  ]) {
    const ran = run(mac, folder, "true");
    assert.equal(ran.status, 2, `${folder}: ${ran.stderr}`);
    assert.match(ran.stderr, /^remote\.sh: on stand-in, /, folder);
    assert.match(ran.stderr, reason, folder);
  }
  for (const kept of [["product", "format", ".git"], ["copy", ".git"], ["outer", "inner"], ["became-a-repo", "format", ".git"],
    ["node", "node_modules", "package"]]) {
    assert.equal(read(there(...kept, "HEAD")), "kept", kept.join("/"));
  }
  assert.ok(fs.existsSync(there("bare", "format.git", "HEAD")));
  assert.ok(!fs.existsSync(there("ableton-live-test-harness")), "nothing synced");
});

test("remote.sh refuses a link to a folder that holds the repos' folder", (t) => {
  const mac = macs(t);
  fs.rmSync(mac.at("here", "dev", "ableton-live-test-harness", ".git"), { recursive: true });
  fs.symlinkSync(mac.at("here"), mac.at("here", "dev", "home"));
  const ran = run(mac, "home", "true");
  assert.equal(ran.status, 2, ran.stderr);
  assert.match(ran.stderr, /^remote\.sh: .*home holds the repos' folder/);
});

test("remote.sh runs a repo again whose copy on the remote holds a worktree, and one whose run stopped while its .git was copied", (t) => {
  const mac = macs(t);
  gitRepoWithWorktree(mac, "project", ["project", ".worktrees", "branch"]);
  const stopped = mac.runWith({ RSYNC_FAILS: "project/.git/" }, "project/.worktrees/branch", "true");
  assert.notEqual(stopped.status, 0);
  for (const repo of ["project", "project/.worktrees/branch", "project"]) {
    const ran = run(mac, repo, "true");
    assert.equal(ran.status, 0, `${repo}: ${ran.stderr}`);
  }
});

test("remote.sh runs a repo again whose .git is a link, and beside a clone whose .git is one", (t) => {
  const mac = macs(t);
  // Relative, so that the copy's link has no target, as the stand-in remote shares this disk.
  const link = (...folder) => {
    fs.mkdirSync(mac.at("here", "elsewhere", folder.at(-1)), { recursive: true });
    fs.mkdirSync(mac.at("here", "dev", ...folder), { recursive: true });
    fs.symlinkSync(path.join("..", "..", "elsewhere", folder.at(-1)), mac.at("here", "dev", ...folder, ".git"));
  };
  link("project");
  fs.rmdirSync(mac.at("here", "dev", "ableton-live-test-harness", ".git"));
  link("ableton-live-test-harness");
  mac.repo("other");
  for (const repo of ["project", "project", "other", "ableton-live-test-harness"]) {
    const ran = run(mac, repo, "true");
    assert.equal(ran.status, 0, `${repo}: ${ran.stderr}`);
  }
});

test("remote.sh refuses a folder inside a repo, or a tests folder, and leaves the logs waiting on the remote", (t) => {
  const mac = macs(t);
  mac.repo("project");
  bareRepo(mac.at("here", "dev", "format.git"));
  mac.write(mac.at("here", "dev", "project", "tests", "live", "check.js"), "check");
  mac.write(mac.at("here", "dev", "folder", "tests", "live", "check.js"), "check");
  fs.symlinkSync(path.join("project", "tests", "live"), mac.at("here", "dev", "link"));
  const waiting = ["project", "folder"].map((folder) => mac.at("there", "dev", folder, "tests", "live", "logs", "run.log"));
  for (const log of waiting) mac.write(log, "log");
  for (const [folder, reason] of [
    ["project/tests", /is inside a git repo, .*project: give the repo/],
    ["link", /is inside a git repo, .*project: give the repo/],
    ["format.git/hooks", /is inside a git repo, .*format\.git: give the repo/],
    ["folder/tests", /give the folder that holds tests/],
  ]) {
    const ran = run(mac, folder, "true");
    assert.equal(ran.status, 2, `${folder}: ${ran.stderr}`);
    assert.match(ran.stderr, reason, folder);
  }
  for (const log of waiting) assert.equal(read(log), "log");
});

test("remote.sh refuses a folder that holds a git repo or a worktree without being one, and a path that isn't a folder's, and touches nothing on the remote", (t) => {
  const mac = macs(t);
  mac.repo("product", "format");
  mac.repo("a", "b", "c");
  mac.write(mac.at("here", "dev", "deep", "er", "folder", "file.txt"), "not a repo");
  mac.write(mac.at("here", "dev", "worktrees", "branch", ".git"), "gitdir: elsewhere\n");
  fs.symlinkSync("product", mac.at("here", "dev", "link"));
  bareRepo(mac.at("here", "dev", "bare", "format.git"));
  mac.write(mac.at("there", "dev", "keep.txt"), "kept");
  for (const [folders, reason] of [
    // Folders holding a repo one and two levels down, a worktree, a repo through a link, and a
    // bare repo, and a bare repo itself.
    [["product", "a", "a/b", "worktrees", "link", "bare", "bare/format.git"], /^remote\.sh: .* holds a git repo/],
    [["missing", "product/missing"], /^remote\.sh: no such folder/],
    // A repo and a folder too deep, and paths that name a parent of a repo, or a folder by
    // another path than its own.
    [["a/b/c", "deep/er/folder", "", ".", "..", "./product", "product/.", "product/..", "../dev", "/product", "product/", "product//format"], /^remote\.sh: <repo> must be/],
  ]) {
    for (const folder of folders) {
      const ran = run(mac, folder, "touch", "ran.txt");
      assert.equal(ran.status, 2, `${JSON.stringify(folder)}: ${ran.stderr}`);
      assert.match(ran.stderr, reason, JSON.stringify(folder));
    }
  }
  assert.deepEqual(fs.readdirSync(mac.at("there", "dev")), ["keep.txt"]);
  assert.ok(!fs.existsSync(mac.at("there", "ran.txt")));
});

test("remote.sh exits with the shell's status for a command that a signal ends", (t) => {
  const mac = macs(t);
  const ran = run(mac, "ableton-live-test-harness", "sh", "-c", "kill -KILL $$");
  assert.equal(ran.status, 128 + 9, ran.stderr);
});

// A real git repo beside the clone with one commit, and a worktree of it at `worktree` (path
// parts from the repos' folder), on a branch of its own. Resolves with the worktree's commit.
function gitRepoWithWorktree(mac, repo, worktree) {
  const git = (cwd, ...args) => {
    const done = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout.trim();
  };
  const here = mac.at("here", "dev", repo);
  mac.write(path.join(here, "file.txt"), "main");
  git(here, "init", "-q", "-b", "main");
  git(here, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "add", ".");
  git(here, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "first");
  git(here, "worktree", "add", "-q", "-b", "branch", mac.at("here", "dev", ...worktree));
  return git(mac.at("here", "dev", ...worktree), "rev-parse", "--short", "HEAD");
}

test("remote.sh runs a worktree of a repo, with git working in the remote's copy, and brings the worktree's logs back", (t) => {
  const mac = macs(t);
  const commit = gitRepoWithWorktree(mac, "project", ["project", ".worktrees", "branch"]);
  mac.write(mac.at("here", "dev", "project", ".worktrees", "branch", "file.txt"), "worktree");
  const ran = run(mac, "project/.worktrees/branch", "sh", "-c",
    "cat file.txt > ran.txt; git rev-parse --short HEAD > commit.txt; git status --porcelain -- file.txt > status.txt; "
    + "mkdir -p tests/live/logs; echo log > tests/live/logs/run.log");
  assert.equal(ran.status, 0, ran.stderr);
  const there = mac.at("there", "dev", "project", ".worktrees", "branch");
  // The stand-in remote shares this disk, where this Mac's path would resolve too, so the
  // remote's .git must name the remote's copy.
  assert.equal(read(path.join(there, ".git")), `gitdir: ${mac.at("there", "dev", "project", ".git", "worktrees", "branch")}\n`);
  assert.equal(read(path.join(there, "ran.txt")), "worktree");
  assert.equal(read(path.join(there, "commit.txt")), `${commit}\n`);
  assert.equal(read(path.join(there, "status.txt")), " M file.txt\n", "the uncommitted change is seen there");
  assert.equal(read(mac.at("here", "dev", "project", ".worktrees", "branch", "tests", "live", "logs", "run.log")), "log\n");
  assert.ok(!fs.existsSync(path.join(there, "tests", "live", "logs", "run.log")), "moved, not copied");
  // This Mac's worktree still names its git folder by this Mac's path.
  assert.match(read(mac.at("here", "dev", "project", ".worktrees", "branch", ".git")), new RegExp(`gitdir: ${mac.at("here")}`));
});

test("remote.sh runs a worktree beside the clone, its repo's .git copied with it", (t) => {
  const mac = macs(t);
  const commit = gitRepoWithWorktree(mac, "project", ["project-branch"]);
  const ran = run(mac, "project-branch", "sh", "-c", "git rev-parse --short HEAD > commit.txt");
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(read(mac.at("there", "dev", "project-branch", "commit.txt")), `${commit}\n`);
  assert.equal(read(mac.at("there", "dev", "project-branch", ".git")), `gitdir: ${mac.at("there", "dev", "project", ".git", "worktrees", "project-branch")}\n`);
});

test("remote.sh's sync of a repo leaves the logs of a worktree inside it on the remote", (t) => {
  const mac = macs(t);
  mac.repo("project");
  const log = mac.at("there", "dev", "project", ".worktrees", "branch", "tests", "live", "logs", "run.log");
  mac.write(log, "log there");
  const ran = run(mac, "project", "true");
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(read(log), "log there");
});

test("remote.sh refuses a worktree whose repo isn't beside the clone, and touches nothing on the remote", (t) => {
  const mac = macs(t);
  gitRepoWithWorktree(mac, "project", ["project", ".worktrees", "branch"]);
  fs.renameSync(mac.at("here", "dev", "project"), mac.at("here", "elsewhere"));
  fs.mkdirSync(mac.at("here", "dev", "lone"));
  fs.writeFileSync(mac.at("here", "dev", "lone", ".git"), `gitdir: ${mac.at("here", "elsewhere", ".git", "worktrees", "branch")}\n`);
  const ran = run(mac, "lone", "touch", "ran.txt");
  assert.equal(ran.status, 2, ran.stderr);
  assert.match(ran.stderr, /^remote\.sh: .*is a worktree whose repo isn't a git repo in/);
  assert.deepEqual(fs.readdirSync(mac.at("there")), []);
});

test("remote.sh brings the remote's finished captures back to this Mac's captures folder, leaving unfinished ones and names already here", (t) => {
  const mac = macs(t);
  mac.write(path.join(mac.thereCaptures, "still.png"), "still there");
  mac.write(path.join(mac.thereCaptures, "video.mov"), "video there");
  mac.write(path.join(mac.thereCaptures, ".unfinished", "recording.mov"), "recording there");
  mac.write(path.join(mac.thereCaptures, "same.png"), "same there");
  mac.write(path.join(mac.hereCaptures, "same.png"), "same here");
  const ran = run(mac, "ableton-live-test-harness", "true");
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(read(path.join(mac.hereCaptures, "still.png")), "still there");
  assert.equal(read(path.join(mac.hereCaptures, "video.mov")), "video there");
  assert.match(ran.stderr, new RegExp(`brought back ${path.join(mac.hereCaptures, "still.png")}`));
  assert.ok(!fs.existsSync(path.join(mac.thereCaptures, "still.png")), "moved, not copied");
  // Unfinished: left there, and nothing of it here.
  assert.equal(read(path.join(mac.thereCaptures, ".unfinished", "recording.mov")), "recording there");
  assert.ok(!fs.existsSync(path.join(mac.hereCaptures, "recording.mov")));
  assert.ok(!fs.existsSync(path.join(mac.hereCaptures, ".unfinished")));
  // A name this Mac has: neither copy changes, and remote.sh says so.
  assert.equal(read(path.join(mac.hereCaptures, "same.png")), "same here");
  assert.equal(read(path.join(mac.thereCaptures, "same.png")), "same there");
  assert.match(ran.stderr, /same\.png on stand-in is also here; left there/);
});

test("remote.sh with no captures on the remote brings nothing back and keeps the command's status", (t) => {
  const mac = macs(t);
  const ran = run(mac, "ableton-live-test-harness", "sh", "-c", "exit 4");
  assert.equal(ran.status, 4, ran.stderr);
  assert.doesNotMatch(ran.stderr, /brought back|could not/);
});

test("remote.sh that can't list the remote's captures says so, leaves them there, and keeps the command's status and logs", (t) => {
  const mac = macs(t);
  mac.write(path.join(mac.thereCaptures, "still.png"), "still there");
  const ran = mac.runWith({ SSH_FAILS: "captures.js finished" }, "ableton-live-test-harness",
    "sh", "-c", "mkdir -p tests/live/logs; echo log > tests/live/logs/run.log; exit 5");
  assert.equal(ran.status, 5, ran.stderr);
  assert.match(ran.stderr, /could not list the remote's captures/);
  assert.equal(read(path.join(mac.thereCaptures, "still.png")), "still there");
  assert.ok(!fs.existsSync(path.join(mac.hereCaptures, "still.png")));
  assert.equal(read(mac.at("here", "dev", "ableton-live-test-harness", "tests", "live", "logs", "run.log")), "log\n");
});

test("remote.sh whose rsync of the captures fails says so, deletes nothing on the remote, and keeps the command's status", (t) => {
  const mac = macs(t);
  mac.write(path.join(mac.thereCaptures, "still.png"), "still there");
  const ran = mac.runWith({ RSYNC_FAILS: "--files-from" }, "ableton-live-test-harness", "sh", "-c", "exit 6");
  assert.equal(ran.status, 6, ran.stderr);
  assert.match(ran.stderr, /could not bring the remote's captures back/);
  assert.doesNotMatch(ran.stderr, /brought back/);
  assert.equal(read(path.join(mac.thereCaptures, "still.png")), "still there");
});

test("remote.sh names each capture it brought back when it couldn't bring back all of them, and leaves the rest there", (t) => {
  const mac = macs(t);
  mac.write(path.join(mac.thereCaptures, "moved.png"), "moved");
  const locked = path.join(mac.thereCaptures, "locked.png");
  mac.write(locked, "locked");
  // A file rsync can't read fails it, after it has copied the others here (openrsync then
  // leaves them on the remote too).
  fs.chmodSync(locked, 0o000);
  const ran = run(mac, "ableton-live-test-harness", "true");
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(read(path.join(mac.hereCaptures, "moved.png")), "moved");
  assert.match(ran.stderr, new RegExp(`brought back ${path.join(mac.hereCaptures, "moved.png")}`));
  assert.match(ran.stderr, /could not bring the remote's captures back from stand-in, or not all of them/);
  assert.ok(fs.existsSync(locked), "left there");
  assert.ok(!fs.existsSync(path.join(mac.hereCaptures, "locked.png")));
});

async function until(what, holds) {
  for (const end = Date.now() + RUN_MS; !holds(); await new Promise((resolve) => setTimeout(resolve, 20))) {
    assert.ok(Date.now() < end, `timed out waiting until ${what}`);
  }
}

// A run whose command has started on the remote and goes on until finish() is called, then
// copies file.txt to ran.txt in the repo there.
async function runningCheck(t, mac, repo) {
  const started = mac.at("there", "started");
  const finish = () => mac.write(mac.at("there", "finish"), "");
  t.after(finish);
  const { child, ended } = mac.startWith({}, repo, "sh", "-c",
    `touch '${started}'; while [ ! -e '${mac.at("there", "finish")}' ]; do sleep 0.05; done; cat file.txt > ran.txt`);
  await until("the command runs", () => fs.existsSync(started));
  return { child, ended, finish };
}

test("remote.sh gives the command its PATH when the remote's .zshenv sets another", (t) => {
  const mac = macs(t);
  mac.write(mac.at("there", ".zshenv"), "export PATH=/usr/bin:/bin\n");
  const tool = mac.at("there", ".local", "bin", "tool-of-the-remote");
  mac.write(tool, "#!/bin/sh\nexit 7\n");
  fs.chmodSync(tool, 0o755);
  const ran = run(mac, "ableton-live-test-harness", "tool-of-the-remote");
  assert.equal(ran.status, 7, ran.stderr);
});

test("remote.sh finds a command that the remote's .zshenv defines as a function or an alias", (t) => {
  const mac = macs(t);
  mac.write(mac.at("there", ".zshenv"), "a-function() { return 8 }\nalias an-alias='sh -c \"exit 9\"'\n");
  for (const [command, status] of [["a-function", 8], ["an-alias", 9]]) {
    const ran = run(mac, "ableton-live-test-harness", command);
    assert.equal(ran.status, status, `${command}: ${ran.stderr}`);
  }
});

test("remote.sh run while another run's command goes on copies and runs nothing, names that run, and runs once it has ended", async (t) => {
  const mac = macs(t);
  mac.repo("project");
  mac.repo("other");
  const file = ["dev", "project", "file.txt"];
  mac.write(mac.at("here", ...file), "first");
  const check = await runningCheck(t, mac, "project");
  mac.write(mac.at("here", ...file), "second");
  // Another repo's run too, as it copies the harness, which the first one's command uses.
  for (const repo of ["project", "other"]) {
    const second = run(mac, repo, "touch", "second.txt");
    assert.equal(second.status, 75, `${repo}: ${second.stderr}`);
    assert.match(second.stderr, new RegExp(`^remote\\.sh: another run has stand-in: project: sh -c .*\\(process ${check.child.pid} on .+, since \\d{4}-`), repo);
    assert.equal(read(mac.at("there", ...file)), "first", repo);
    assert.ok(!fs.existsSync(mac.at("there", "dev", repo, "second.txt")), repo);
  }
  check.finish();
  const first = await check.ended;
  assert.equal(first.status, 0, first.stderr);
  assert.equal(read(mac.at("there", "dev", "project", "ran.txt")), "first");
  const third = run(mac, "project", "true");
  assert.equal(third.status, 0, third.stderr);
  assert.equal(read(mac.at("there", ...file)), "second");
});

test("remote.sh killed while its command goes on keeps other runs out until the command ends, and not after", async (t) => {
  const mac = macs(t);
  mac.repo("project");
  mac.write(mac.at("here", "dev", "project", "file.txt"), "here");
  const check = await runningCheck(t, mac, "project");
  check.child.kill("SIGKILL");
  await check.ended;
  await until("the killed run's own lock is free", () => mac.free("run.lock"));
  const second = run(mac, "project", "true");
  assert.equal(second.status, 75, second.stderr);
  assert.match(second.stderr, /^remote\.sh: another run has stand-in: project: sh -c /);
  check.finish();
  await until("the command's lock is free", () => mac.free("command.lock"));
  assert.equal(read(mac.at("there", "dev", "project", "ran.txt")), "here");
  const third = run(mac, "project", "true");
  assert.equal(third.status, 0, third.stderr);
});

test("remote.sh killed while its command's ssh connects doesn't run the command once another run has begun", async (t) => {
  const mac = macs(t);
  mac.repo("project");
  // Two runs, each stopped just before its command by a login that waits.
  const connecting = async (name) => {
    const login = mac.at(`login-${name}`);
    t.after(() => mac.write(login, ""));
    const started = mac.startWith({ LOGIN: login }, "project", "touch", mac.at("there", name));
    await until(`the ${name} run's command connects`, () => fs.existsSync(`${login}.waiting`));
    return { ...started, connect: () => mac.write(login, "") };
  };
  const first = await connecting("first");
  first.child.kill("SIGKILL");
  await until("the first run's lock is free", () => mac.free("run.lock"));
  const second = await connecting("second");
  first.connect();
  assert.match((await first.closed).stderr, /another run has begun since; the command was not run/);
  assert.ok(!fs.existsSync(mac.at("there", "first")), "the first command");
  second.connect();
  const ended = await second.ended;
  assert.equal(ended.status, 0, ended.stderr);
  assert.ok(fs.existsSync(mac.at("there", "second")), "the second command");
});

test("remote.sh kept out by a stopped run's command that never ends says how to end it, and runs once that is done", async (t) => {
  const mac = macs(t);
  mac.repo("project");
  const started = mac.at("there", "started");
  // Two lines, as the refusal names the whole command in one.
  const endless = mac.startWith({}, "project", "sh", "-c", `touch '${started}'\nwhile :; do sleep 0.05; done`);
  const end = () => { try { process.kill(-endless.child.pid); } catch { /* ended */ } };
  t.after(end);
  await until("the command runs", () => fs.existsSync(started));
  assert.doesNotMatch(run(mac, "project", "true").stderr, /end it with/, "while its remote.sh goes on");
  endless.child.kill("SIGKILL");
  await until("the killed run's own lock is free", () => mac.free("run.lock"));
  const refused = run(mac, "project", "true");
  assert.equal(refused.status, 75, refused.stderr);
  const [, group] = refused.stderr.match(/end it with: ssh stand-in kill -TERM -- -(\d+)\n/) || [];
  assert.equal(Number(group), endless.child.pid, refused.stderr);
  assert.match(refused.stderr, /^remote\.sh: another run has stand-in: project: sh -c .*done.* \(process \d+ on /);
  end();
  await until("the command's lock is free", () => mac.free("command.lock"));
  const next = run(mac, "project", "true");
  assert.equal(next.status, 0, next.stderr);
});

test("remote.sh isn't kept out by a process an earlier run's command left behind", (t) => {
  const mac = macs(t);
  mac.repo("project");
  const first = run(mac, "project", "sh", "-c", "sleep 60 > /dev/null 2>&1 < /dev/null & echo $! > ~/left-behind");
  assert.equal(first.status, 0, first.stderr);
  const leftBehind = Number(read(mac.at("there", "left-behind")));
  t.after(() => process.kill(leftBehind));
  const second = run(mac, "project", "true");
  assert.equal(second.status, 0, second.stderr);
  process.kill(leftBehind, 0);
});

test("remote.sh that can't reach the remote exits with ssh's status, and copies and runs nothing", (t) => {
  const mac = macs(t);
  mac.repo("project");
  const ran = mac.runWith({ SSH_FAILS: "run.lock" }, "project", "touch", "ran.txt");
  assert.equal(ran.status, 255, ran.stderr);
  assert.match(ran.stderr, /^Connection closed by stand-in/);
  assert.deepEqual(fs.readdirSync(mac.at("there")), []);
});

// A run with --wait of "project" that writes `name` at the end of the remote's file "order", once
// it waits for another run; `env` is added to its environment.
async function waiting(mac, name, env = {}) {
  const started = mac.startWith(env, "--wait", "project", "sh", "-c", `echo ${name} >> '${mac.at("there", "order")}'`);
  await until(`${name} waits`, () => /waiting for another run on stand-in/.test(started.said()));
  return started;
}
// How many runs wait for run.lock on the remote. lsof doesn't list a lockf that waits.
const queued = (mac) => spawnSync("ps", ["-axww", "-o", "args="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout.split("\n")
  .filter((args) => args.startsWith("lockf -k -s run.lock ") && args.includes(path.basename(mac.at()))).length;

test("remote.sh --wait with the remote free runs at once and says nothing of a wait", (t) => {
  const mac = macs(t);
  mac.repo("project");
  const ran = run(mac, "--wait", "project", "sh", "-c", "exit 7");
  assert.equal(ran.status, 7, ran.stderr);
  assert.doesNotMatch(ran.stderr, /waiting/);
});

test("remote.sh --wait names the run in its way, waits for it, and runs in the order asked, copying when its turn comes", async (t) => {
  const mac = macs(t);
  mac.repo("project");
  const file = ["dev", "project", "file.txt"];
  mac.write(mac.at("here", ...file), "first");
  const check = await runningCheck(t, mac, "project");
  const runs = [];
  for (const name of ["one", "two", "three"]) {
    runs.push(await waiting(mac, name));
    await until(`${name} is in the queue`, () => queued(mac) === runs.length);
  }
  assert.match(runs[0].said(), new RegExp(`^remote\\.sh: \\d{4}-.* waiting for another run on stand-in to end: project: sh -c .*\\(process ${check.child.pid} on `));
  mac.write(mac.at("here", ...file), "second");
  assert.equal(run(mac, "project", "true").status, 75, "without --wait it is still refused");
  assert.equal(read(mac.at("there", ...file)), "first");
  check.finish();
  for (const { ended } of runs) {
    const { status, stderr } = await ended;
    assert.equal(status, 0, stderr);
    assert.match(stderr, /it has ended; copying and running now/);
  }
  assert.equal(read(mac.at("there", "order")), "one\ntwo\nthree\n");
  assert.equal(read(mac.at("there", ...file)), "second");
});

test("remote.sh --wait says again what it waits for, naming the run that has the remote by then", async (t) => {
  const mac = macs(t);
  mac.set("note_every", 1);
  mac.repo("project");
  const check = await runningCheck(t, mac, "project");
  const next = await waiting(mac, "next");
  await until("it says so again", () => /still waiting after 0 min for stand-in: project: sh -c .*finish/.test(next.said()));
  check.finish();
  assert.equal((await next.ended).status, 0);
});

test("remote.sh --wait killed while it waits runs nothing and keeps no other run out", async (t) => {
  const mac = macs(t);
  mac.repo("project");
  const check = await runningCheck(t, mac, "project");
  const gone = await waiting(mac, "gone");
  const stays = await waiting(mac, "stays");
  gone.child.kill("SIGKILL");
  await gone.ended;
  check.finish();
  assert.equal((await stays.ended).status, 0, stays.said());
  assert.equal(read(mac.at("there", "order")), "stays\n");
  assert.ok(mac.free("run.lock"));
});

test("remote.sh --wait that doesn't answer when its turn comes loses it to the next run, and copies and runs nothing once it goes on", async (t) => {
  const mac = macs(t);
  mac.set("answer_within", 1);
  mac.repo("project");
  const check = await runningCheck(t, mac, "project");
  const asleep = await waiting(mac, "asleep");
  await until("it is in the queue", () => queued(mac) === 1);
  const stays = await waiting(mac, "stays");
  asleep.child.kill("SIGSTOP");
  t.after(() => asleep.child.kill("SIGKILL"));
  check.finish();
  assert.equal((await stays.ended).status, 0, stays.said());
  asleep.child.kill("SIGCONT");
  const { status, stderr } = await asleep.ended;
  assert.equal(status, 75, stderr);
  assert.match(stderr, /didn't take its turn on stand-in within 1 s, and lost it; nothing was copied or run/);
  assert.equal(read(mac.at("there", "order")), "stays\n");
});

test("remote.sh --wait waits for a stopped run's command too, says how to end it, and runs once it has ended", async (t) => {
  const mac = macs(t);
  mac.repo("project");
  const check = await runningCheck(t, mac, "project");
  check.child.kill("SIGKILL");
  await check.ended;
  await until("the killed run's own lock is free", () => mac.free("run.lock"));
  const next = await waiting(mac, "next");
  await until("it says how to end it", () => /end it with: ssh stand-in kill -TERM -- -\d+\n/.test(next.said()));
  assert.ok(!fs.existsSync(mac.at("there", "order")));
  // One behind it waits for the one that waits.
  const last = await waiting(mac, "last");
  check.finish();
  for (const { ended } of [next, last]) assert.equal((await ended).status, 0);
  assert.equal(read(mac.at("there", "order")), "next\nlast\n");
});

test("remote.sh --wait whose connection fails exits with ssh's status, and runs nothing", (t) => {
  const mac = macs(t);
  mac.repo("project");
  const ran = mac.runWith({ SSH_FAILS: "run.lock" }, "--wait", "project", "true");
  assert.equal(ran.status, 255, ran.stderr);
  assert.deepEqual(fs.readdirSync(mac.at("there")), []);
});
