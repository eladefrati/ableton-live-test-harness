# Notes from Live

This file records how Live behaves under the harness, as found by running it. Read this file when
Live does something unexpected.

## Dialogs

- Live's dialogs show over the LOM while open (`open_dialog_count`, message, and button
  count) and OSC keeps working, but their buttons have no names there or over
  Accessibility. In "Save changes to ... before closing?" the buttons are 0 Don't Save, 1
  Cancel, and 2 Save (Live 12.4). In "Would you like to delete the temporary files in
  .../<time> Temp Project?", asked after it on quitting a set never saved that recorded
  audio, they are 0 leave them, 1 Cancel, and 2 Delete. "This action will stop audio.
  Proceed?" (0 Cancel, 1 OK) comes when a set is opened while the transport plays and the
  open set has no unsaved changes. With the transport stopped, Live doesn't ask (both Live
  12.4.25b1).
- A dialog is a window of its own, with no title: with "Save changes?" open, `cli.js
  windows` listed it (405 x 123 points) in front of two full-size windows, one untitled and
  one with the set's name. `cli.js capture --window <id>` captured it with its message and
  buttons. The main window's capture doesn't show it (Live 12.4.25b1).
- After a kill, Live starts at "Live unexpectedly quit... Would you like to recover your
  work?" (No, Yes). It isn't a LOM dialog, takes keys only with Live frontmost, and Escape
  doesn't answer it. Live asks while its recovery data (`CrashRecoveryInfo.cfg`, `Undo`, and
  `BaseFiles` in its preferences folder) is there. `CrashDetection.cfg` reads "Running"
  while Live runs and is gone after a clean quit, and it doesn't decide whether Live asks.
  With the data moved into `Crash`, Live starts with a new set and doesn't ask (Live
  12.4.25b1). `relaunch.js` and `quit.js` move that data into `Crash` after a kill or a
  crash. `open -a` fails with error -600 for a few seconds after a kill, and `relaunch.js`
  retries a failed start for 15 s.
- While Live starts, AbletonOSC can answer while the LOM still reports a dialog with no
  message. The dialog is gone a second later. `relaunch.js` waits for it to go.
- Live puts a downloaded update in place once it has quit. Its updater, a process named
  `Ableton Swapper`, swaps the app for the updated copy beside it
  (`.<Live's app name>_updated.app`) and deletes the old app, which takes nearly all of its
  time. In one Mac's logs (Live 12.0 to 13.0b31) it started 0.3 to 2.1 s after Live's exit, 1.0 s
  at the median of 46 updates. Most runs took 2 to 5 s, and the longest that finished took 15 s.
  Two gave up because Live was running, one of them after 40 minutes, and after the other the
  updated copy stayed beside the app.
- A Live started while a process named `Ableton Swapper` runs stops at "There is an automatic
  update of Live currently in progress. Press OK to close this dialog and then wait a few
  moments before trying to restart Live again." It stays there after the process has ended.
  AbletonOSC doesn't answer, Accessibility lists no window, and Live writes nothing to its log.
  Only the window list shows it (untitled, 260 x 256 points), and a capture of it reads well. A
  quit sent to that Live did nothing for 10 s, so `relaunch.js` killed it, and the next start
  was a normal one (Live 13.0b32, macOS 26.7.2, Apple silicon, with a stand-in process of that
  name, not a real update).
  `relaunch.js` looks for the updater just before each try to start Live. While it runs, or
  while the look fails, `relaunch.js` waits, up to 60 s, and then fails without starting Live. It
  doesn't look for an update that is ready but whose updater hasn't started, so it misses that
  one: Live can start before the updater does. Then either Live stops at the message, `relaunch.js` names it,
  and a second run recovers, or Live starts, the updater gives up, and the update isn't
  installed that time, which `relaunch.js` doesn't say. While Live starts, `relaunch.js` looks for
  the updater about every 2 s, so one that runs for less can go unseen. If Live stopped at the
  message then, `relaunch.js` would end after 90 s without naming it (read from the code, not seen
  in Live). Pairing the 46 updates with 91 relaunches in the same logs puts the look before the
  updater in about half of the cases.
  If the updater runs while the new Live doesn't answer, `relaunch.js` reads Live's windows for
  that message while it goes on asking Live (`window-text.js`). A read that takes over 30 s is
  ended with all it started, and tried again. With a `screencapture` that never returned,
  `relaunch.js` ended at its 90 s with that reason.
- Ending `swiftc` part way, by SIGTERM or SIGKILL, left the compiler it had started running
  (macOS 26.7.2). `window-text.js` ends its reader's whole process group.
- After File > New Live Set (`clickMenu`) with unsaved changes, the LOM can't read or press
  Live's "Save changes?" dialog. It reports no message and no buttons. Call `saveSetAs` into
  a temp folder first. `openSetAndWait`'s path (opening a file) does get the message.

## Saving and opening sets

- Live's Save panel counts as an open dialog over the LOM (no message, no buttons), and
  some requests fail while it is open (a fresh track's input routing reads ""). `saveSetAs()`
  closes the panel with Escape if it fails, and says so in its error if the panel stays
  open. Accessibility can't press its Cancel.
- A click in another app just after File > Save Live Set As... can bring that app forward
  after Live has come to the front. 200 ms after the click, the other app was in front once
  `activate` had seen Live there. Keys typed then go to that app, and one save failed that
  way while it waited for Go to Folder. `typeInLive` looks for Live in front in the script
  that types.
- With the app that was in front put back right after File > Save Live Set As... and Live
  brought forward again to type, the panel lost the typed name and folder in about one run
  of three. It still took Command-A, Go to Folder, and Return. `saveSetAs` keeps Live in
  front from the click until the file is written.
- Live's Save panel takes keys about a second after it appears, and Go to Folder's
  highlighted suggestion lags the typed path: Return half a second after typing went to
  the previous temp folder. `saveSetAs` waits for both. Go to Folder lists the folder that
  holds the typed one. With 15,857 entries there (the system temp folder), it was still
  "Loading..." when Return was pressed, and that Return was lost. `saveSetAs` presses
  Return again until the sheet closes, and saves into a folder under the harness's own
  small `ableton-harness/`. Accessibility shows only that the sheet is open, nothing in it.
  With Live's windows on another Space, Live comes to the front without them. Accessibility
  lists no windows and `saveSetAs` can't find or close its panel. Keep Live on the Space the
  harness runs on.
- AbletonOSC keeps running across opening another set.
- `relaunch.js` and `quit.js` empty the harness's temp folder, where every set the harness
  saves or starts Live on is, while they hold UDP 11001, the port a check holds while it
  runs. So `quit.js` refuses while another client runs, also when Live isn't running.
- Lives of several editions and versions can be installed side by side, each with its own
  preferences folder. `relaunch.js` and `add-place.js` use the Live named by `--app`,
  `--suite`, or `"app"` in `harness/local.json`, then, for `relaunch.js` only, the running
  Live, then the only one in `/Applications`, and refuse to guess between several.
- A new Live writes one `Temp Project` folder in `~/Music/Ableton/Live Recordings`, named
  for a time some seconds after it started. It records into that folder a set never saved
  or one saved outside a Live project (a lone `.als`). Quitting asks about deleting the
  folder only for a set never saved (Live 12.4.25b1). `relaunch.js` and `quit.js` delete the
  Temp Projects the quitting Live made.

## Menus and windows

The entries in this section were measured in Live 12.4 (12.4.25 betas) on macOS 26. Times
were measured on an Intel Mac, unless an entry says otherwise.

- Live updates its menus' check marks about a second after a change. `setToggle()` waits.
- Edit > Undo names a change made over OSC "Custom Action". The same change made in the UI
  gets its own name (a track rename: "Track Name"). Checks of undo step names must make
  the change in the UI.
- A plug-in that sets one of its own parameters adds a step named `Change "<name>"` to Live's
  undo history, whether or not it wraps the change in a gesture (Live 13.0b30, AU).
- `macos.js` addresses Live's process as "Live", which Suite and Beta share, so run one Live
  at a time.

### The pointer, the Info View, and controls

- Live and Max take posted mouse events (`CGEvent`, HID tap) like a real mouse. Over a
  transparent `live.tab` above a `v8ui` with `ignoreclick`, both the Info View and the click
  reach the tab. The Info View's title is on the same row as the device titles, and it
  changes when the pointer moves.
- Over a knob of one of Live's own devices the Info View names the parameter, not always as
  the LOM does: Auto Filter's Frequency knob reads "Filter Frequency", and its Rate knob
  "LFO Frequency" while the LFO's rate is in Hz. A click on a knob, with no drag, leaves its
  value alone. On Auto Filter's LFO or envelope knobs the click switches the display's strip
  to that section.
- A chooser in a device's panel (Auto Filter's LFO Wave) opens its menu as a window of its
  own over Live's, at window layer 101. The text recognizer reads each row's icon as a word
  before the row's text ("w Wander"), reads the same icon differently from one capture to
  the next, and now and then misses a row's icon. The icons' words begin 4 to 18 points from
  the menu's left edge and the rows' texts 22 to 24. So `choose` takes a row's text from the
  column the texts begin in: "H" doesn't match the row read "JF S& H". The Info View names
  the chooser ("LFO Waveform"), not the rows. Over Auto Filter's filter display, its
  frequency dot included, the Info View reads only "Device".
- After Escape closed a menu, the Info View stayed blank while the pointer moved 3 points
  within the control that had opened the menu. When the pointer moved onto the control from
  15 points away, the Info View named the control again. `device-ui.swift`'s hover starts 15
  points left of the point and 10 above it.
- While a Max device's Map button waits for a target, the Info View still names the knob
  under the pointer on a device on another track, and the click makes the mapping (Auto
  Filter's Frequency, Dry/Wet, and Resonance, with `settleMs` 1000). It was not tried with
  both devices on one track.
- A knob of one of Live's own devices has 126 steps over its range and turns one step per
  point the pointer moves up, from the nearest step: from 0.5, 62 points up gave 0.9921
  and 63 gave 1.0. For every drag event the knob adds the vertical distance of the event's
  position from the press point, in whole points, to its value. Then, if that distance isn't
  0, it moves the pointer back to the press point. It reads neither the delta fields nor the
  sideways part, and a half point rounds toward the bottom of the screen. So a path of drag
  events over-turns it (10 events a point apart up turned 1 + 2 + ... + 10 = 55 steps), and
  one event at the end turns it by the distance. `device-ui.swift` posts that one event, with
  the whole distance in its delta fields, and releases the button where the pointer then is.
  That is the press point on Live's knob after a move with a vertical part, and the end
  after any other move and on other controls (ADR-0013). A drag is given in whole points. A
  fraction is refused, and so is a drag under 1 point on its longer axis, since such a drag
  crashes the helper with the button down.
- Controls that read where the pointer is end at the same value for a path and for one
  event, and neither read the delta fields nor move the pointer during the drag. Such
  controls are a JUCE editor's horizontal slider (100 left took it from 1.0 to 0.3388), the
  Dry/Wet Mix slider of AUDelay's editor (10 right, 0.5 to 0.7145), and a Max for Live
  number box.
- A Max for Live number box (`live.numbox`, -100 to 100 %) turns in 2-point steps, however
  the drag is posted. 10, 20, 30, and 40 points turned it 16, 31, 47, and 63 % either way.
  But 5 points turned it 9 or 10 % down and 6 or 7 % up, and 15 points 25 or 26 % down and
  22 % up. Pressing at a fraction of a point gave the same change. A check drags a number box
  by a multiple of 10 points, the distances measured to turn it the same either way. Drags of
  4 and 6 points did too (Live 13.0b32).
- A `live.numbox` and a `live.dial` ignore a drag until it is 4 points from the press, in a
  straight line (Live 13.0b32, macOS 26, Intel, 2x display). Drags of 1 to 3 points either
  way, and of 3 points one way and 2 the other, left them at their value. Drags of 4 points,
  and of 3 both ways, turned them, counted from the press point. So did a held drag of 2
  points and then 2 more. A drag straight sideways turned neither, at 10 points. `ui.drag`
  refuses a drag that stays under 4 points from the press on these two, and one with no
  vertical part in its move or its held second move, before the pointer moves, when the
  controls come from a build. A drag that goes further sideways than up or down isn't
  refused, and wasn't measured. Points given as `controls` don't say what a
  control is. A `live.slider` isn't refused, since the press alone sets it to the point
  pressed. The movement of a drag under 4 points moved it no further. One of Live's own knobs
  turns one step for a drag of 1 point (Auto Filter's Dry/Wet).
- On one of Live's own knobs (Auto Filter's Dry/Wet, a drag 10 points up from 0.5, the
  helper's events carrying the modifier), a drag with nothing held turned 10 steps, with
  Shift 1, with Command 10, with Control none, and with Option none.
- A held drag (ADR-0021) keeps the button down and posts nothing for its hold, then a second
  drag event at the press point plus both moves. Its second move is refused as any drag's
  move is, and so is a hold that isn't whole ms from 1 to 2000, before the pointer moves.
  Stop or an ending signal during the hold brings the button up at once. The helper looks
  for both every 10 ms while it holds. On Auto Filter's Resonance a drag 5 up, held 400 ms,
  then 5 up more turned 15 steps, where one drag 10 up turned 10. The knob counted the first
  event's 5 points, moved the pointer back to the press point, then counted the second
  event's 10 points from there. So a held drag over-turns Live's knob, as ADR-0021 says
  (Live 12.4.25b2).
- A drag after a click (ADR-0022) presses with no hover before it, after one pointer move,
  and the press lands on the control there. On Auto Filter, a click on Frequency, then a
  drag of Resonance 5 up pressed 150 ms and 40 ms after the click's release, turned
  Resonance 5 steps each time and left Frequency as it was; held 400 ms, then 5 up more, it
  turned 15, as a held drag does. The helper measured 150.8 and 40.5 ms from the release to
  the press (Live 12.4.25b2, macOS 26, Intel). Its wait is refused, before the pointer moves,
  unless it is whole ms from 1 to 2000. After the click, a window over the drag's point,
  a notification's cover included, refuses the drag at once, saying that the click had
  happened. The helper posts the click's release with no wait after it, so that the wait
  before the press stays whole. A helper that Stop, an ending signal or that refusal ends
  before the drag's press ends no sooner than 100 ms after that release, as after any
  button-up. Once the drag's button is down, it ends 100 ms after the button-up that ends the
  drag, with no second wait for the click's release: ended by SIGTERM during the drag's hold,
  it died 91 to 105 ms after that button-up reached a window of the check's own, in 23 runs
  (macOS 26.7.3, Intel).
- A timed double-click (ADR-0023) runs in Live's window after the Info View's check. On Auto
  Filter's Frequency, timed double-clicks at 120 ms 1.5 points right, 300 ms, 1500 ms with
  click count 1, and 40 ms 2 points up changed none of its parameters, and the helper
  measured 120.3, 301.1, 1502.2 and 40.3 ms from the first release to the second press (Live
  12.4.25b2, macOS 26, Intel). A Max `[v8ui]` in a device got `ondblclick`, which Max sends
  only after both presses, at 300 ms, and at 320 ms with click count 1. It got none at 320 ms
  with click count 2, nor at any gap from 340 to 2000 ms with either count, so the count
  didn't decide it (the same Live, Mac and display). A window of
  the check's own received the second press 1.5 points from the first on a display at 2x,
  where that is 3 pixels; at 1x it is not measured. It received the click count posted, 1 at
  40 ms and 2 at 1500 ms, not the one macOS gives a person's press then. The helper posts
  the first release with no wait after it, as a drag after a click's, and a helper ended
  before the second press ends no sooner than 100 ms after that release. Once the second
  click's button is down, it ends 100 ms after that click's button-up, with no second wait
  for the first release: ended by SIGTERM at the second press, it died 87 to 105 ms after
  the second button-up reached a window of the check's own, in 22 runs (macOS 26.7.3, Intel).
- `device-ui.swift` holds `SIGINT`, `SIGQUIT`, `SIGTERM`, and `SIGHUP` back while the button
  is down. It posts the button up where the pointer is, then dies by that signal. After
  `SIGQUIT` it exits with status 131 instead, as macOS writes a crash report for a process
  that dies by it. A helper that fails with the button down releases it the same way. A
  crash or `SIGKILL` still leaves the button held.

### Device titles and panels

Since ADR-0020 the harness finds a device from its Accessibility frame and reads no title as
text.

- The browser and the Info View can show a device's name in the same window as its title
  bar, left of 240 points.
- The status bar, along the bottom 37 points of Live's window, shows the selected track's
  name and the selected device's, right-aligned, and a short device name was read there as a
  second title (Live 12.4.25b2).
- Live draws a hand right after the title of the device a Control Surface controls. The
  text recognizer's first read of a device's title had no hand. Every read after a press
  read the title as ") <title>\", the hand on the end of the last word. The cause is not
  known. The device was selected over OSC before every read, the first too, so selecting it
  is not what changed. The source may be AbletonOSC's `Manager`. It subclasses
  `ableton.v2.control_surface.ControlSurface`, which sets up a device provider, and Live
  12's compiled `device_provider.pyc` has names for appointing a device and for following
  the selected one (`_appoint_device_from_song`, `__on_selected_device_changed`).
- Live cuts a title too long for its device short with an ellipsis: a folded AUDelay's title
  bar reads "AUD...". Unfolded, the device is wider and its title bar reads "AUDelay".
- Where the text recognizer puts the start of a device's title is off by up to a few points,
  by the title and by where the device is. From its title's reading, the same Utility's
  panel corner came out 2.0 points right of its body's edge as the first device on a track
  and 0.7 points left as the second. Erosion's title read 2.2 points left of where
  Accessibility puts its text (Live 12.4.25b2, a 2x display). Accessibility's frame of the
  device's group in Device Detail doesn't move with the title. In Live's window the device's
  body starts 1 point right of that frame and 18 points below its top. That holds for
  Erosion, Utility, Auto Filter, and Saturator, for the plug-in AUDelay, and for the Max
  device Max Audio Effect alike, also after Device Detail scrolled to another device. The
  title's text starts 4 points below the frame's top. A Max device's presentation starts 2
  points right of its body. The first device on a track had a 2-point dark outline left of
  its body on an Intel Mac and none on an Apple-silicon one. `device-ui.js` finds the panel
  from that frame (ADR-0020).
- A plug-in's title bar has two more buttons before its title than a Max or Live device's:
  Unfold Device Parameters and the one that opens the plug-in's window, 32 points in all.
  Over AUDelay's buttons the Info View reads "Device Activator", "Unfold Device Parameters",
  and "Assignable X-Y Control", and a click on the activator turns Device On off.
- Live 12.4 names much of its main window over Accessibility, unlike its dialogs. It names
  the Control Bar's controls, the browser's lists, and in Device Detail one group per device
  of the selected track. Each group is titled with the device's name and holds its title-bar
  buttons, a plug-in's "Show/Hide Plug-In Window" checkbox among them (value 1 while the
  window is open). The checkbox takes `AXPress`, which opens and closes the window as a
  click does, with Live in the background too.

### Plug-in windows and the click guard

- A plug-in's own window is titled `<device>/<track>` ("Plugin/1-MIDI"), floats at window
  layer 3, and holds Live's 19-point title bar above the plug-in's editor. The window is off
  screen, though open, while Live is in the background and while the display sleeps. It
  returns when Live comes to the front with the display on. A click posted while it was
  hidden went to Live's main window under it.
- As Live leaves the front, Accessibility stops listing a plug-in's window a moment before
  the window server does. `device-ui plugin-editor`, run back to back while another app was
  brought forward, said "Accessibility shows 0 windows titled ..." once, between its last
  answer and its first "isn't on screen", in 18 of 20 trials. As Live came to the front it
  never said so, in 20 trials of about 65 reads each: the window went from not on screen
  straight to found. `locate`, which brings Live forward first, found the window in 20 of
  20. So that error means that Live lost the front, and waiting for the window again
  wouldn't bring it back; `locate` doesn't (Live 13.0b32, macOS 26.7.2, Apple silicon, load
  average 5 to 6).
- A click on a JUCE plug-in's editor goes in at once, with Live's main window the key one.
  One click on a generic editor's toggle turned its parameter on, and a second turned it
  off. Clicks on three keys of a custom editor's segmented control each set its choice
  parameter (on an Apple-silicon Mac). Accessibility showed the generic editor's slider and
  toggle without their labels. So Accessibility can't confirm the control under the pointer
  as the Info View does in the device view (ADR-0008). A plug-in's own components name
  themselves only if the plug-in gives them names (not tried).
- A drag on a plug-in's editor through the harness takes 1.20 s with Live in front (the median
  of 10 on a stock Audio Unit effect, in each of two rounds) and 1.82 and 1.84 s with another app
  in front. One `osascript` run takes 0.35 s of the first: it wakes the display and reads
  through System Events which app is in front. Two take 0.97 s of the second: that one, and one
  that activates Live, waits until it is in front, and looks again 0.25 s later. The Stop check
  comes between the two. With each of those steps in an `osascript` of its own, four runs in
  front and nine behind, the same drags, in rounds between those, took 1.82 and 2.10 s, and
  3.15 and 3.76 s. The rest is the helper: about 0.2 s in `plugin-editor`, which finds
  the editor, and 0.7 s in `drag-editor`: 0.24 s to start, read the editor again, and check the
  window, 0.24 s for the hover and its two moves, 0.07 s from the press to the drag event, 0.05 s
  from there to the release, and 0.10 s after the release. Leaving out the first read of the
  editor, which `drag-editor` repeats, would shorten a drag further (Live 13.0b32, macOS 26.7.3,
  an Intel Mac with 12 logical cores, load average 4 to 6).

  The parameter's new value read back over OSC 22 to 81 ms after the call returned. On the
  same Mac it read back 459 to 1031 ms after the helper had ended, in 8 drags, while the
  capture daemon (`replayd`) still fed 17 screen recordings whose programs had gone, a video
  encoder ran at a third to a half of a core, and OSC round trips took 130 to 265 ms (load
  average 24 to 45; macOS 26.7.3). A value read 300 ms after the helper was then the old
  one, and came after the next thing had set the slider back. `checks/editor-guards.js`
  waits up to 2 s for a drag's value.
- `NSWorkspace.frontmostApplication`, read over ssh, named `loginwindow` while System Events named
  the app that was in front (macOS 26.7.3, Intel). So the front checks in `macos.js` ask System
  Events.
- Because a plug-in's window floats at layer 3, a check of the normal (layer 0) windows
  doesn't see it, and a click aimed at the device view under it would go to the plug-in.
  `device-ui.swift` refuses a click unless the window aimed at is topmost among the windows
  of every layer below the cursor's. It counts a window that reports no layer as a normal
  one (none was seen to). The one exception is the glow of the overlay
  (`harness/computer-use-overlay.swift`, ADR-0012), at the screen-saver layer (1000) over
  every app. The glow lets clicks through. macOS reports the overlay's program name cut
  short to 32 characters, so the guard skips a window titled `harness-computer-use overlay`
  whose program's name starts with `computer-use-overlay`. A click's hover takes about 240
  ms, and a window shown over the point in that time took the click. So every click and
  drag checks again after its hover, before the button goes down.
- Live shows a plug-in's window only while the plug-in's track is selected. With two tracks
  of one name, each with AUDelay, opening the second's window left one window of that title
  on screen. Once that track was deleted, the first's window wasn't on screen either. So the
  harness can't put two windows of one title on screen, since it opens a window only for a
  device whose name is the only one on its track. A second AUDelay, its window open, moved
  onto the track of the first (`moveDevice`) left one window of the title on screen too, and
  none once the moved device was deleted. Opening the window of a second plug-in on a
  track took the window of the first off screen, and deleting the second didn't bring it
  back until it was opened again (Live 13.0b32). Whether Live's Multiple Plug-In Windows
  setting changes either wasn't tried. The guard refuses two such windows. AUDelay's
  window is 484 x 274 points. Moved to the screen's top through Accessibility, the window
  stops below the menu bar, 30 points down, so the top of its editor can come under the
  overlay's pill, which is 38 points high and starts 6 points below the menu bar.
- The Accessibility groups in a plug-in's window don't tell where its editor is. Of 13 of
  Apple's effects, only AUDelay's window had one group with a height, 444 x 80 points: the box
  of its two sliders, under the graph that fills the rest of its editor. Nine had no group
  (AUFilter, AUGraphicEQ, AUNBandEQ, AUPitch, AUMatrixReverb, AUDistortion, AUPeakLimiter,
  AUParametricEQ and AURoundTripAAC), two had one group 0 points high
  (AUMultibandCompressor and AUDynamicsProcessor), and AUNetSend had two (Live 13.0b32, macOS
  26.7.2, Apple silicon, 2 pixels per point). While AUNetSend was loaded, Live listened on TCP
  port 52800. A window's close button does tell: it is in the middle of the title bar, 7 x 3
  points, 8 points below the window's top, in the windows of AUDelay, AUPeakLimiter and
  AUMultibandCompressor alike, so the title bar is 19 points high (Live 13.0b32, macOS 26.7.3,
  an Intel Mac). `device-ui.swift` takes all of the window below that for the editor, for
  `locate`, a press, a drag and a capture alike, and refuses a window with no close button. So
  a point in AUDelay's editor is measured from the window's left edge and the title bar's
  bottom, and its editor is 484 x 255 points. AppKit's own figure for the title bar of a
  floating panel can't stand in for the button: it was 24 points in a program built with the
  macOS 26 SDK.
- While a notification banner shows, from any app, Notification Center holds a transparent
  window the size of the screen at layer 21. The window is gone about 4 s after the banner
  appeared on an Apple-silicon Mac and 5.3 s after on an Intel one. A second notification
  in that time keeps it up until about 5.3 s after the second. The click guard waits up to
  10 s for it to go before it checks the point, and refuses after that. A helper waiting
  for it leaves the wait once the run is stopped, posting nothing. The overlay's own
  notification at the end of a run brings it up too. `harness/checks/pointer-target.swift`
  reports its window only once no cover is up.
- While macOS counts the display as shared, a notification shows no banner and Notification
  Center holds no cover, so the click guard has nothing to wait for. With 17 screen
  recordings still fed by the capture daemon (`replayd`) after their programs had gone, the
  system log gave a posted notification as suppressed, "display shared" (`donotdisturbd`:
  `isScreenShared=1`), with no Focus on and the display not mirrored, and the cases of
  `checks/editor-guards.js` that wait under a cover failed, the helper clicking at once.
  With no such recording left, the same notification was allowed and those cases passed.
  A 2 s recording that ended by itself, one whose recorder was killed, and three stopped as
  soon as they recorded left no such recording; what left the 17 isn't known (macOS 26.7.3,
  Intel).
- The overlay's pill is a window of its own, titled `harness-computer-use pill`. It is a
  non-activating panel that takes a click on its Stop without taking the front. Unlike the
  glow, the click guard doesn't skip it. A point under the pill is refused, with an error
  that names the pill.
- With the Dock set to hide, the Dock shows while the pointer rests on its edge of the
  screen, and its window, the size of the screen at layer 20, is then on screen above every
  app's windows. The click guard refuses every press then, naming `Dock <id>` as the window
  at the point. It checks before it moves the pointer, so the pointer stays on that edge and
  each later press is refused too, until something moves the pointer away. With the pointer
  left at the left edge by an earlier run, every case of `checks/pointer-guards.js`,
  `checks/editor-guards.js` and `checks/file-drag.js` that presses failed that way. Once
  the pointer was moved off the edge, the Dock's window was no longer listed and the checks
  passed (macOS 26.7.3, the Dock on the left).

### Context menus in a plug-in's window

Measured in Live 13.0b28 on macOS 26.7.1, on an Intel Mac at 2 pixels per point with other
CPU-heavy work running, on a JUCE editor that calls `popUpContextMenu` from its right
mouse-down (ADR-0024).

- A right press and its release 70 ms later at one point open the menu as a window of
  Live's at layer 101, and leave it open. Its corner was 1 point right of the point and 6
  above it, so the pointer rests inside the menu, above its first row.
- With the menu open, Live answered OSC in 18 to 90 ms and Accessibility
  (`device-ui plugin-editor`) in 0.3 to 0.7 s.
- `screencapture -l` with the menu window's id saved the plug-in's window it opened over,
  with the menu drawn in: 640 pixels wide for a 79-point menu. A chooser's menu in Live's
  window (Auto Filter's LFO Wave) captures alone: 176 x 244 pixels for 88 x 122 points.
  Text recognition read the editor's text with the rows, and a row's place scaled to the
  menu's width put the click on another row. A capture of the menu's
  rectangle of the screen (`screencapture -R`) shows the menu alone, so `contextMenu` reads
  that, and a capture that isn't the menu's width at a whole number of pixels per point is
  refused.
- A row clicked in the menu set the plug-in's parameter, which read back over OSC 0.68 to
  1.4 s after `contextMenu` returned. A check polls for it.
- Escape typed through System Events (`typeInLive`) closed the menu 0.85 to 1.8 s after it
  was asked for. The helper's `close-menu`, which waits to its time itself and posts Escape
  as a key event, posted it 0.18 to 0.56 s past a hold of 2 or 4 s, counted from when the
  right-click's helper had returned. The plug-in, counting from the right-click's press,
  measured its menu open 0.44 to 0.54 s longer than that.

Measured in Live 13.0b32 on macOS 26.7.3, on an Intel Mac with 12 logical cores at 2 pixels
per point, on a plain Cocoa view that calls `popUpContextMenu` from its right mouse-down
(`checks/context-menu.js`):

- The menu opened as on the JUCE editor: a window of Live's at layer 101, 79 x 82 points for
  three rows, its corner 1 point right of the point and 6 above it.
- A parameter the plug-in set as it opened the menu read back over OSC 0.5 s later, with the
  menu still open.
- Escape was posted about 120 to 260 ms past holds of 500, 1000 and 2000 ms, counted from
  when the right-click's helper had returned: about 120 to 155 ms in the holds measured with
  a load average of 3 to 4, and more with one of 7 to 9. No hold was measured on an idle
  Mac. The plug-in, counting from its right mouse-down to the return of `popUpContextMenu`,
  measured its menu open about 430 to 500 ms longer than that.
- After a right-click that opened no menu, `contextMenu` refused 2 s later, and the Escape it
  then typed, with no menu open, changed nothing. The plug-in's window stayed open, no dialog
  opened, and the set kept its tracks, its selected track and its stopped transport.
- Another app brought to the front closed the open menu, with no row picked. `close-menu` run
  after that exits 1, saying that the menu isn't open. `contextMenu` with `hold` then types
  its Escape, which brings Live back to the front and changed nothing, and throws the same.
  `close-menu` timed to run as the other app took the front, 38 times at times 10 to 50 ms
  apart, either posted Escape with Live still frontmost or found the menu gone. It never
  found the menu open with Live no longer frontmost. Nor did it with Live suspended
  (SIGSTOP) while its menu was open: another app brought to the front took the menu off
  the screen all the same, and `close-menu` said that it isn't open. Once Live ran again it
  had no menu, and no row was picked. So `close-menu`'s refusal for Live not frontmost
  wasn't seen in Live.
- The menu is on screen before `contextMenu` looks for it: it opens at the right-click's
  press, and the helper's call returns only after the release and the 100 ms it waits after
  it. On an Apple-silicon Mac a window list read every 0.3 s showed the menu 57 to 120 ms
  before that call had returned. Another app brought to the front then closed the menu
  before `contextMenu` had looked, and `contextMenu` with `hold` threw "No menu opened", in
  4 of 5 runs of `checks/context-menu.js`, which brought the app forward as soon as it saw
  the menu. The check now brings it forward once the hold has begun, and that case passed
  6 runs of 6 (Live 13.0b32, macOS 26.7.2, load average 9 to 13 before, 4 to 6 after).

### File drags out of a plug-in's window

Measured in Live 13.0b30 on macOS 26.7.3, on an Intel Mac at 2 pixels per point, on a JUCE
editor whose tile calls `performExternalDragDropOfFiles` with a WAV from its `mouseDrag`, once
JUCE says the mouse was dragged (ADR-0025).

- The session starts from the first drag event the tile handles, 8 points from the press. It
  shows 30 to 90 ms later as a window of Live's at the dragging layer (500), 1792 x 1120 points
  at (0, 0) on a display of 1792 x 1120 points. That window is topmost at every point until the
  session ends, so a check of the window at a point during a drag leaves it out.
- A drag event at an empty clip slot of an audio track in the Session view and the release
  there made a clip of the file in that slot: named after the file, its `file_path` the file
  where the plug-in wrote it, 2 beats long for 1 s at 120 BPM. The clip read back over OSC 48
  to 84 ms after the first reading that no longer listed the session's window; `dragFile`
  returns 150 ms after that reading (below). One drag
  event at the slot and the release with no wait between them made the clip too, the session
  having started only after the release was posted.
- Escape posted during the session ended it with no drop about 0.6 s later, with Live in front.
  With Control, Option and Command held down, the Escape carrying no modifier flags still ended
  it with no drop, and no Force Quit window opened (measured between two windows of a test app,
  `checks/file-drag.js`). JUCE called the drag's callback for a cancelled session too.
- A session can start after the release that should have cancelled it. Between the test app's
  windows, a source that started its session 450 ms after its first drag event, Stop coming
  at that event and the button released 300 ms later with no session yet, got the file
  dropped on itself where the pointer was: the session started after the release, which it
  then took as its drop. So a cancelled drag waits for a session as long as the gesture would
  have, 1 s from its first drag event.
- A source that started its session at its mouse-down, before any drag event, showed the
  session's window 67 to 108 ms later, the pointer still. The helper posts its first drag event
  70 ms after its press. Stop or SIGTERM in those 70 ms brought the button up on that session
  with no Escape, and the file was dropped on the source, where the pointer was (6 runs of 6,
  between the test app's windows). So the cancel is armed from the press: the helper waits
  for a session until 1 s after the press, as it does from its first drag event, and cancels
  one with Escape. A control that starts no session at its mouse-down, stopped in those 70 ms,
  gets its button back once that 1 s is up, with no drag event and no Escape.
- A drop the target refused kept the session's window on screen about 0.6 s, while the dragged
  image slid back to the source (between the test app's windows).
- As a session starts to slide its image back, the window server lists no such window for a
  moment, then lists the same window again until the slide ends, about 0.6 s later. The gap
  came 30 to 130 ms after the Escape that cancelled a session, and at a drop the target
  refused, and lasted 1 to 34 ms, read every millisecond. After a drop the target took, the
  window went and didn't return. A wait that took its first reading without the window as
  the session's end returned about 0.5 s before the window went in 10 of 60 cancelled drags.
  So the helper takes the window as gone only once no reading has listed it for 150 ms, and
  `checks/file-drag-windows.swift` reports every time the window comes and goes (between the
  test app's windows, with other programs keeping the Mac's processors busy).
- Live's Accessibility tree names the Session view's slots in a group titled `Slots`: an
  empty slot `in track <track name>, scene <n>`, with ` <scene name>` after `<n>` for a named
  scene, and a slot with a clip `<clip name>, stopped, in track ...`. The track name is the
  one OSC reads. Every slot is listed, those scrolled out of view too: with 17 tracks and 48
  scenes, all 816, those out of view with frames outside the `Slots` group's, some over the
  browser. So the helper takes only a slot whose frame lies inside that group's. With the
  Arrangement shown, Live lists no slots.
- The title names the track only by its name. With two audio tracks of one name, the first's
  slot in a scene holding a clip and the second's empty, a drop aimed at the first's slot by
  its title landed in the second's (13.0b30). So `dragFile` refuses a full slot and a track
  whose name another track has, from what OSC reads (13.0b31).
- Live opens a plug-in's window at (40, 60) on that Mac, and the Session view's slots start
  320 points from the left, so a window wider than about 280 points covers the first tracks'
  slots. AUDelay's is 484 points wide and covers the first two. `editor-guards.js` moves it to the bottom right
  of Live's main window with `moveTo` (ADR-0026) for its file drag cases.
- Setting a plug-in window's Accessibility position moves it. The window server and
  Accessibility report the new place a moment apart, so a read of both just after the move can
  find them disagreeing; `plugin-move` waits up to 1 s for both. Put at the top of the screen,
  the window stayed 30 points down, below the menu bar, and a 320-point-wide window put at
  (500, 0) was at (500, 30). Moved back, it went where it was put.

## Stop, the stop key, and the window server

### Stop

- Stop on the pill removes the run's click token (ADR-0012). The token is a file
  `device-ui.swift` must be able to open for reading, in a folder it must be able to write
  to, before every mouse event it posts but a button-up. A helper that finds it gone posts
  nothing more, or only the button-up if the button is down. It exits with status 3 when
  nothing happened (a drag stopped before its move is released at the press point with no
  drag event), and with status 4 when the click or the drag happened and only the release
  was left. The button-up reached the check's window 50 to 80 ms after the token went. A
  press whose helper exits with status 4 throws with `done` on its error, one with status 3
  without it, and the run's next press throws too.
- Any other loss of the token counts as stopped, since the helper can't tell that the run
  wasn't: its folder removed or made unwritable, or the token unreadable.
- Stop pressed through Accessibility (`AXPress` on its Stop button, as
  `harness/checks/press-stop.swift` does) is taken as a click on it, as is a real click
  posted on it. The press returns -25204 (cannot complete) when the overlay ends before it
  answers. During Stop's last resort (`SIGUSR2` to the run, below), the press returns about
  1.6 s after it was started, the overlay still up. The press removed the token 71 to 123
  ms after it was started, longer than a click's 70 ms hold. So
  `harness/checks/pointer-guards.js` has `harness/checks/pointer-target.swift --freeze`
  suspend the helper (`SIGSTOP`) at one of its events to land Stop inside a gesture. The
  check lets the helper go on (`SIGCONT`) once the token is gone. A sleep runs on while its
  process is suspended, and isn't cut short when the process is let go on.
- A real click posted on the pill's button once it reads Stopping changed nothing. 5 s into
  Stop's last resort, the run was still killed 10 s after the first press. 5 s after a Stop
  that removed the token, the pill of a run that went on still went 10 s after that Stop
  (macOS 26.7.3, Intel). `harness/checks/press-stop.swift --click` posts that click.
- Stop goes by whether the token went, removed by it or gone already, not by whether the run
  can read it. A token still there (its folder unwritable, or the token user-immutable,
  `chflags uchg`) takes Stop's last resort. The last resort sends the run `SIGUSR2`, keeps
  the glow up until the run has ended, and kills a run still there 10 s after the signal
  (ADR-0012 says why that signal, and why 10 s). A killed run dies before its clean-up and
  leaves its tracks in Live. On the signal the run counts itself stopped, passes the signal
  on to the helpers it has running, and goes on, so that a check fails at the press that
  throws and still cleans up. A helper sent the signal stops as after Stop. A stopped run
  finishes the step it is in before it throws. One stopped as it began to read a menu
  `choose` had opened ended 4.2 and 4.6 s after Stop, 1.5 and 1.8 s of which were a wait
  added for the measurement. So a kill 5 s after the signal leaves too little room for its
  clean-up. The helper of a run that doesn't act on the signal is free to click until the
  kill.
- After an ordinary Stop the glow goes at once and the pill stays alone. After Stop's last
  resort the glow stays with the pill. The pill stays, its button reading Stopping with a
  light going round it, until the run's process has ended. Only then does the overlay say
  Stopped and notify (ADR-0015). Over a run still going 10 s after Stop removed its token,
  the overlay goes, notifying that the run was stopped and is still running, and kills
  nothing. The glow's windows stay on screen 0.3 s after they are ordered out while their
  closing animation is on, so the overlay turns it off.
- A run killed by a signal sent to it alone (`SIGTERM`) leaves its click token behind, since
  a run removes the token's folder only on a normal exit. So `device-ui.swift` posts only
  while the process that started it is still its parent. A run that has ended counts as
  stopped, and a helper waiting under a notification's cover is gone about 0.2 s after its
  run is killed. A helper whose run ended before it began has process 1 for a parent from
  its first instruction, and counts its run as ended from that. `harness/checks/run-orphaned.swift`
  starts the helper suspended (`POSIX_SPAWN_START_SUSPENDED`) from a process that then
  ends. It reads the helper's exit status from the kernel's event queue (`EVFILT_PROC` with
  `NOTE_EXITSTATUS`). The queue gives the exit status of a process of the same user that
  isn't the caller's child.
- Ctrl-C typed into the terminal of a run (a pty) while its helper holds the button reaches
  the helper as `SIGINT`, and the button comes up within 15 ms.
- A run that can't remove its token's folder as it ends, the folder being unwritable, leaves
  the folder and ends with its own status. An error thrown as the process ends becomes the
  run's exit status (node's `ENOTEMPTY`, status 1), so the run ignores a failure to remove
  the folder.
- Stop pressed before the overlay has said that its windows are on screen leaves the glow
  out. The overlay then says `shown` once the pill is listed, since the glow's windows,
  taken down, are never listed. An overlay that doesn't find its windows listed ends with
  status 1 two seconds after it began to look, with no notification. Its run warns that it
  clicks without the overlay. Which windows to wait for can't be taken from
  `NSWindow.isVisible`, which read visible for windows the window server didn't list.
- An overlay that ended that way after an early Stop in its last resort left a run that
  ignores the signal running, and able to click, with nothing to kill it: with a token that
  couldn't be removed and a border that never came on screen, the overlay ended with status
  1 two seconds after it began to look, and the run went on. So once Stop has signalled the
  run, the overlay no longer gives up on its windows. It stays, says `shown` if they come
  after all, kills the run 10 s after Stop and says that the run was ended (seen with a copy
  of the overlay built to show its pill alone, which `harness/checks/pointer-guards.js`
  makes, started by the check over a run of its own; macOS 26.7.3, Intel). A run of
  `device-ui.js` that answers takes the signal as Stop, and ends an overlay that hasn't said
  `shown` 5 s after starting it, so there the kill is left for a run held up through those
  10 s, which wasn't staged. After a Stop that removed the token, an overlay whose pill
  isn't listed still ends with status 1 after its two seconds.
- `harness/computer-use-overlay.swift` refuses a process id of 0 or below. Stop's last
  resort signals that id. For `kill`, 0 means the caller's own process group, and -1 means
  every process the user may signal.
- Stop pressed once the run has ended says that the run has ended, not Stopped. The overlay
  looks for its run every 0.25 s and then says the same by itself.
- A run that has ended and that its parent hasn't waited for stays in the process table as a
  zombie (`ps` gives its state as `Z`) and still answers signal 0. `sysctl` gives its state
  (5, `SZOMB`), where `proc_pidinfo` fails with `ESRCH` as for one that is gone, so the
  overlay reads the state too. So the process that started a run can read what the overlay
  says of the run's end before the starting process hears of that end itself. When the
  starting process was busy as the run ended, the overlay's words came first by under a
  millisecond. Left idle, the starting process heard of the end first.
  `harness/checks/pointer-guards.js` allows the overlay's words 10 ms.
- `Process.waitUntilExit()` runs the run loop while it waits, so a timer can fire meanwhile:
  an overlay waiting that way for its notification notified twice. The overlay waits for its
  notification without running the run loop.
- A run has one click token. Every overlay it shows is given the same one, and the run names
  it to each helper it starts, in that helper's environment (`HARNESS_COMPUTER_USE_TOKEN`),
  and nowhere else. So a token named in the environment a run starts with neither stops the
  run nor reaches its helper.
- After Stop, `choose` closes the menu it opened if Live is still in front, and doesn't
  bring Live there. Escape typed with Live in front, with no activation, closes a chooser's
  menu. `device-ui.js` refuses to bring Live forward once the run is stopped, for a press
  and for a capture of a plug-in's window alike. It looks again just before it tells Live to
  activate. Where it brings Live forward to type Escape, it looks once more before the key,
  and the one script that finds Live in front types the key. A Stop that lands after the
  last look still finds Live brought forward (ADR-0012). A capture of a plug-in's window
  gives the front back to the app that had it only if it brought Live forward.
- A press doesn't wait for its reads of Live's window to end once stopped. Stop during the
  read that finds the device, or the Info View's after the hover, rejects the press within
  0.1 s. The read posts nothing and ends on its own. `choose`'s read of its open menu still
  ends first.

### The stop key and modifiers

- The overlay's stop key, Control-Option-Command-Space, is a system hot key that the overlay
  registers (`RegisterEventHotKey`), with no permission asked (ADR-0017). With keys posted
  as events, the overlay got the key whether its modifiers came as key presses of their own
  or only as flags of the key. The app in front got the modifiers but not the key, also with
  a mouse button held down in its window and with secure input on. Claimed without the
  exclusive option by two programs, the key goes to both. Claimed against Spotlight's
  Command-Space, it goes to the program and Spotlight, whose window opened, and the same when
  claimed exclusively: the exclusive option keeps out other programs' hot keys, not macOS's
  own shortcuts (macOS 26.7.3, Intel). Those that use Space carry Control, Control-Option,
  Command or Option, and Option-Command in the settings of two Macs (macOS 26.7, Intel and
  Apple silicon), none the stop key's three modifiers. The overlay claims it exclusively. A
  second overlay's claim is refused (`eventHotKeyExistsErr`), its pill shows no key, and its
  Stop still stops its run. A program holding the key the ordinary way doesn't block the
  overlay and loses the key while the overlay holds it. A program holding it exclusively
  makes the overlay's claim fail. A program that registers the key the ordinary way while
  the overlay holds it succeeds, gets no press meanwhile, and gets the key once the overlay
  has ended, as one that registered before the overlay does. One that tries to register it
  exclusively then fails (`eventHotKeyExistsErr`), so it has no key afterwards unless it
  tries again (macOS 26.7.3, Intel). An overlay killed with `SIGKILL` gives the key up, and so
  does one that has said its last words and still waits for its notification. Pressed with
  Live in front, the key doesn't start Live's transport, and with no overlay up neither the
  key nor the key with Shift did anything in Live that its transport, tempo, tracks or
  dialogs showed, where plain Space started the transport (Live 13.0b32). Pressed during
  the overlay's start,
  the key is taken before its windows show. Posting the whole chord about 800 times a second
  held up the start by seconds. A claimed plain Escape caught an Escape posted with no
  modifiers, and the Escape that System Events types (`key code 53`), as the harness types
  it: the program that claimed it got the press and the app in front got no key, where
  unclaimed the app in front got it (macOS 26.7.3, Intel). A real keyboard was not tried.
- A hot key takes a key only when the key's event carries exactly its modifiers. With the
  helper suspended while it held Shift and the button for a Shift-click, the keyboard read
  Shift held, and the stop key posted with Shift on its events, as a key pressed then would
  carry it, didn't stop the run. Posted with its own three modifiers only, it did. So the
  overlay claims the key with Shift as well, and that press stops the run (macOS 26.7.3, on
  an Intel Mac, keys posted as events). The helper holds Shift for about 0.2 s. A real
  keyboard was not tried.
- A click the helper posts while modifier keys are held carries them, and a person pressing
  the stop key holds its modifiers first. So a click in flight then can reach Live as a
  Control-Option-Command click. The Escape that closes a menu after Stop waits until no
  modifier is held, for 2 s at most, and isn't typed if one still is (ADR-0017).
- Trap: a posted mouse event with its modifiers cleared lets go of the modifiers held, for
  every app, keys held on a real keyboard included. With the helper clearing them and
  modifiers held by posted key events, its events carried none. But the keyboard's state
  (`CGEventSource.flagsState(.combinedSessionState)`) read none held from the hover's first
  move to the button-up. The same came of events from a private event source and of events
  posted at the session tap, both measured only with modifiers held by posted key events.
  With keys held on a real keyboard, one such move left the HID system table, the combined
  session table, and AppKit reading none held for at least 1 s, the keys still down (on an
  Apple-silicon Mac). So the helper builds its events from the HID system state, carrying
  what is held.
- Trap: a posted key event (`CGEvent` from the HID system state, at the HID tap) that
  carries modifiers as its flags leaves them held, for every app and every later posted
  event, until their release is posted. A drag then turned a slider by the step it takes
  with a modifier held. `harness/checks/press-key.swift` posts the release however it ends
  but `SIGKILL`. `harness/checks/pointer-guards.js` fails a key case that leaves a modifier
  held, naming the modifier, and lets it go.

### The window server and captures

- With no window server, as for a process with no desktop session, a program gets no session
  (`CGSessionCopyCurrentDictionary()` is nil), no screens, and windows that say they are
  visible and never show, all with no error. `display dialog` fails there with -1713, "No
  user interaction allowed". So a run there is refused at the dialog (ADR-0006), and
  `harness/computer-use-overlay.swift` checks the session and ends with the reason.
- The window server lists the overlay's windows 0.6 to 1.4 s after the overlay starts. The
  overlay prints `shown` then, and the run waits for `shown` before its first click. An
  overlay started while the display sleeps makes its windows then, and draws them once the
  display wakes.
- When the overlay can't be built, a run on a machine that isn't the click host warns that
  it can't show the overlay, with the compiler's command and first error. Its dialog says
  "Nothing on screen will show that it may take the pointer, and there will be no Stop and
  no stop key." Don't Allow, the default, refuses the run's clicks, and Allow lets them,
  with no overlay.
- A mouse event posted as the last thing a program does is lost: a button-up posted just
  before exit left the button held, and with 100 ms between the post and the exit it came
  up. `device-ui.swift` waits 100 ms after every button-up. On an Intel Mac (macOS 26.7.3)
  the loss didn't happen: a button-up posted 0, 0.3, 3 and 30 ms before a program's exit
  reached a window of the check's own in all 120 runs, with and without a pointer move
  posted after it, and so did a click's release in all 60 runs of a helper that ended up to
  14 ms after the release reached the window, or up to 11 ms before it. The helper waits
  all the same.
- The window server doesn't list a window an app has just ordered front until the app's run
  loop has run, 50 to 70 ms after the loop starts. A click posted in between was refused
  with the window under it named as the window at the point.
  `harness/checks/pointer-target.swift` reports its window once it is listed.
- While the display sleeps, `screencapture -l` fails with "could not create image from
  window", and the session reports the screen locked until the display wakes. `device-ui.js`
  wakes the display before a capture or a press, and the helper waits up to 3 s for the lock
  flag to clear (`requireUnlocked`).
- While the display sleeps, loginwindow has two windows on screen: one of 30000 x 30000
  points at window layer 2001, and one the size of the screen at layer 2000. As the display
  wakes, the first goes, then the lock flag clears, and the second stays on screen for a
  while after that: 22, 653 and 667 ms in three wakes, and 110 to 1100 ms in 21 earlier ones.
  It is the topmost window at every point meanwhile. A click started as the display was
  woken was refused in 4 wakes of 4, naming loginwindow's window as the one at the point,
  about 180 ms after it started. So the helper waits for that window to go as well, under
  the same 3 s as for the flag, and the click then went in, in 4 wakes of 4, about 1.1 s
  after it started. A window of loginwindow's that is still there after the 3 s is left to
  the click guard, which names it. With the display on, loginwindow had no window on screen
  (macOS 26.7.3, an Intel Mac whose screen doesn't lock; no window on screen with the display
  on also on macOS 26.7.2, Apple silicon, where the wakes weren't run).
- With the display on, captures of Live's window by `screencapture -l` can be slow or fail while
  macOS's `systemstatusd` uses a full core, as it did on and off for about an hour after a
  burst of recordings. Four in a row took 6.7, 12.0, 11.4 and 11.4 s at a load average of about 8. At about 25 one
  failed with "could not create image from window", and three plain ones seconds later took
  1.0 s each (Live 13.0b32, macOS 26.7.2, Apple silicon).
- `relaunch.js` can fail with "No reply to /live/song/get/num_tracks within 30000 ms" when macOS
  stalls. `syspolicyd`, which checks new code, had all but stopped logging, and Live hung as it
  loaded a library of a plug-in on the default MIDI track. New shells hung too, until
  `syspolicyd` restarted about 10 minutes later (the same Live and Mac).
- A Live started while the display slept never redrew its window. With the LOM at 2 tracks,
  captures of the window and of the whole screen showed the 1 track it opened with. Waking
  the display, bringing Live to the front, and resizing its window changed nothing. Started
  with the display on, the same steps drew every change. `relaunch.js` keeps the display on
  until Live is up (`keepDisplayOn` in `macos.js`). A Live started otherwise while the
  display slept needs a relaunch (Live 12.4.25b1).
- A video (`video.js`, ADR-0016) records a window as `screencapture -l` captures it: behind
  other windows, without the overlay's glow and pill, the pointer included. Live in the
  background shows its title bar inactive. While the display sleeps a recording gets no
  frames. A ScreenCaptureKit recorder, the kind `video.swift` is, started with the display
  asleep makes no file, so `video.js` wakes the display first. `video.swift` keeps the
  display from idle sleep while it records. A display put to sleep on purpose (`pmset
  displaysleepnow`) still sleeps, up to about a second late, and the video freezes from then
  on, a freeze that `harness/checks/video-record.js` catches by comparing frames.
- `video.swift` records a window through its display: a filter that shows only that window, and
  the part of the display the window is on. A stream of the window itself ends with it, and
  macOS isn't told that it has stopped (below), while this one goes on, so `video.swift` looks
  30 times a second whether the window is still there, and stops the stream itself once two looks
  running say that it isn't. macOS was told of the stop for 20 of 20 windows that closed. The
  picture is the one a stream of the window gives: Live's main window, in front and behind another
  app, had no pixel different, and a plug-in's window differed only by rounding. A window attached
  to it as a child shows in both. The part of a window that is off its display is black, and so is
  a window that Live hides, so `video.swift` moves the window, brings it back, and leaves such
  pictures out (Live 13.0b32, macOS 26, Intel Mac).
- A change to a stream's configuration ends a recording that macOS writes
  (`SCRecordingOutput`), says Apple's header, and did, and once crashed `replayd`. A stream whose
  pictures the recorder writes itself (`AVAssetWriter`) goes on. So `video.swift` follows a window
  by changing the part of the display recorded. Pictures of the old part went on for up to 0.2 s
  after a change, and are left out. A window of another size is scaled into the video's own (macOS
  26, Intel Mac).
- macOS's list of windows (`CGWindowListCreateDescriptionFromArray`) gives a window that hasn't
  moved other places and sizes while macOS slides between Spaces, and while a minimised window comes
  back, and says that it shows. Two looks 33 ms apart can agree on one. Accessibility gives the
  window's own place throughout, so `video.swift` asks it before it follows a window (macOS 26).
- A window fades in as it shows again, and one of a plug-in's that Live hid was part black in its
  first pictures. So `video.swift` writes none until 0.5 s after it shows (Live 13.0b32, macOS 26).
- A window's Accessibility element says it is a dialog (`AXDialog`) while it is minimised, Live's
  main window too, so `video.js` tells that by its size (Live 13.0b32, macOS 26).
- `AVAssetWriter` finishes a fragment only as pictures come. A recorder killed 4 s after the last
  picture left a video of 0.5 s. So `video.swift` writes the last picture again each 0.5 s, and
  one killed after 4 s left 2.5 to 3.5 s. Written each 0.1 s it left 3.6 to 3.7 s, but the encoder
  refined the picture each time, and the frames of a video that stood still all differed (macOS 26,
  Intel Mac).
- macOS is told that a killed recorder's capture has stopped a few seconds after the kill, not at
  once (macOS 26, Intel Mac).
- macOS lists no display to record while the display sleeps. `video.swift` then says "No display is
  available to record window <id> on" (macOS 26).
- Each capture that macOS isn't told has stopped makes every later one slower. Its recording
  service, `replayd`, tells `systemstatusd` when a capture starts and when it stops, a still's
  too. `systemstatusd` keeps a list, and works through it at each. It can't be ended, by root
  either. `kill -9` of `replayd`, which runs as the user, clears the list and cuts off any
  recording under way. macOS starts it again within 2 s. A plain `kill` does nothing. Two cases
  leave an entry:
  - A stream of a window that closes before the stream stops. `replayd` logs "Stop stream
    failed" and sends no stop (5 of 5), and a stop sent by the recorder is refused by then.
    `video.swift` makes no such stream (above).
  - Two recorders run at once from one program path, below (17 captures started, none stopped).

  Recordings that ran to their stop, stills, recordings each from a new program path, and
  recorders killed with SIGKILL left none, 20 of each. On an Intel Mac just restarted, one 1 s
  recording cost `systemstatusd` 16 ms of CPU, and 28 ms before the first entry was left. With 5
  entries it cost 51 ms, and with 22 it cost 255 ms. On an Apple silicon Mac with more than 150
  it cost 19 s, and a capture or a recording begun meanwhile failed or waited. A 2 s recording
  there cost 9.7 s before `replayd` was killed and 0.18 s after (macOS 26).
- A plug-in's own window records like Live's main one, title bar included, while Live is in
  front. With another app in front, Live hides the window. A recording then brings Live back to the
  front, about 1 s after the window was hidden, up to 3 times, and the video stays on its last picture
  meanwhile. Its result says so in `window` (Live 13.0b32, macOS 26).
- One recorder of each path: `replayd` tells its clients apart by their program's path. Of two
  to four recorders of one path started at once, one failed within 0.3 s with -3805 ("Failed
  during stream due to application connection being interrupted") and the others never got their
  list of windows: each reconnected without end, as the service dropped the others at each
  connection. One started 1 s after another recorded, until the first finished and ended it too,
  with -3821 ("Stream was stopped by the system"). A hard link to the program collided as the
  program itself did, and a copy didn't. So each path a
  recorder can run from has a lock file (`flock`), and a recorder that finds its program's path
  taken goes on as a copy at the first path that is free, which it deletes as it ends. A lock on
  the program itself isn't enough: a second build of the same source, renamed over the first,
  let a recorder lock the new file while another ran from the same path. Recorders stopped at
  once finish their files one after another, about 0.5 s apart (macOS 26, Apple silicon).
- A stream's first picture and its word that it captures (`startCapture`'s callback) come in either
  order: the display's first picture came 12 to 24 ms after that word, a window's just before it.
  `stopCapture` before that word fails with -3808 ("Failed to stop a stream that is already stopped
  or does not exist") and the stream captures on. So `video.swift` says `recording` once it has both,
  and the video of one stopped at once is 0.2 s long (macOS 26, Intel Mac). When one of the two never
  comes, the recorder ends once it is told to stop, with status 1 and no file, and says which: "no
  picture came. The display may be asleep", or "the stream never said that it captures" (seen with a
  copy of the helper that ignores one of them). `recordVideo` gives up after 15 s.
- macOS's list of windows, which a recorder asks for before it records, can fail to come. It
  gave no answer within 45 s after about 150 recordings in half an hour, while macOS's
  `systemstatusd` used a whole core (macOS 26, Apple silicon). A recorder that watched its run
  only once it recorded outlived a killed run by as long as that. So `video.swift` watches the
  run from its start, and a recorder that isn't recording yet ends at once.
- ScreenCaptureKit says "The user declined TCCs for application, window, display capture"
  (-3801) also when Screen Recording is allowed: a recorder got it on an Intel Mac whose
  `systemstatusd` was busy after a recording, and whose window lookups timed out (macOS 26). So
  `video.swift` asks macOS whether the permission is there (`CGPreflightScreenCaptureAccess`)
  and names it as missing only when it is. Otherwise its error says that macOS didn't list the
  windows, with macOS's reason, and to try again in a minute (seen with a copy of the helper
  that gets the error in place of the list).
- `recordVideo` and `cli.js video --seconds` refuse a length that isn't a finite number of
  seconds above 0, and so does `video.swift`. The helper took `Infinity`, and only a stop
  would have ended that recording.
- `remote.sh` runs a folder beside the clone or one level down, in git or not. It refuses a
  folder that isn't a repo but holds one, a bare one too, here or on the remote, because its
  sync would delete, on the remote, the repos that this Mac's folder doesn't have. Outside git
  it also refuses a path with `node_modules`, `.venv`, `__pycache__`, or `logs` in it, which a
  sync that starts there would replace, and a folder inside a repo or named `tests`, where it
  would delete the logs still on the remote. It looks at both Macs' folders, as either can hold
  what the other doesn't.
- When Ctrl-C on `remote.sh` kills the local `ssh`, the remote command gets no signal. The
  command runs on, and only the other end of its stdout and stderr is gone. A `cli.js video`
  whose `ssh` was killed stops then, as `video.swift` watches the run's stderr, and leaves a
  whole video.
- `remote.sh` refuses to start (exit 75) while another run of it, or a stopped one's command,
  goes on at the remote, and names that run. The remote's `lockf` holds the lock, so the kernel
  frees it when its holder ends. After Ctrl-C, or a SIGTERM to `remote.sh` alone, the next run
  was refused until the command had ended. With a login slowed by 5 s, `remote.sh` was killed
  while its command's `ssh` connected and another run began: the first command then didn't
  start. After a SIGKILL to a whole run before its command started, the next run went ahead at
  once. `cli.js midi-port` went on there after Ctrl-C and kept every run out until its process
  group was ended, by the line that the refusal gives. A run frozen on this Mac (SIGSTOP) kept
  its lock. One cut off by a lost network or power should keep it until TCP keepalive ends the
  session (7200 s, then 8 probes 75 s apart by `sysctl`), which wasn't waited for (macOS 26, an
  Apple silicon Mac to an Intel one).
- `remote.sh --wait` waits in the remote's `lockf -k` in place of refusing. `lockf` gave the lock
  to its waiters in the order they asked, 8 of them in 3 of 3 rounds and 6 in 1 of 1, and `lsof`
  lists only the holder, not those that wait (macOS 26.7.3 on the Intel Mac of the two). A
  waiter's `lockf` goes on there after its `ssh` is gone, and still gets its turn. So a run has
  to answer when its turn comes, within 30 s, and one that doesn't gives the lock up and runs
  nothing.
- `screencapture` refuses a file name that starts with a dot ("cannot write file to intended
  destination") and still exits 0. It does write a file inside a hidden folder. It also
  exits 0, saying the same on stderr, when the file's folder doesn't exist or can't be
  written, and a file already at the path stays as it was. So `captureWindow` has
  `screencapture` write into a folder of its own in the harness's temp folder, and moves the
  capture to the file only once it is there. A file whose folder is missing or can't be
  written, and a `screencapture` that fails or writes nothing, throw `DeviceUiError` naming
  the file (in the captures folder, by its name there, not its hidden one), `cli.js` exits 1,
  and a file already there is left as it was. A file name that starts with a dot is no
  longer refused, since `screencapture` doesn't write under it (seen with a stand-in for
  `screencapture`, not tried in Live). A read-only
  file in a folder that can be written is replaced. `cli.js capture` killed (SIGKILL) while
  `screencapture` ran left `<name>-capturing-<random>.png` beside the path it was given in 1
  of 4 runs, when the capture was written there; written in the temp folder, a killed run's
  capture stays in that folder, which `relaunch.js` and `quit.js` empty. For a file on
  another volume than the temp folder, where the move fails with `EXDEV`, the finished
  capture is copied beside the file as `.<file's name>.capturing-<random>` and renamed over
  it: a capture to an APFS disk image, made with a stand-in for `screencapture`, left the
  whole file and nothing else in its folder. A run killed during that copy can still leave
  the copy, hidden and not named as a picture; that wasn't made to happen (macOS 26.7.2).
  `startCapture` makes a missing folder first, for `cli.js capture`,
  `plugin-window`, `video`, and `video-frame` alike, and a capture that then fails deletes the
  folders made for it, unless something is in them, such as the part of a video that was
  recorded. A folder that another capture of the same process is being saved to stays, and
  goes when that one fails too. A capture of another process isn't seen, nor one that
  `captureWindow` or `ui.capture` makes at a path of its own. If a failing capture made the
  folder that one is being saved to, and nothing is in it yet, the folder goes and that
  capture fails too (two processes, macOS 26). A folder it can't make throws an error naming
  the file before anything is captured. `captureWindow` called with a path of its own still
  throws on a missing folder.
- `saveCapture` rewords the error of a capture that fails in the captures folder, so that it
  gives the capture's name there and not its hidden one. Any other path in `.unfinished` stays,
  such as that of a video a killed helper left, which `video-frame` can be asked for. An error
  with no message, or one whose message can't be changed, such as a `DOMException`, is thrown
  as it is.
- `ui.capture` crops its capture of Live's window with the helper's `crop`, as a capture of
  a plug-in's editor does. The crop gives its PNG the capture's resolution (144 dpi on a 2x
  display). Without the crop the PNG read as 72 dpi. The crop takes its rectangle in points
  and rounds each edge to a pixel, so a rectangle inside the image can't end a pixel past
  its edge. A device whose frame isn't wholly inside Live's window is refused before
  anything is captured, with an error that names it and says to bring it into view (seen in
  unit tests, not made to happen in Live).
- A video doesn't say its pixels per point, and its frames read as 72 dpi. So `video.swift` writes
  the scale into each video, as a metadata item of its own, and `video-frame` gives its PNG that
  resolution on any Mac. A killed recorder's video has it too (macOS 26).
- `openrsync` with `--remove-source-files`, failing on one listed file it couldn't read,
  copied the other file it was given but didn't delete its source, and exited non-zero.
  `remote.sh` names what it copied, and a later run finds that name already on this Mac.
- `openrsync` (macOS 26) keeps a folder on the receiving side that holds an excluded file, with
  a warning, when `--delete` should take the folder. With the filter `H` in place of the
  exclude, the file isn't sent and `--delete` takes it. `remote.sh` hides Xcode's intermediate
  files that way.
- macOS checks a new program the first time it runs. A new shell script took 0.60 to 0.67 s
  from its start to its first line, and a link to one that had already run took 0.01 to
  0.02 s. On another Mac (Apple silicon, macOS 26.7.2, a load average of 12) it took 0.13 to
  0.22 s, a copy of a script that had run took as long, and a second start or a link took
  3 ms. The checks queue: 20 new scripts started at once took up to 3.4 s.
  The unit tests run their stand-ins through Node or make each one once per file. They passed
  while a stream of new scripts took a median of 2.3 s to start, with the compiled helpers
  cached and with none built.
  `device-ui.test.js` runs its stand-in once before any test times it.

## Tracks and devices

- New MIDI tracks get the devices of Live's default MIDI track template. `createMidiTrack()`
  removes them so they can't alter a recording.
- A property that doesn't apply to a track or a clip raises in the LOM (`fold_state` on a
  track that isn't a group). AbletonOSC answers nil for it, and `trackData()` passes that on
  as null (`fold_state` read null on a MIDI track, Live 12.4.25b1). The harness refuses
  rather than guess: `recordArrangement()` when a track that can be armed reads no `arm`,
  `arrangementClips()` when a clip reads no value for one of its properties, and both when
  a reply isn't whole rows.
- `createTrack()` makes MIDI and audio tracks only and refuses another kind. A return track
  isn't among the song's tracks, so the last of those would be renamed and stripped instead.
- New audio tracks get the devices of Live's default audio track template, as MIDI tracks
  do. `createAudioTrack()` removes them.
- A Max for Live device's parameters arrive seconds after the device. `loadDevice()` waits.
  A Max device with no parameters lists only Device On, and nothing else the harness reads
  (its name, `is_active`, and `class_name`) changes once it has loaded (Live 12.4.25b2). So
  `loadDevice()` can't tell it has loaded. Pass `{ parameters: 0 }`. In Live 12.4.25b2 a Max
  device's parameters were there at the first read, also on the first Max device after a
  relaunch. The version the delay was seen in isn't recorded. The parameters' names are the
  short names, which can repeat within a device. Live lists the visible (automated)
  parameters after "Device On" sorted by long name. `parameterIndices()` uses that order to
  map long names to indices. Stored Only parameters are not in the list and cannot be set.
  The sort order may be Max's `parameter_order` attribute at its default of 0. A device that
  sets it breaks the mapping, and `parameterIndices()` reports the broken mapping.
- The browser lists `.amxd` devices without the extension.
- Live crashes loading an `.amxd` whose patcher has a `project` without a `searchpath`. Max
  reads it unchecked while it builds the device (seen in Live 12.4.25b1).
- A track whose MIDI From source is deleted can no longer be armed or disarmed ("The Track
  in question cannot be armed!"). Delete the recording track before its source.
- Live's input routing list follows a track rename a tick later, and the routing setter
  only logs an unknown name. Use `setInputRouting()`, which waits and checks.
- A From is picked by track name, and reads back as that name whichever of two tracks so
  named it came from (Live 12.4.25b2). So a set holding tracks of an earlier check's names
  records those. `setInputRouting()` refuses a name two other tracks hold, so
  `signalTracks` fails in such a set. Delete the old tracks first.
- Loading a device from the browser selects its track.
- A MIDI source the harness makes (`midi.js`) was a MIDI input within 2 s, Track on by
  default. With Remote turned on for it once, Live keeps that after the port closes and
  reopens and after a relaunch (Live 12.4.25b2).
- `device-ui.js` presses work in MIDI Map and Key Map Mode. The Info View still names the
  control. A press then a CC maps the control. A press then a key, typed with Live in front,
  maps it to the key, and the key toggles the parameter between its ends (Auto Filter, Live
  12.4.25b2).
- The text recognizer, run over Live's whole window, can miss the Info View's title or read
  it wrong while Live shows it plainly. In a Live that had run a device's checks for a
  while, a knob's name read as nothing with MIDI Map Mode off and as a misspelling with it
  on, and read right again after a relaunch. Read from a crop of the Info View's title row
  only, it read right in both modes, every time (Live 12.4.25b2). `device-ui.js` reads the
  Info View from that crop after its hover.
- `-EnableArmOnSelection` is an optional `Options.txt` entry. The rest of this entry applies
  only with it set. With it, the arm follows the selection. While a track is armed,
  selecting another moves the arm to it. With no track armed, selecting a track arms nothing
  (Live 12.4.16, and 13.0b32 on macOS 26, Intel). Putting an instrument or an audio effect on
  a MIDI track armed the track, also with the track selected already: an instrument loaded,
  and an audio effect loaded or moved there from another track. A MIDI effect loaded or moved
  onto a MIDI track armed nothing, and neither did an audio effect put on an audio track
  (Live 13.0b32). `signalTracks` disarms the source track after loading its instrument, or
  `recordArrangement` refuses. Its `restore()` moves the effect back, and then disarms that
  track if it wasn't armed before.
- `/live/view/set/selected_track` once left the selection unchanged, with no error sent or
  logged. After a track had been armed, recorded in the Arrangement (`recordArrangement`),
  and disarmed, setting another track and then `sync()` still read the old track from
  `/live/view/get/selected_track`, and the Detail View still showed it (Live 12.4.16, in
  Arrangement view). The cause is not known.
  `/live/view/set/selected_device` on a device of the wanted track selected that track.
  It didn't happen in 41 selections in Live 13.0b32 (macOS 26, Intel Mac), in both views,
  with a track armed, after recording on it and disarming it, and while recording. There an
  index of -1 selected the last track, also with no error. `selectTrack()` sets the track,
  reads it back, and throws when another is selected. `device-ui.js` selects a device's track
  and the device, then reads the selected track back, before it looks for the device in
  Device Detail or for its plug-in window's button, and throws `DeviceUiError` when another
  track is selected. `/live/browser/load` reads the selected track back, and
  refuses, loading nothing, when the track it selected isn't the selected one.
- A value listener left on a parameter by an earlier session kept sending after its client
  was gone (`stop_listen` answered "Observer not connected"). Its updates arrive on
  `/live/device/get/parameter/value`, the address a `parameter/value` query answers on. So
  every such query returned the listened parameter's value. The `parameters/value` list was
  unaffected. Queries answered right again once the device holding the listener (a Utility)
  was deleted. The harness doesn't guard against such a listener.

## Recording and timing

- AbletonOSC reads its socket once per 100 ms tick (`Manager.tick`) and applies everything
  queued by then, back to back. An OSC set takes effect up to 100 ms after it is sent, and
  two sets sent less than 100 ms apart can land in the same tick. A gap a check times between
  OSC sets is the tick's, not Live's: a Device Off and On timed this way read as Live keeping
  the device running about 100 ms after it was switched off.
- Note times from `/live/clip/get/notes` and `/live/arrangement_clip/get/notes` are in the
  clip's own time. `songNotes()` places an Arrangement clip's notes in song beats, including
  loop repeats.
- Live's note range is a start pitch and a count of pitches: 0 and 127 cover pitches 0 to
  126. A time range is a start and a length, and a note can sit anywhere in a clip's time:
  one placed at -9000 or 20000 beats is kept there. So with no arguments, the note queries
  read every note with `Clip.get_all_notes_extended()`, and `/live/clip/remove/notes`
  removes them by their ids, rather than through a fixed range. On 387 notes at every pitch,
  at times from -9000 to 20000, `get_all_notes_extended()` returned all of them, in a
  Session and an Arrangement clip. It returned them in `get_notes_extended()`'s order, pitch
  then time, the order the callers rely on (Live 12.4.25b2).
- A relocation ends an Arrangement recording. Setting `current_song_time` while Live records
  (or `/live/song/jump_by`) turns Record off and Play goes on from the new place, so the take
  ends at the jump. Read 0.15 s after a jump from beat 4 to 20, `record_mode` was off and
  Play on, and the MIDI take ended at beat 4.4. The same came of `jump_by` 16, and an audio
  take ended the same way (Live 12.4.25b2). `recordArrangement()` throws when Record is off
  after a `during` action or at the end, rather than return a short take. A loop's end
  doesn't end the take. To record across a jump, record in the Session. Fire a clip slot on
  the armed track and relocate while it records.
- Play starts from the start marker, `Song.start_time`. `recordArrangement()` sets it to
  `start` and leaves cue points alone. Setting `current_song_time` while stopped doesn't
  move the marker, Stop while stopped puts both the marker and the song position back at 0
  (both seen in Live 13.0b30), and turning `record_mode` on while stopped starts Play at
  once, so the marker goes first. Don't reach a start through a cue point. In some sets a
  cue point added while stopped snaps to the bar.
- `start_playing` while Live plays restarts Play from the start marker (beat 1.516 jumped
  back to 0.186). When an audio buffer runs between `record_mode` and `start_playing`, the
  take records that buffer before the restart. From sample 129 on, such a take sat one
  buffer (128 samples) late against its file (3 takes of 200, on an Intel and an
  Apple-silicon Mac, Live 12.4.25b2). So `recordArrangement()` sends `start_playing` only if
  `record_mode` didn't start Play.
- While any track's Session clip is active (`playing_slot_index` 0 or more, even with the
  transport stopped), Live starts Play from the bar at or before the start marker. Its bars
  are 4 x numerator / denominator beats from beat 0, and it doesn't see time signature
  changes in the Arrangement. `recordArrangement()` then refuses a start off a bar line,
  naming the bar Live would use. Start on a bar line, stop the clips, or record from 0. Stop
  while the transport is stopped leaves the clip active (measured in Live 12.4.15b7). So the
  Stop `recordArrangement()` sends before Play doesn't make Live start at the marker.
- With Automation Arm on, a parameter changed while Live records (a `during` action) is
  written as automation on the device's track and replays later. `recordArrangement()`
  turns Automation Arm off while it records, or on with `automation: true`, to write
  automation, and puts it back as it was afterwards. Live writes it with no track armed
  (`harness/checks/automation-record.js`, Live 12.4.25b2).
- Live records audio as WAV at the record bit depth (see "Record bit depth" in `README.md`)
  and the audio device's rate, into the set's `Samples/Recorded`, named `<track> 0001
  [<date> <time>].wav`. `file_path` of the Arrangement clip gives the file. The take starts
  at the recording's start: notes at beats 0, 1, and 2 began within 3 samples of their beat
  at 120 BPM. A track whose input is another track's Post FX and monitoring In passes that
  signal without being armed.
- Operator starts a note on the first sample at or after its beat. At 97 BPM, 44.1 kHz, beat
  1 falls at sample 27278.35 and the note began at sample 27279 (Live 13.0b30).
- Overlapping notes of the same pitch in a clip came back shortened once (inferred to be
  Live trimming the overlap). Keep test fixtures free of same-pitch overlaps. The default
  test clip in `device-checks.js` has none, and the harness checks no other fixture for them.

## Plug-ins

- When a plug-in is rebuilt while Live runs, Live keeps playing the build it loaded until it
  relaunches. A check after a fix failed exactly as before until a relaunch, and a run played
  the old build while the first load after a relaunch played the new one. That Live keeps
  the old binary mapped is inferred. A plug-in installed while Live runs is listed only after
  **Settings > Plug-Ins > Rescan** or a relaunch. `relaunch.js --plugin` names the component
  it loaded and when its code was built.
- A plug-in's parameters are DeviceParameters only when it has at most 64. Ableton's help
  documents the `Options.txt` entry `-_PluginAutoPopulateThreshold`, default 64, range 1 to
  128. It was not tried here, as it needs a Live restart. Above 64, Live lists only "Device
  On" (and sometimes "Bypass") until parameters are added in Configure mode. A plug-in with
  more than 64 parameters listed only Device On (Live 12.4.25b1). So `loadDevice()` takes a
  plug-in's count once it has held for a second, even at 1, where a Max for Live device must
  also list more than Device On.
- Live keeps a plug-in's configured parameters in the set. The device's `ParameterList`
  holds 128 pairs of slots, a `PluginFloatParameter` (Id 2i) then a `PluginEnumParameter`
  (Id 2i+1). Each has a `ParameterId` (the AU parameter ID, -1 when free), a
  `ParameterName`, a `VisualIndex` (the order Live lists them in), a `Manual` value, and,
  for enums, a `LastItemCount`. Live puts the parameter at index i of the AU's
  `ParameterList` in pair i, in the slot of its kind, and leaves the other empty (seen for
  a plug-in Live populated itself). Its own population lists them in that order. Filling
  slots that way and reopening the set makes Live list them, settable over the LOM
  (`plugin.js`). When the parameters were filled instead into the first free slot of each
  kind, so that a float and an enum shared a pair, every parameter read back in Live. But
  some floats never reached the plug-in: with one plug-in, one float did not while another did. `Manual` is
  the value Live shows, not read from the plug-in nor pushed into it at load. A float with
  `Manual` below its default showed the `Manual` while the plug-in held its default. For a
  float the value is normalized 0 to 1: AUDelay's 50 % Dry/Wet is 0.5, and its -99.9 to
  99.9 % Feedback at 50 % is 0.75. For one flagged Display Logarithmic it is on a log scale:
  its 10 to 22050 Hz Lowpass at 15000 Hz is 0.95. For an enum it is an item index. Unfilled,
  it reads 0.1234567687. An enum slot left at `LastItemCount` 1 reads every value as 0. An
  unconfigured device keeps a slot named "Bypass" with ID -1 in slot 1. Over the LOM, a
  plug-in float's value is normalized too (AUDelay's Dry/Wet takes 0 to 1, not 0 to 100).
  Its `value_string` is that number, not the plug-in's text: a time parameter read "0.43",
  and in Live 13.0b30 (AU) every float read its bare value. Live's parameter panel shows a
  float's own text, without its unit, only for a parameter set since the set opened. Any
  other shows the bare 0 to 1 value (Live 13.0b30, AU).
- Live's own population can leave parameters out: for AUDelay it listed 3 of its 4 (not
  Delay Time, flagged Not Real Time). Written into the set, Delay Time is listed too.
- `auval -v <type> <subtype> <manufacturer>` lists an AU's parameters with their IDs,
  units, ranges, defaults, and value strings. In "Parameter Type", Indexed and Boolean are
  enums, and Generic, Percent, Seconds, Hertz, and the rest are floats. It lists them clump
  by clump, not in the AU's `ParameterList` order. It gives ranges and defaults as the
  plug-in's display text when the plug-in supplies one (a parameter that is 0 to 1 raw
  prints times in ms and s). So `plugin.js` reads them from the AU instead. The codes are in
  the set file's `AuPluginInfo` as integers. Live's `class_name` for an AU is
  `AuPluginDevice`.
- `Song.move_device` moves a device to another track, keeping the instance: a plug-in kept
  its parameters and state across moves. An effect after an instrument on a MIDI track
  can't take audio input there, so `audio.js` moves it to an audio track.
- While a track's input is silent, Live zeroes a plug-in's output in whole blocks once that
  output is quiet, and the plug-in's reported tail does not stop it. Live 12.4.25b1 (VST3,
  44.1 kHz) did so with a plug-in fed bursts of noise. The recording drops to exact zero in
  runs of 12928 to 13184 samples (about 0.3 s), each starting on a 512-sample boundary. The
  input is silent between bursts then, and the plug-in's output is a decaying tail under
  2e-6 (about -114 dBFS). An offline render matches everywhere else. The plug-in passes its
  output through unchanged, and reporting a tail (0.25 s tried) changed nothing. The level
  is not a fixed floor. In Live 12.4.25b1 (VST3, 48 kHz, 32-bit float), another plug-in's
  recording equalled its offline render to the bit through a 50 ms noise burst and into a
  slow 20 Hz tail with the input silent. Then it read exact zeros where the render read up
  to 6.0e-6 (about -104 dBFS), the largest difference at the same sample (9504 after the
  signal starts) on two runs. A check that skips recorded zeros where the render is quiet
  needs its floor above the loudest output Live has zeroed. The rule Live applies is not
  known.

### What Live reports to a plug-in about the transport

The entries in this section were measured in Live 13.0b30 on macOS 26, on an Intel Mac, with
an AU at 44.1 kHz and a 128-sample buffer. A plug-in reads them each block from the host's
position info.

- While stopped, Live calls the plug-in every block, with "is playing" false. The position
  is the song position: where the transport stopped, or where `current_song_time` set it.
  The start marker doesn't move it: with the marker moved to beat 8 it read 0. So while
  stopped the position doesn't say where Play will start. Stop while stopped puts it at 0
  (see "Play starts from the start marker" in "Recording and timing").
- The first playing block comes straight after the last stopped one and reports the start
  marker exactly (8, 4, and 2.5 tried). Its first sample is the first sample of a
  recording started with that Play.
- While playing, each block's position is the last one's plus the block's length x bpm /
  60 / sample rate, within 1e-9 beats.
- Live doesn't split a block at the loop's end. The block crossing the end at beat 8 ran
  112 samples past it, and the next block reported beat 4.00544. So the plug-in sees the
  wrap one block late.
- Relocating while playing (`current_song_time` or `/live/song/jump_by`) leaves "is
  playing" on, and the next block reports the new position.
- A tempo change while playing reaches the plug-in one block late, and that block's
  advance mixes the old and new tempos.

## Logs and settings

- Places are in `Library.cfg` in Live's preferences folder, one file per Live version. Two
  entries with one `Id` make Live reject the whole file as corrupt, and AbletonOSC then
  doesn't answer. Live renumbers the `Id`s between launches, so an `Id` can't be kept.
  `add-place.js` makes the edit.
- A build copied into a Places folder while Live runs is listed within seconds: 2.2 s by
  `cp` and by `remote.sh`'s rsync, 4.3 s with the display asleep. A Live can also miss a new
  build until a relaunch, for a reason not known.
- Live logs every Max console message to `~/Library/Preferences/Ableton/Live <version>/Log.txt`.
  The version there is without the dated build that a Beta's version adds in parentheses,
  such as `Live 12.4.25b1`. Live appends to the file at each launch after an
  `info: Started: Live <version>` line, as
  `<local time, microseconds>: error: Message from Max:  <text>`. A gen~ codebox that fails
  to compile ("declarations must come before any expressions") leaves a device that loads,
  answers OSC, and outputs silence, with the reason only there. `cli.js max-log` prints
  these messages since a given time or since Live started.
- Live keeps its settings in `Preferences.cfg` in its preferences folder, a binary file
  `settings.js` reads. The file's layout is at the top of `settings.js`, worked out from
  Live 12.2 to 12.4.25b1's files. Bit Depth is `SongPrefData.RecordBitDepth`: 1 is 24-bit
  and 2 is 32-bit float, matched with the takes Live recorded at each. 0 for 16-bit is
  inferred, not seen. Live writes the file when its Settings window closes, not when a
  setting changes: a sample rate changed with Settings open was in the file only once it
  closed. `recordSignal` checks each take's bit depth in its WAV header in case the file
  lags the setting. The file holds the sample rate as
  `SongAgent.AudioInOut.AudioInOutData.SampleRate` (a float, in Hz), named
  `SelectedSampleRate` from the 12.4.15 betas on, outside the `PreferenceMembers` that
  `readSetting` finds.
- Live logs its sample rate to `Log.txt` (`info: Audio In Out: Sample Rate: 48000`) each
  time its audio engine starts: at launch, and within a second of a change in Settings,
  with Settings still open. Changes from 44100 to 48000 and back matched the output
  device's rate. Live 12.4.16 logs the same line. Live starts a new `Log.txt` from time to
  time. Whether it does while running isn't known, and `sampleRate()` throws when the log
  has no such line.
