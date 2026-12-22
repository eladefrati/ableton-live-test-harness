---
title: "ADR-0025: Drag a file out of a plug-in's window onto a clip slot"
status: Accepted
date: 2026-12-16
---

# ADR-0025: Drag a file out of a plug-in's window onto a clip slot

**Status:** Accepted. Extends ADR-0008 with a drag that starts in a plug-in's window and ends
in Live's main window, and ADR-0012 with how such a drag stops.

## Context

A plug-in's editor may offer a file to drag out: a tile that, once dragged, hands a file to the
system's drag session (an `NSDraggingSession`, which JUCE's `performExternalDragDropOfFiles`
starts from the drag event the component is handling). Dropped on an empty clip slot of an
audio track, the file becomes a clip there. A check of such an editor has to make that drag
and read the clip.

A drag of ADR-0013 can't make it. It is one move, bounded to 400 points, and only its press
point is checked, because once the button is down the control has the mouse wherever the
pointer goes. A file drag ends with a drop, so where it ends decides what it does: a drop on
another slot or another app is a change somewhere else. And its end is in Live's main window,
which the plug-in's window floats over, often further than 400 points from the press.

Measured on an Intel Mac, macOS 26.7.3, Live 13.0b30 (`harness/live-notes.md`):

- A session started from the first drag event shows, 30 to 90 ms later, as a window of the
  source's app at the system's dragging layer (500), the size of the screen or larger. It is
  topmost at every point while the session lasts.
- A drag event at the slot and the release there made a clip of the file in that slot, also
  with no drag event over the slot before the release.
- Escape, posted while the button was down, ended the session with no drop about 0.6 s later,
  also with Control, Option and Command held, as harness-computer-use's stop key leaves them
  (ADR-0017), when the key event carried no modifier flags. No Force Quit window opened.
- Live's Accessibility tree names each clip slot of the Session view: an empty slot is
  `in track <track name>, scene <n>`, with ` <scene name>` after `<n>` when the scene has a
  name, and a slot with a clip has the clip's name and state before it. It lists the slots
  scrolled out of view too, with frames outside the slots' group, some over other parts of
  the window. With the Arrangement shown it lists none.

## Decision

1. **A file drag is a gesture of its own.** `editor.dragFile(name, { track, scene })` drags
   from the control `name` of the plug-in's editor and drops on the clip slot of `track` and
   `scene` (indices). `drag` stays as ADR-0013 has it, for controls.
2. **Live names the drop point.** Live must say over OSC that the slot is empty
   (`has_clip`) and that no other track has its track's name, since the slot's title names
   the track only by its name and a namesake's empty slot would take the drop. The slot is
   then the one element of the Session view's slots whose Accessibility title is that of the
   empty slot of the track and scene, read over OSC (their names). Its frame must lie inside the slots' group, so in view, and inside Live's main
   window on screen, and Live's main window must be topmost at its centre. A slot under the
   plug-in's window is refused with an error that says so. The press point passes
   ADR-0008's checks. Both ends are checked before the button goes down. Anything else is
   refused, posting nothing.
3. **The gesture waits for the session.** The button goes down at the control, and 70 ms
   later one drag event moves the pointer 8 points toward the slot. The helper then waits up
   to 1 s for a new window of the source's app at the dragging layer. None means the control
   started no file drag: the button comes up where the pointer is and the drag is refused.
   Then one drag event goes to the slot's centre, more go there every 50 ms for 250 ms, so
   the slot sees the drag before the drop, and Live's main window is checked again to be
   topmost there, the session's window left out. The button comes up there, and the helper
   waits up to 2 s for the session's window to go. The window has gone once no reading has
   listed it for 150 ms, since the window server leaves a session's window out for a moment
   as its image starts to slide back (`harness/live-notes.md`). A Stop or an ending signal
   during that wait ends the helper at once, as after any gesture that had happened
   (ADR-0012).
4. **No bound on the distance.** The end is the slot, checked as in decision 2, not a
   distance. The gesture lasts at most about 3.5 s by the waits above.
5. **Once the session may have started, every way out cancels it.** From the press on, since
   a control may start its session on mouse-down, a Stop, an ending signal or a failure before
   the release posts Escape, with no modifier
   flags, waits up to 2 s for the session's window to go, and then brings the button up. A
   session not yet shown is waited for until 1 s after the press, or until decision 3's 1 s
   is up once the first drag event is posted, since one that starts
   after the button comes up drops the file where the pointer was; with none by then, the
   button comes up as in decision 3. A
   release where the pointer is would drop the file there, and the editor itself may take
   files. Stopped, the helper exits as stopped (ADR-0012), saying that the drag was cancelled
   and nothing dropped. If the session's window is still there after the wait, the button
   comes up all the same, and the error says that the file may have been dropped where the
   pointer was, with `done`. Stop once the release is posted ends the drag as any drag that
   had happened.
6. **Evidence still comes from Live** (ADR-0004 decision 5): the slot's clip, read over OSC
   (`has_clip`, the clip's `file_path` and `length`), polled, since Live reads the file after
   the drop.

## Consequences

- A drop goes to a clip slot of the Session view only. The Arrangement isn't a target, and a
  slot with a clip, a slot scrolled out of view, or Live showing the Arrangement is refused.
  A slot whose track shares its name with another is refused, whether or not the other's
  slot is empty: rename the track first.
- Only a control that starts the session from its own mouse-drag handler, on a drag of a few
  points, is served. A source that starts it only once the pointer has left its window (an
  in-app drag that turns into a file drag) would start none within the wait and be refused;
  that was not tried. A source that starts it on mouse-down is cancelled as decision 5 says;
  its drop was not tried.
- Live opens a plug-in's window over the Session view, so a wide editor covers the first
  tracks' slots, and a check drops on a slot the window leaves clear, or moves the window
  first (ADR-0026).
- The Escape that cancels a drag goes to the session, not to Live. A check after a cancelled
  drag still reads the slot, as for any press.
- `harness/checks/file-drag.js` runs the gesture between two windows of its own, with no Live:
  the drop, the refusals, and the cancel on Stop and on an ending signal.
  `harness/checks/editor-guards.js` runs the editor's refusals in Live. No Mac has a plug-in
  that drags files out by default, so a drop in Live is proven only with a plug-in brought
  for it.
