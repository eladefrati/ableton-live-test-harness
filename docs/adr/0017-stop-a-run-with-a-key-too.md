---
title: "ADR-0017: Stop a run with a key too"
status: Accepted
date: 2026-11-15
---

# ADR-0017: Stop a run with a key too

**Status:** Accepted. Extends ADR-0012, ADR-0014, and ADR-0015.

## Context

Stop on the pill takes the mouse back from a run of harness-computer-use (ADR-0012, ADR-0015).
But the run and the person share one pointer. While a gesture is under way, the run holds it,
so reaching Stop means competing with the run for the pointer. A key needs no pointer.

## Decision

1. **A key presses Stop.** While the overlay runs, Control-Option-Command-Space is Stop on its
   pill. The press is sent as the pill's button sends a click, through its action to its
   target, so it does all that Stop does, in the same order. The token is removed first, or in
   Stop's last resort the run is signalled first. Then the pill reads Stopping, with the same
   cap and last resort (ADR-0012, ADR-0015). Once Stop is pressed, by the key or on the pill,
   the key does nothing more, as a press on Stopping does nothing.
2. **The overlay claims it, exclusively, with no permission.** It registers a system hot key
   (`RegisterEventHotKey`, exclusive) once the pill is made, before its windows show, and holds
   the key until the program ends, releasing it just before. The key then goes to the overlay
   and to no app or other program. Live doesn't get it while a run shows its pill, and gets it
   again once the overlay has ended. A program that holds the key exclusively already, as
   another run's overlay does, keeps it, and the claim fails. A program that holds it the
   ordinary way doesn't stop the claim, and gets no press while the overlay holds the key. A
   program that tries to register the key exclusively while a run shows its pill fails. One
   that tries only once, as it starts, stays without it after the run. One that registers it
   the ordinary way then succeeds, and gets the key once the overlay has ended. Once it has
   the key, the
   overlay claims the same key with Shift too, the same way, for the same press: a hot key
   takes a key only when the key carries exactly its modifiers, and a key pressed while the
   click helper holds Shift down for a Shift-click (ADR-0019) carries Shift. If that claim
   fails, the key is left out only while the helper holds Shift, and nothing is said.
3. **The key is a choice, not a constraint.** One constant in `computer-use-overlay.swift`
   holds its key code and modifiers. The words the dialog uses and the hint on the pill are
   made from that constant, and so is the key that `harness/checks/pointer-guards.js` presses. It is
   Space, which is in one place on every keyboard layout, with three modifiers that nothing
   in Live's shortcut list uses together. The harness never types Control, so it can't
   press the key itself (see Consequences).
4. **The pill and the dialog name it.** The pill shows ⌃⌥⌘Space, dim, before its Stop button.
   When the overlay was built, the dialog that asks for the clicks (ADR-0006) says that Stop on
   the pill, or the key the pill shows, takes the mouse back, and names the key. The dialog
   comes before the key is claimed, so it doesn't promise it. A pill whose key couldn't be
   claimed shows none. When the overlay wasn't built, the dialog says that there will be no
   Stop and no stop key.
5. **A key that can't be claimed is only left off the pill.** The pill then leaves its hint
   out, and the run warns and clicks on. Stop on the pill still stops the run. The same holds
   for a second run on the Mac while a first shows its pill. One press of the key stops the
   first run only.

## Alternatives considered

- **A shared claim.** Without the exclusive option, a key claimed by two programs goes to
  both, with no error to either. Another program's action on the key would happen with
  every Stop, a second run's pill would stop with the first's, and neither could be told.

- **A global key monitor, an event tap or the keyboard's raw input.** Each needs
  Accessibility or Input Monitoring for the overlay. The program is built again
  under a new name after every change to it, so a grant wouldn't last. A monitor also passes
  the key on to Live.
- **The pill taking keys.** To take keys, the pill would have to be in front, and every click
  needs Live in front (ADR-0004).
- **Escape.** The harness types it to close a menu, and a claimed Escape catches the one it
  types. The run would stop itself and leave the menu open. It is also Live's key for closing a
  window and cancelling an entry. Escape with modifiers is next to Force Quit
  (Option-Command-Escape).
- **Period, or a letter.** Each moves between keyboard layouts, so the hint would name a key
  that some keyboards don't have in that place.

## Consequences

These were probed on an Intel Mac (macOS 26), with a stand-in app in front and keys posted as
events (`CGEvent`):

- The key reached the program that registered it whether its modifiers were posted as their
  own key presses or only as flags of the key, and the app in front got the modifiers but not
  the key. Once that program had ended, the app in front got the key.
- It worked with a mouse button held down in the front app's window, the button-up still
  coming after, and with secure input on in the front app.
- Claimed without the exclusive option, a key claimed by two programs went to both, with no
  error to either. Claimed against Spotlight's Command-Space, the key went to the program and
  Spotlight opened too. Spotlight's key is one of macOS's own shortcuts, not a hot key a
  program registers, and the exclusive option didn't keep it out: claimed exclusively, the
  key still opened Spotlight.
- A claimed plain Escape (key code 53) caught an Escape posted with no modifiers, and the
  Escape that System Events types, as the harness types it.
- With Live in front, the key stopped a run as Stop on the pill does, and once the overlay had
  ended it didn't start Live's transport (`harness/live-notes.md`).
- With a program holding the key the ordinary way, the overlay still claimed it, and a press
  went to the overlay alone. With another run's overlay holding it, the claim failed
  (`harness/live-notes.md`).

- With the click helper suspended while it held Shift and the button for a Shift-click, the
  key posted with Shift on its events didn't stop the run while the overlay claimed the key
  alone, and stopped it once the overlay claimed the key with Shift too. Posted without Shift
  on its events, it stopped the run either way (`harness/live-notes.md`).

These points are not proven:

- A press on a real keyboard. Posted events take the same path through the window server,
  but only posted ones were tried.
- macOS's default shortcuts. Only two Macs' settings were read, where no shortcut uses the
  key's modifiers together, and on one of them nothing else answered the key.

These points also hold:

- What the harness types was read from its code, every System Events `keystroke` and
  `key code` line. It types Escape, Return, Command-A, Shift-Command-G, a set's name, and a
  folder's path. Only Command-A and Shift-Command-G carry modifiers. Text should be typed
  with at most the modifiers a character needs on the keyboard layout, which never include
  Control. That wasn't tried.
- A run with no border has no key either. The key belongs to the overlay.
- A person reaches the key with its modifiers held first, and the run's clicks carry whatever
  modifiers are held as they are posted. On an Intel Mac (macOS 26), a click the helper posted
  200 ms into a 1 s hold of Control, Option, and Command carried all three, on its button-down
  and button-up. A click with nothing held carried none. So a click already under way when the
  key is pressed can reach Live as a Control-Option-Command click. Its release does so whenever
  the key comes while the helper holds the button. Live may take the click as another gesture,
  such as a Control-click that opens a context menu. Clearing the modifiers on the helper's
  events was tried. The events carried none, but the system then read the modifiers as let go,
  for every app (`harness/live-notes.md`). Keys held on a real keyboard were tried once, for
  events made from the HID system state and posted at the HID tap. Even the HID system table
  then read the keys as let go, for at least 1 s while they were held. A private event source
  and the session tap were tried only with modifiers held by posted key events. The helper
  builds its events as before, and that cost stands. The Escape that closes a menu after Stop
  (ADR-0014) waits until no modifier is held, for 2 s at most, since the person may still be
  holding the modifiers. If one still is, the Escape isn't typed, and the run warns that the
  menu may stay open. A modified Escape may be another shortcut. Option-Command-Escape is Force
  Quit. If the modifiers can't be read, the Escape is typed, with a warning.
