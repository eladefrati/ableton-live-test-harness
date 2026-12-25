---
title: "ADR-0008: Reach a plug-in's own window"
status: Accepted; extended by ADR-0013, ADR-0024, ADR-0025 and ADR-0026
date: 2026-11-13
---

# ADR-0008: Reach a plug-in's own window

**Status:** Accepted. Extended by ADR-0013, ADR-0024, ADR-0025 and ADR-0026. Extends ADR-0004 and ADR-0007 to the window a plug-in opens its editor in.

## Context

A plug-in's editor opens in a window of its own, not in Live's device view. To prove an editor in
Live, a check has to open that window, capture it, and click inside it. The harness reached only
Live's main window. The plug-in's window floats above it (window layer 3), and Live hides it
while Live is in the background or the display sleeps. Nothing opened it but a person clicking
the button on the device's title bar. ADR-0004 clicks only once Live's Info View names the
control under the pointer. A plug-in's window has no Info View, and a plug-in's controls need
not expose their names to Accessibility. A JUCE slider is exposed without its label, and a
custom component is not exposed at all.

## Decision

1. **Open and close it through Accessibility.** Live exposes each device in Device Detail with a
   "Show/Hide Plug-In Window" checkbox. With the device selected over OSC, the harness presses it
   with an Accessibility action, only when its value is not already the state wanted. No pointer
   moves. Exactly one device of that name must be shown, or the harness refuses.
2. **Find it by its title,** `<device>/<track>`, as exactly one of Live's windows. The editor is
   all of the window below Live's title bar. The title bar's height is twice the distance from
   the window's top to the middle of its close button, both read through Accessibility, and a
   window that shows no such button is refused. The editor is not taken from the Accessibility
   groups in the window: many plug-ins show none, and in others a group is only part of the
   editor (`harness/live-notes.md`). A size and points measured from such a group are refused
   for their size, and are measured again.
3. **Wake the display and bring Live to the front** before capturing or clicking, since the
   window is on screen only then. After a capture, the app that was in front before comes back
   to the front.
4. **Click at points measured in the editor,** in points from its top left, given with the
   editor's size. With no Info View, the guarantee is containment. A click goes out only if the
   screen is unlocked, the editor is the size given, the point is inside it, and the plug-in's
   window is the topmost window at the point (ADR-0004's check, over every layer). ADR-0006's
   asking applies as to any click.
5. **Evidence still comes from Live** (ADR-0004 decision 5): the parameter the click should move,
   read over OSC.

## Consequences

- Containment is weaker than the Info View check. A point that has moved within an editor of
  the same size clicks another control of the plug-in under test, never anything outside it.
  The check's evidence shows the miss, and the points are then measured again.
- A plug-in whose editor's size changes (a resizable editor, another scale) is refused until the
  check gives the new size and points.
- Opening relies on Live's Accessibility labels (Live 12.4). A Live that renames the checkbox is
  refused, not guessed at.
