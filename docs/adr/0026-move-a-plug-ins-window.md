---
title: "ADR-0026: Move a plug-in's window"
status: Accepted
date: 2026-12-16
---

# ADR-0026: Move a plug-in's window

**Status:** Accepted. Extends ADR-0008 with moving a plug-in's window, for the file drag of
ADR-0025.

## Context

Live opens a plug-in's window at a place of its own, over its main window. On an Intel Mac
with Live 13.0b30 that was 40 points from the screen's left, and the Session view's slots
start 320 points from it, so an editor wider than about 280 points covers the first tracks'
slots (`harness/live-notes.md`). A file drag (ADR-0025) refuses a slot under the plug-in's
window, since the drop would land in the editor. A check of a wide editor then has no slot to
drop on unless it can put the window elsewhere. The harness had no way to, and a check that
moves it with a script of its own, through System Events, works around the harness's guards.

## Decision

1. **`editor.moveTo({ x, y })` puts the window's top left at `x`, `y`,** whole points from
   the screen's top left, as `liveMainWindow` and `liveWindows` give places. It resolves with
   where the window and its editor then are, as the window is found for a press.
2. **Through Accessibility, with no pointer.** The helper sets the window's position, as
   opening it presses its button (ADR-0008 decision 1). Nothing is clicked, so it asks
   nothing of the person at the Mac (ADR-0006). It brings Live to the front first, since the
   window is on screen only then, so after Stop it throws, as a stopped run brings Live
   forward no more (ADR-0012). Stop while it waits for the window throws too, and the helper
   looks for Stop again just before the move: a stopped run moves nothing.
3. **Refused unless the window fits on screen there.** Each of its corners at the new place
   must be on a display. The helper then waits up to 1 s for the window to be at that place.
   A window that ends anywhere else, as macOS keeps a window below the menu bar, throws, saying
   where it is.

## Consequences

- Where to move the window is the check's choice. `liveMainWindow` gives Live's main window,
  and the slots of the tracks a check makes are left of a window moved to its right edge.
- Whether Live opens the window at the new place the next time was not checked. A check that
  needs a place moves the window every time.
- `harness/checks/editor-guards.js` moves AUDelay's window this way for its file drag cases,
  and back after them.
