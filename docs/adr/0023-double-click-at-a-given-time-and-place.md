---
title: "ADR-0023: Double-click at a given time and place"
status: Accepted
date: 2026-11-23
---

# ADR-0023: Double-click at a given time and place

**Status:** Accepted. Extends ADR-0019 with a double-click whose second press comes a given
time after the first click's release, at a given offset from it, in Live's window only.

## Context

ADR-0019's double-click presses twice at one point, the second press 0.1 s after the first
release. A view may tell a double-click by the time between its presses and the distance
between them, not only by the click count the system gives the second press. A check then has
to show where that view's limits lie: a double-click at gaps across a second or more, and one
whose second press lands a point or two away from the first. The second press can't be a press
of its own, since each press reads the Info View first, which takes seconds, so the whole
gesture is one call of the helper (ADR-0019, ADR-0022).

macOS gives a person's second press click count 2 when it comes within the double-click time
set in System Settings and near enough to the first; that distance isn't documented. A posted
event carries the click count it was given. Whether a view reads that count or its own timing
is what such a check finds out, so the harness doesn't choose it.

## Decision

1. **One press, one gesture.** `ui.press(name, [item], { double: { ms, right, up, clicks } })`,
   after the same checks as a click (Info View, Stop). `{ double: true }` stays ADR-0019's
   double-click, unchanged.
2. **The second press comes `ms` after the first release.** `ms` is whole ms from 1 to 2000, the
   limit of a drag after a click (ADR-0022), since the gesture keeps the person's mouse
   meanwhile. The helper posts the first release, a pointer move to the second point if it
   differs from the first, checks that Live's window is still topmost there, waits until `ms`
   after the release, and presses. It doesn't wait under a notification's banner, which would
   take the wait past `ms`: a window over the second point then refuses the second press, saying
   that the first click had happened.
3. **The second press is offset by `right` and `up` points.** Each may be a fraction of a point,
   since a click lands on a point of the screen, not on a step of a control, and each is at most
   20 points either way. Both default to 0. Both points are checked to be topmost before the first
   click. The Info View is checked over the control only: the second point may be on another
   control or on none.
4. **The click count is the caller's.** The second press and release carry `clicks`, 2 by
   default, as ADR-0019's do, or 1. The harness doesn't model what count macOS would give a
   person's press at that time and distance.
5. **The time is reported, not promised.** The press resolves with `{ gapMs, clicks }`: the time
   the helper measured from the first release to the second press, and the click count the
   second press carried. A check that rests on the gap asserts on `gapMs`. The first click
   holds the button 70 ms, as a click does, so the second press comes about 70 ms more after
   the first press than after its release.
6. **Stop between the clicks ends the gesture there**, as for ADR-0019's double-click: the helper
   exits as a gesture that had happened (ADR-0012), saying that the first click had. Stop while
   the second press holds the button lets that click complete.

## Consequences

- `harness/checks/pointer-guards.js` covers the gesture's events, the gap at a short and a long
  wait, the offset, the click count as posted, its refusals before the pointer moves, and Stop
  at the first click. A window over the second point after the first click is not checked, as
  for a drag after a click (ADR-0022).
- A plug-in's own window (ADR-0008) takes plain clicks only, so its press refuses any option,
  ADR-0019's double-click and Shift-click included, where it ignored them before.
  Extended by ADR-0024: its press takes `{ right: true }` for a right-click, and refuses any
  other option.
