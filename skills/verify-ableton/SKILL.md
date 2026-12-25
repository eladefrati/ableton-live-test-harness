---
name: verify-ableton
description: "Drive Ableton Live through the AbletonOSC test harness (~/dev/ableton-live-test-harness), for any project that runs in Live (Max for Live devices, MIDI Tools, plug-ins, Live Extensions, and Remote Scripts). Load it before anything in Live: starting or relaunching it, loading a build, adding a builds folder to Places, running a project's checks, pressing a device's controls or clicking in Live (harness-computer-use), capturing Live or a device's panel (screenshots for a manual too), recording a video of Live, or working on the remote Mac. Also load it to prove a change in Live instead of asking the user to test by hand, before calling a Live change fixed."
---

# Verify an Ableton project in Live

The harness drives the user's running Live over OSC (a fork of AbletonOSC, installed as a
Remote Script) and through Live's menus (AppleScript). It loads a project's build onto new
tracks, plays and records, and compares what Live played with what was expected. Read
`~/dev/ableton-live-test-harness/harness/README.md` for the API and `harness/live-notes.md` there for Live's quirks.

The paths here are for a clone at `~/dev/ableton-live-test-harness`. With the harness in
another folder, use that folder in the commands below. `remote.sh` takes the repos from the
folder holding the clone. A
project's checks load the harness by path. By convention they read `LIVE_HARNESS` (the path
of the `harness/` folder) and fall back to that clone's `harness/` folder.

## Coordinate first, because Live is shared

Other agent sessions may be driving Live. Only one client can bind UDP 11001.

- The session holding Live has full control, on this Mac and on the remote: launch, quit, save,
  anything.
- Save and reopen the set when a check needs it, but Save As into a temp folder first, as
  `harness/checks/save-reopen.js` does. Never overwrite the file the set was opened from.
- Agree a slot with another session only when the user says one is working in Live too. If the
  other session has Live, wait. Tell that session when Live is free.
- Before any run in Live, on either machine, ask the user whether Live is free.
- Treat the open set as a test set only if the harness started it or the user says it's
  disposable. In a test set you may change anything, including tempo, transport, and tracks
  other checks didn't create. Otherwise ask first.

## Start and quit Live

Ask the user whether Live is free. Then start each piece of work in Live with a relaunch, on
the harness's empty set, unless `doctor.js` says the open set was made by the harness or the
user calls it disposable. A check changes the set it runs in.

To start Live, or relaunch it, on either machine, run
`node ~/dev/ableton-live-test-harness/harness/relaunch.js` (on the remote through `remote.sh`),
never an `open`, quit, or kill of your own. It discards unsaved changes and recordings. Use
`--suite` only for a task that needs Suite, and `--plugin <name>` after every build for a
plug-in's checks. Live keeps playing the plug-in build it loaded until it relaunches. The last
line `relaunch.js` prints names the component it loaded and when that was built. Check that it
is your build. If `relaunch.js` asks which Live to start, ask the user and set `"app"` in
`harness/local.json`. Its options and the dialogs it answers are in `harness/README.md`. If it stops at a dialog it doesn't know, it prints
the message. Ask the user. If the permission system denies it, don't start Live another way.
Tell the user, who can start Live or allow the command.

When the user asks to quit Live, run `node ~/dev/ableton-live-test-harness/harness/quit.js`
(on the remote through `remote.sh`). It discards unsaved changes and recordings too. It
refuses with "UDP 11001 is in use" while another client runs, also when Live isn't running.
Find out who before going on.

## Doctor

Run this first, and again whenever anything looks wrong. It's read-only:

```sh
node ~/dev/ableton-live-test-harness/harness/doctor.js
```

It first prints the harness's settings (`harness/local.json`). On a `warn` there, ask the user
for the value and set it ("Settings" in `harness/README.md`). It checks that Live is running
(only one at a time), AbletonOSC answers, no Live dialog is open, and no track is armed. It
reports the bit depth Live records at (`info records at 24-bit` or `32-bit float`) and the
sample rate it runs at. It warns when the Remote Script's files changed since Live started,
and when Automation Arm is on. For changed files, run `node ~/dev/ableton-live-test-harness/harness/cli.js reload`. A changed
`manager.py` needs a relaunch. It also names the running Live
app and its version, the tracks, and the open set's file, with a warning when the harness
didn't open that set. On "UDP 11001 is in use", another client is
running. Find out who before going on. On "AbletonOSC does not answer", ask the user to
select it as a Control Surface. On "System Events can't name its app", the terminal app
lacks Accessibility or Automation permission ("What Live needs" in `harness/README.md`). Ask
the user to allow it.

## Drive

A project's in-Live checks live in its repo, in `tests/live/`, with a `README.md` listing
what they cover and what the user still has to check by eye. Run a check from anywhere:

```sh
node ~/dev/<project>/tests/live/<check>.js          # PASS/FAIL per case, exit 1 on failure
node ~/dev/<project>/tests/live/<check>.js --keep   # leave its tracks, to inspect in Live
node ~/dev/<project>/tests/live/<check>.js --tempo 97   # set the song's tempo first (the tempo stays set after the run)
```

Checks on `harness/device-checks.js` take both flags without any code of their own. They also
take `--build <file>`, a file name in the project's builds folder, to run a scratch build in
place of the newest.

For anything else in Live, look for what exists before writing code of your own.
`harness/README.md` has the client (opening a saved set, listening for changes, raw OSC), and
`docs/osc-api.md` has every address AbletonOSC answers (such as selecting a scene).

If the project has no `tests/live/` yet, or the change needs a case it doesn't have,
propose the case first. Once it is agreed, write it following
[writing-checks.md](writing-checks.md).

A check that needs a record bit depth or a sample rate refuses when Live is set otherwise.
Ask the user to set it (**Settings > Record, Warp & Launch > Bit Depth**, **Settings > Audio > In/Out
Sample Rate**) and leave the change to them. Each machine has its own setting.

OSC can't reach the following, so they need the user, a device test hook, or real clicks:

- Stored Only and Visible-not-stored parameters.
- A device's UI text (status lines).
- Anything shown only visually.
- Push.
- Export dialogs.
- Undo step names of changes made in the UI. A change made over OSC is named "Custom Action".

The test hook (`docs/adr/0002-test-hook.md`) lets a development build report its status line
and check results. A project has it only once its own ADR adopts it. To use it:

1. Call `live.openHooks()`.
2. Before the action, take `const since = Date.now()`.
3. After the action, `await live.waitForHook(topic, { track, device, since })`.

`harness/device-ui.js`
(`docs/adr/0004-press-device-controls-with-real-mouse-events.md`)
presses a device's controls with real mouse events, a double-click and a Shift-click too
(ADR-0019), and a double-click at a given gap and offset (ADR-0023), and picks an item from a chooser's menu (ADR-0014). It drags a device's controls
to turn them by whole points, also held still between two moves, and soon after a click on another control (ADR-0013,
ADR-0021, ADR-0022). In a plug-in's own window it right-clicks a control too, and picks a row of the context menu that opens, or holds it open for a time and closes it (ADR-0024). It also drags the file a control of the editor offers onto an empty clip slot of the Session view (ADR-0025), and moves the plug-in's window to clear the slot (ADR-0026).
Dragging is mainly for a plug-in's editor. Live's own devices are set over OSC, and Auto
Filter's knobs turn one of their 126 steps per point up. `device-ui.js` also reads the text a device's
panel shows and captures the panel. It does all of this on the unmodified build. A Max device's
controls come from its build. Any other device's or plug-in's are points measured in Live
(ADR-0007). Auto Filter's knobs are built in. Use it for a control that isn't a parameter,
when the click itself needs proving, or for a picture of a device's panel (`ui.capture`, for
a manual too). Everything else stays on OSC. Don't write a capture or click script of your
own. `device-ui.js` exports what one needs. Take the evidence from Live, not from the press
returning. `harness/README.md` has the API and what it needs.

## Places

Live loads a project's builds from its Places. Add a builds folder with
`node ~/dev/ableton-live-test-harness/harness/add-place.js <folder>`, with Live quit (on
the remote through `remote.sh`, below), never by editing `Library.cfg` by hand. Two entries
with one `Id` make Live reject the whole file. A check that can't find its build says what to
fix. Take a folder added for a run out again with the same command and `--remove`.

## Live's window

Click inside Live only through `harness/device-ui.js`, which clicks only after Live's Info
View names the control, or, in a plug-in's own window, only inside the editor at the size
its points were measured at (ADR-0008). On the click host (`clickHost` in `harness/local.json`) it clicks at
once. On any other machine the run's first press shows the user a dialog and waits up to 2
minutes for Allow (ADR-0006), so tell the user before such a run. From Allow until the run
ends, a purple border around their screen shows the run may take the pointer. Stop on its
pill, or the key the pill shows, takes the mouse back and fails the run at the press under
way, or at its next one (ADR-0012, ADR-0017). That key is Control-Option-Command-Space. The
pill shows none when another run, or a program that claimed it exclusively, holds the key.
These clicks, the asking, and the border are harness-computer-use, and a request by that name
means this section. Bring Live to the front only when a step needs it. Keystrokes through
System Events go to the frontmost app. Before acting on a Live window, list Live's windows
(System Events) so a panel on top isn't missed. For a dialog the Live API can't answer,
capture it ("Captures") and ask the user, naming it.

## Captures

To see Live, or to show the user what it did, capture it: a still for a fixed state, one
video for a change over time, not a burst of stills. Captures work in the background, with
Live behind other windows, and are for any project, not part of harness-computer-use.

Give a capture no path when it is proof, and it goes to the harness's captures folder, whose
path the command prints. Give it a path of the user's when it is to be kept, such as a manual's
screenshot.

- A still: `node ~/dev/ableton-live-test-harness/harness/cli.js capture` takes Live's main
  window. A dialog or panel is a window of its own. `cli.js windows` lists Live's windows
  with their ids, and `cli.js capture --window <id>` takes one. A plug-in's own window (its
  editor) shows only while Live is in front. Open and capture it with `cli.js plugin-window
  <track> <device>`, and press its controls with `openPluginWindow` (`harness/README.md`),
  never by clicking the device's title bar. Never run a `screencapture` of your own.
- A video: record around what changes Live with `cli.js video -- <command>`, such as `-- node
  tests/live/<check>.js`. In a check's code, use `recordVideo`. `cli.js video --seconds <n>`
  records for a length of time, from when it says `recording` on stderr. It records Live's
  main window. `--window <id>` records another of Live's windows. `--screen` records the whole
  display, for what the window leaves out: menus, dialogs, other windows over it, and
  harness-computer-use's pill (`harness/README.md`).
- You can't watch a video. Before calling one proof, save its frames from before and after
  the change with `cli.js video-frame <mov> <seconds>`, look at them, and report the video
  with the times you checked and what each frame shows.

A capture is proof to show once, not part of the project. Give the user its path with "in
Finder, press Cmd+Shift+G and paste this path", or open it for them, and delete it once they
have watched it, unless they say to keep it. In that case, move it to a path of theirs.
Delete the frames you saved only to look at once you have looked. Each capture saved to the
captures folder deletes the captures there older than 7 days.

## Evidence

A check's output is the evidence. It has one PASS/FAIL line per case with matched, missing,
and extra notes, velocity mismatches, and the largest start and duration errors in ms, and the missing and extra notes on a
failure. Report the result in one line and show failures in full. The rest is in the run's
log (see "Run logs"). Where the evidence is on screen, it is a still or a video ("Captures").
A check that never failed proves little. When you add a case, show it failing once on a wrong
expectation. A Live fix is proven when the check that reproduced the bug passes twice, the
second time with a different input, tempo, or transport state. Make no more runs unless one
fails. Where timing matters (steps, swing, note lengths), a pass at one tempo proves little.
Make the second run a different tempo with `--tempo`.
Timing errors under one sample are the recording's resolution (`compare.js` in
`harness/README.md`), not a difference between runs or builds. Report a failure as a finding. Don't
loosen a tolerance or an expectation to make it pass without saying so.

## Run logs

Each run of a check in `tests/live/` saves a file in that repo's `tests/live/logs/`: what ran,
on which commit, everything it printed, and the exit code (none if the run was killed). Read
them to see what was tested before and how it went. `remote.sh` brings the remote's back by
itself.
Commit them:

- A run during a task goes in that task's commit.
- The final check on a branch's last commit gets one log-only commit. The code doesn't change,
  so the check still counts.
- For a run with no task, commit its log or delete it before you finish.

## Cleanup

Checks delete their own tracks in a `finally`, also on failure. After `--keep`, delete them
yourself with `live.deleteTracks([names], from)`. It deletes the recording track before its
source. A track whose MIDI source is deleted can no longer be disarmed. Leave no Live
dialog open (`doctor.js` shows one). Tell a session the user named that Live is free.

## Running on a second Mac

The remote (a second Mac, named as `remote` in `harness/local.json`) has its own Live. Run
any command there from this Mac:

```sh
~/dev/ableton-live-test-harness/harness/remote.sh <repo> <command...>
~/dev/ableton-live-test-harness/harness/remote.sh ableton-live-test-harness node harness/doctor.js
~/dev/ableton-live-test-harness/harness/remote.sh <repo> node tests/live/<check>.js
```

`<repo>` is a folder beside the harness clone, or one level down (`product/repo`), in git or
not, or a git worktree of a repo there (`project/.worktrees/branch`), whose repo's git comes
with it. A folder that holds repos without being one is refused. The
remote has them at the same path under its home. `remote.sh` first copies the working copies of the
harness and `<repo>` to the remote, replacing what's there. Then it runs the command
in `<repo>` there, with `LIVE_HARNESS` set, and its exit status is the command's. Stills,
videos, and frames taken there with no path come back to this Mac's captures folder, and
`remote.sh` names each at its path here. Show the user that path, not the remote's. Ctrl-C
on `remote.sh` doesn't reach the remote. The run there goes on to its end, and its logs and
captures come back after the next run. Until it ends, and while any other run goes on,
`remote.sh` refuses to start one, names the run in its way, and exits with 75 ("When the remote
is taken"). For a stopped run's command it also says how to end it. Do that only for a run of
your own. Put a build you make on the
remote, such as a plug-in's, outside `<repo>`, because the next run replaces `<repo>`. Delete
it when the work is done. The project's builds folder
must be in the remote's Places, a worktree's too (see "Running on a second Mac" in `harness/README.md`).

### When the remote is taken

Try the remote first, without `--wait`. Only when `remote.sh` exits with 75, naming another
run:

- **A check that only plays and measures sound**: ask the user whether Live on this Mac is
  free. If it is, run the check here instead. That is a check that clicks or drags nothing
  (`device-ui.js`) and works no menu of Live's (a save, a map mode), which brings Live to the
  front. A plug-in needs a build for this Mac, loaded with `relaunch.js --plugin <name>`, and
  the builds folder must be in this Mac's Places.
- **Any other check, or if Live here isn't free**: wait for the remote with `--wait`, in the
  background. Runs that wait go in the order they asked. Never make a lock of your own, or
  retry in a loop.

```sh
~/dev/ableton-live-test-harness/harness/remote.sh --wait <repo> <command...>
```

Another session's run can go between two of yours, and relaunch Live. So give what must run
together, such as a relaunch and its check, as one command:

```sh
~/dev/ableton-live-test-harness/harness/remote.sh --wait <repo> sh -c 'node "$LIVE_HARNESS/relaunch.js" && node tests/live/<check>.js'
```

The working copies are copied when the run's turn comes, not when it starts to wait. Don't edit
`<repo>` meanwhile, or wait from a worktree that stays as it is. Stop a wait you no longer need.
