# Backlog

The items here are open work, not scheduled. An item leaves this list when it is done or
dropped.

- **A runner for checks of audio.** `harness/device-checks.js` tests MIDI devices only. Each project
  whose output is audio or a control signal writes its own loop that loads the device, runs the
  cases, and prints `PASS` or `FAIL`. Projects that compare Live's recording with an offline render
  are the first users. Build it when a project needs one.
- **VST3 plug-ins.** `harness/plugin.js` handles Audio Unit effects only and refuses VST3, because
  reading a VST3 plug-in's parameter IDs needs a VST3 host.
- **The circular require between `harness/settings.js` and `harness/log.js`.** `harness/log.js` requires
  `harness/settings.js` for the preferences folder, so `sampleRate` in `harness/settings.js` requires
  `harness/log.js` inside the function. Move one side so both can require at the top.
- **A lock for `harness/remote.sh`.** Two runs at once can replace files under a running check. The
  rule in `harness/README.md` on who holds the remote's Live is the only guard.
- **`harness/checks/plugin-record.js` leaves the plug-in's track armed.** With `-EnableArmOnSelection` in
  Options.txt, `harness/doctor.js` reports no armed tracks before the check and track 0 armed after
  it. Which step arms it isn't known. The `restore()` that `signalTracks()` in `harness/audio.js` returns
  is the place to disarm what it leaves.
- **A check on a set with a group track.** No harness check runs on one, and the harness
  can't make one, so what `harness/doctor.js` and `recordArrangement()` read from a group track
  (`arm`, `playing_slot_index`) is untested. AbletonOSC answers nil for a property that doesn't apply, but that is
  proven only for `fold_state` on a MIDI track. Add a fixture set holding a group track, saved
  from Live as `harness/sets/empty.als` was, and a check that runs both on it.
- **A selection setter that checks.** `/live/view/set/selected_track` can leave the selection
  unchanged with no error (`harness/live-notes.md`), and `send` waits for nothing. Add a
  `selectTrack()` to `harness/live.js` that sets the track, reads `/live/view/get/selected_track` back and
  throws on a mismatch.
- **A `--build <file>` flag for `harness/device-checks.js`.** A project can name the build to load
  only in code, through the `build` option of `main()`. The command line takes just `--keep` and
  `--tempo`. Add `--build <file>`, a file name in the project's builds folder used instead of the
  newest dated build, so any check on `harness/device-checks.js` can run a scratch or other
  non-dated build with no code of its own, the way `--keep` and `--tempo` work. One project already
  added such a flag to its own check runner, which doesn't use `harness/device-checks.js`.
- **A wait after a drag after a click's release, before the helper ends.** `clickDrag` in
  `harness/device-ui.swift` (ADR-0022) posts the click's release with no wait after it. Stop, an
  ending signal, or a window over the drag's point right after the release ends the helper within
  milliseconds, and a mouse event posted as the last thing a program does is lost
  (`harness/live-notes.md`), so the button may be left held. The timed double-click waits 100 ms
  in that case (`afterFirstRelease`). Give `clickDrag` the same wait, and add a `pointer-guards.js`
  case where Stop comes at the pointer move after the click.
- **Where a drag on a plug-in's editor spends its time.** A drag through the harness on a
  plug-in's editor took about 2 s (Live 13.0b30, macOS 26, Intel Mac), and which step takes it
  isn't known. Time the steps, then record the cause in `harness/live-notes.md` or shorten it.
