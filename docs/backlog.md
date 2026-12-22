# Backlog

The items here are open work, not scheduled. An item leaves this list when it is done or
dropped.

- **A runner for checks of audio.** `harness/device-checks.js` tests MIDI devices only. Each project
  whose output is audio or a control signal writes its own loop that loads the device, runs the
  cases, and prints `PASS` or `FAIL`. Projects that compare Live's recording with an offline render
  are the first users. Build it when a project needs one.
- **VST3 plug-ins.** `harness/plugin.js` handles Audio Unit effects only and refuses VST3, because
  reading a VST3 plug-in's parameter IDs needs a VST3 host.
- **A check on a set with a group track.** No harness check runs on one, and the harness
  can't make one, so what `harness/doctor.js` and `recordArrangement()` read from a group track
  (`arm`, `playing_slot_index`) is untested. AbletonOSC answers nil for a property that doesn't apply, but that is
  proven only for `fold_state` on a MIDI track. Add a fixture set holding a group track, saved
  from Live as `harness/sets/empty.als` was, and a check that runs both on it.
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
- **A copy by `harness/remote.sh` that outlives its lock.** The lock is held by an `ssh` session of
  its own. If only that session ends while the run is still copying, another run can start, and the
  first one's copy can replace files under it. The first run's command doesn't start then, as it
  checks that its run still holds the lock. Found by reading, not reproduced. Have each copy hold
  the lock itself on the remote, or stop the run once that session has ended.
