---
title: "ADR-0016: Record video of Live with a ScreenCaptureKit helper"
status: Accepted
date: 2026-11-14
---

# ADR-0016: Record video of Live with a ScreenCaptureKit helper

**Status:** Accepted.

## Context

The harness captured stills only (`screencapture -l`). Proof of something that changes over
time, a control that moves or a label that changes, came as bursts of stills. Each was a
folder of pictures, with the moment of the change between two of them or missed. One video
shows it. Video recording is for any project's checks, as stills are, not a part of
harness-computer-use.

A check starts a recording, acts, and stops it, so it must know when the recording has started.
A run that fails or is killed must still leave the video of what happened up to then. The
harness runs checks on a second Mac over ssh, with no new permissions or installs there.

A still or a video is proof shown once to the person who asked for it, not part of a
project. Kept in a project's repo, it needs a folder and a `.gitignore` line in every project,
and it marks every run log as made with uncommitted changes.

## Decision

1. **A Swift helper records with ScreenCaptureKit** (`harness/video.swift`, built with `swiftc`
   like the harness's other helpers) and writes the file itself, with `AVAssetWriter`: H.264 in
   a `.mov`, at most 30 frames a second, the pointer included, in movie fragments, so that the
   file of a killed recorder can be read. It says when the file has
   started. It stops on SIGINT, SIGTERM, or SIGHUP, after a length of time, or when the
   process that started it ends. When that process's stderr is a pipe or a socket, the helper
   also stops when nothing reads that stderr any more, as when the ssh session of a run on the
   remote ends. It finishes the file each time it stops. It runs in a session of its own, so
   Ctrl-C on a run reaches the run, which stops it. A recording around a command ends after
   the command, not at Ctrl-C. The command runs in a session of its own too. Each signal the
   run gets reaches the command's whole process group once, and what the command leaves in
   its group is ended as the command ends.
2. **Live's main window by default,** or another of Live's windows by its id, recorded alone as
   `screencapture -l` captures it, behind other windows and without harness-computer-use's
   border and pill. **The whole main display on request,** for what the window leaves out:
   the menus, dialogs, and other windows that open over it, each a window of its own, and also
   the border, the pill, and other apps.
   The window is recorded through its display, by a filter that shows it alone, and the recorder
   stops the stream itself. A stream of the window ends with it, and macOS is then never told
   that the capture has stopped, which makes every later capture on that Mac slower.
   **The recording deals with where the window is, and its result says what was done.** Nothing
   but the window's closing ends it early, and one window is refused: one that no display shows
   any of and that can't be moved onto one, since there is nothing to record.
   - A window partly off its display is moved fully onto it before the recording starts, and one
     too big for it is made to fit. It is put back where it was afterwards, if it is still where
     the recorder put it, by the last of its recordings to end. One that can't be made smaller is recorded as far as the display
     shows it.
   - A window that moves is followed, by changing the part of the display that is recorded, and
     brought back onto the display if it leaves it. One that changes size is scaled whole into
     the video, whose size can't change, with black beside it.
   - A window that is hidden or minimised is brought back, which can bring Live to the front, at
     most 3 times in a recording, since a person or a check may want another app there.
   - A picture taken while the window is hidden, or not where the recorder has it, is left out,
     and the video stays on the last good one, written again each 0.5 s. A fragment is finished
     only as pictures come, and a killed recorder would lose the time since.
3. **The display is woken before a recording, after the helper is built, and kept on during
   it.** A recording made while it sleeps holds its last picture.
4. **macOS 15 or later,** the oldest the helper was written for. An older Mac is refused with
   that reason before anything is built.
5. **An agent checks a video by its frames.** The helper also saves the frame at a given time
   as a PNG, so an agent that can't watch a video sees what it shows.
6. **Captures given no path go to a folder of the harness's own in the system temp folder,**
   `ableton-harness-captures` (`harness/captures.js`). The folder is apart from the harness's
   temp folder, which a relaunch empties. The rule applies to stills too. A path the caller
   gives is used as given, and nothing deletes it, unless it is in that folder. macOS doesn't
   clear unused files from the temp folder within days. On macOS 26 its clean-up is set to 3
   days, and files older than that by both their times were still there after its daily runs.
   So each capture saved there deletes, once it is saved, the captures there older than 7 days.
   A capture is written in a hidden folder there and moved out once it is finished. A video is
   moved out by its helper. So `remote.sh` brings back the remote's finished captures to this
   Mac's folder, overwriting nothing, and leaves one still being written.

## Alternatives considered

- **A stream of the window itself.** It follows a window that moves. macOS isn't told of its
  stop when the window closes first, and the recorder can't tell it: its stop is refused by then.
- **Refusing a window that is partly off its display, and ending a recording whose window moves,
  changes size, or is hidden.** It leaves the work to whoever records, and loses recordings that a
  stream of the window made.
- **`screencapture -v`.** It is stock and can record one window. It says nothing when it has
  started (about 0.4 s after launch, measured), and it leaves no file at all when it ends by
  SIGTERM or SIGKILL. It cuts the file short silently where the display went to sleep.
  Started with the display asleep, it waited until the display woke and then kept a fraction
  of a second.
- **`SCRecordingOutput`,** macOS's own writer, which the recorder used first. A file written
  through it was whole after the recorder was killed, and it needs no code to write one. A
  change to the stream's configuration ends its recording, so it can't follow a window. Ending
  the recording at each move and joining the pieces would leave a gap at each.
- **A recording command in the click helper (`device-ui.swift`).** Every change to it would
  need the click helper's in-Live gates, for code that moves no pointer.
- **Captures in a project's `tests/live/captures/`,** brought back by `remote.sh` like logs.
  Every project would need the folder kept out of git, and an untracked capture marked each
  run log as made with uncommitted changes.
- **A mark beside a video being recorded, naming its recorder's process,** for `remote.sh`
  to leave it. A process id reused by another process kept a finished video marked. A hidden
  folder needs no process id.
- **`remote.sh` stopping the remote's recordings itself on Ctrl-C or SIGTERM,** from a shell
  trap. zsh ran the trap only once its ssh had ended. A SIGTERM sent to `remote.sh` alone
  doesn't end the ssh. Moving the run's logs and captures then took them from a check still
  writing them. The recorder watching the run's stderr needs neither.

## Consequences

- Tried on an Intel Mac with a 2x display (macOS 26) before it was adopted: a window that moved 3
  times was followed each time, the picture wrong for up to 0.2 s after a move before wrong
  pictures were left out, and a window made wider and then taller was scaled whole. Live's main
  window, minimised or hidden, was back within 1.1 and 2.4 s, and a plug-in's window that Live
  hid within 2.5 s. Each of 9 recordings that started was told as stopped, one of a recorder
  killed with SIGKILL and one of a window that closed included.
- macOS's list of windows gives a window places and sizes that it never has while macOS slides
  between Spaces or brings a minimised one back. A recorder that believed them moved a window
  that had stayed where it was. So Accessibility confirms each new place before it is followed.
- With another app's window in full screen, in a Space of its own, Live's window was brought back
  within 1.3 s. A window across two displays is untried: the Mac had one.
- A recorder that is killed itself loses what came after its last fragment. With one each 0.5 s,
  it lost up to 0.4 s while the picture changed, and up to 1.4 s while it stood still. `SCRecordingOutput` lost none. A run that is killed loses nothing, since
  its recorder finishes the file.
- The bit rate is the harness's choice: 0.12 bits a second for each pixel, and 1 Mbit a second at
  the least. With Live playing, its window took 0.10 MB a second, where `SCRecordingOutput` took
  0.09 to 0.11, and the display 0.10, where it took 0.15 to 0.30. The frames differed by 0.4 of 255
  at the most, on average, and their text read as well. A plug-in's window of 968 x 548 pixels
  took 0.11 MB a second in both. Below the least rate, its picture was visibly blurred.
- A capture left in the captures folder is deleted once a capture is saved there more than 7
  days after it. A capture to keep is moved out of it, or made at a path of the person's from the
  start.
- A helper that is killed itself, rather than its run, leaves a video that can be read, but one it
  was writing in the captures folder stays under its hidden name there until the prune deletes it.
- A plug-in's own window shows only while Live is in front (ADR-0008), so recording it brings
  Live to the front whenever another app takes it, up to the 3 times.
- Moving a window and bringing one back need Accessibility for the terminal app, as the click
  helper does.
- macOS's recording service lets one recorder of each program path record at a time, so a
  recorder that finds another running from its path goes on from a copy of the helper.
- Developer tools are needed on the Mac that records, as for the click helper.
