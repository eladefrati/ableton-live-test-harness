---
title: "ADR-0024: Right-click in a plug-in's window and work its context menu"
status: Accepted
date: 2026-11-30
---

# ADR-0024: Right-click in a plug-in's window and work its context menu

**Status:** Accepted. Extends ADR-0008 with a right-click in a plug-in's window, and ADR-0014
with the context menu that a right-click there opens.

## Context

A plug-in's editor may open a native macOS context menu on a right-click: an `NSMenu` shown with
`popUpContextMenu(_:with:for:)` from the editor's right mouse-down. A check of such an editor
needs three things: a right-click at a point in the editor, a row of the menu picked by its
title, and the menu held open for a set time, then closed without picking a row. The plug-in's
window took plain left clicks and one-move drags only (ADR-0008, ADR-0013).

The menu opens as a window of its own over the editor, as a chooser's menu in Live's window does
(ADR-0014), and its rows are not the plug-in's controls, so they have no measured points. Unlike
a chooser's, a capture of the menu's window by its id gives the plug-in's window it opened over,
with the menu drawn in (`harness/live-notes.md`). While the menu is open, AppKit tracks it in a
loop of its own on Live's main thread, and the editor's right-click handler waits for it to
close. Live still answered OSC and Accessibility then, where measured. A menu left open after a
run fails stays open over a shared Live for whoever uses it next.

## Decision

1. **A right-click is a click with the right button.** `editor.press(name, { right: true })`
   posts a right button press and, 70 ms later, its release at the same point, after the checks
   of a click in the editor (ADR-0008 decision 4) and with Stop as for any click (ADR-0012). The
   helper releases the right button, not the left, on every way out that releases a held one. It
   is for the plug-in's window only. A double-click, a Shift-click, a held drag and a drag after a
   click stay refused there (ADR-0019, ADR-0021, ADR-0022, ADR-0023).
2. **A context menu is worked in one call, which closes it whatever fails.** `press` with `right`
   leaves a menu it opens open. `editor.contextMenu(name, item)` right-clicks the control, waits
   up to 2 s for a new window of Live's above layer 0, and picks the one row reading `item`, as
   `choose` does (ADR-0014 decisions 2 and 3). `editor.contextMenu(name, { hold })` waits for the
   menu the same way, keeps it open, and closes it with Escape (decision 4). Whatever fails once
   the right-click was posted, the menu is closed with Escape (ADR-0014 decision 4, and after Stop
   as ADR-0017 says). Stop during the hold ends it at once and closes the menu.
3. **The menu is read from its part of the screen.** Its rows are read from a capture of the
   menu's rectangle of the screen, where it is topmost, not of its window. A capture whose width
   isn't the menu's at a whole number of pixels per point is refused, for a chooser's menu too,
   since a row's place read from it would put the click on another row.
4. **The helper times the hold and posts the Escape.** The hold is whole ms from 1 to 10000: the
   pointer and the button are free meanwhile, so it isn't held to a drag's 2 s (ADR-0021), but
   the editor's handler waits as long, so a hold is bounded. It runs from when the right-click's
   call of the helper has returned: after the release, and after the 100 ms the helper waits
   after any release before it exits. One call of the helper waits to that time, then, if the
   menu is still listed and Live frontmost, posts Escape as a key event and waits up to 2 s for
   the menu to go, as the timed gestures of ADR-0022 and ADR-0023 are one call. A wait in the run
   and an Escape typed through System Events, which takes two osascripts, kept a 2 s hold's menu
   open over 5 s on a busy Mac. `contextMenu` with `hold` resolves with `{ openMs }`, the time
   from that return to the Escape. The menu opened at the right-click's press, so it was open
   longer than `openMs` by the 70 ms to the release, the helper's 100 ms wait and its exit. A
   menu first seen after its time is closed at once, so `openMs` says how long the hold took.
5. **Between the right-click and the menu's close, the harness needs nothing from Live.** The
   editor is found, and its size and point checked, before the right-click. The menu is found in
   the system's window list and read from the screen, and its row is clicked with the checks of
   ADR-0004 against the menu's window. Live answering then isn't promised by AppKit, so nothing
   rests on it.

## Consequences

- Evidence comes from Live, as for any press (ADR-0004 decision 5): the parameter a row sets,
  read over OSC once the menu has closed, and for a hold, that nothing changed.
- Rows with the same text can't be picked, and text recognition misreads some characters, as
  for a chooser (ADR-0014).
- A menu that opens anywhere but in a new window of Live's, such as one drawn inside the editor
  (a JUCE `PopupMenu` with a parent component), isn't found: the call refuses with no menu,
  after the Escape that closes one that opened too late to be seen (ADR-0014 decision 4).
- `harness/checks/editor-guards.js` runs the right-click through the cases of a click. No Mac
  has a plug-in with a native context menu by default, so `harness/checks/context-menu.js`
  builds one, installs it for its run, and proves `contextMenu` in Live on it.
- Not checked in Live: a menu read from the screen under harness-computer-use's border and
  pill; how long a hold takes on an idle Mac, since it was measured with load averages of 3
  and more; and `close-menu` refusing a menu that is open with Live not frontmost, since
  another app brought to the front takes the menu off the screen, and `close-menu` then
  refuses it as not open (`harness/live-notes.md`).
