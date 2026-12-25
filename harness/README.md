# Harness

`harness/` is a Node client for this AbletonOSC fork that drives Live from tests. It has no
dependencies and needs Node 18 or later. See [ADR-0001](../docs/adr/0001-fork-abletonosc.md)
for the design. Paths here assume a clone at `~/dev/ableton-live-test-harness`, with the
projects whose checks it runs beside it.

- `osc.js`: OSC encoding. Integers go out as int32, and other numbers as float32. Wrap a
  value in `float()` or `double()` to choose.
- `live.js`: the client. `connect()` binds UDP 11001, so only one client can run at a
  time. Requests are sent one at a time and wait for their reply. A message on
  `/live/error` fails the request in flight. Setters and methods send no reply. Call
  `sync()` to wait until Live has handled them. Any address in
  [osc-api.md](../docs/osc-api.md) works through `query(address, ...args)` (resolves with
  the reply's arguments) and `send(address, ...args)`, or `get(object, property, ...indices)`
  and `set(...)` for `/live/<object>/get|set/<property>`: `live.set("song",
  "tempo", 97)` sets the tempo. `selectTrack(track)` selects a track, reads the selection back,
  and throws if Live selected another. `on(address, fn)` calls `fn(args)` for every message
  on that address, such as the values a `/live/.../start_listen/...` sends. A listener sends
  its first value at once on the `get` address and nothing on the `start_listen` one, so call
  `on` for the `get` address and start the listener with `send`, not `query`. `off(address)`
  stops it. `deleteTracks(names, from)` deletes the tracks whose names are in `names`, from
  track index `from` on, last first. `dialog()` resolves with Live's open dialog, or null.
  `trackData(...properties)` reads properties of every track in one reply (null for one that
  doesn't apply to a track). `placeClip(track, notes, beats)` puts a clip of notes on a MIDI
  track in the Arrangement from beat 0.
  For plug-ins: `findDevice(name)` (`{track, device}`, refusing unless exactly
  one top-level device has the name), `setParameters(track, device, {name: value})` (a
  string picks a menu item by name; a name two parameters share refuses, giving their indexes
  for `setParameter`), `moveDevice(track, device, target, position)`
  (keeps the instance and its state), `createAudioTrack(name)`, and
  `arrangementAudioFiles(track)`.
- `compare.js`: `compareNotes` compares expected notes with recorded ones, with timing
  errors in ms. Live records at audio-sample resolution, so the errors have a floor of one
  sample: 0.021 ms at 48 kHz, 0.023 ms at 44.1 kHz (Live runs at the audio device's rate).
  Where a beat is a whole number of samples (120 BPM at either rate), an error is 0 or 1
  sample, depending on where Play started against the audio buffer. At other tempos it
  rounds to up to half a sample. Figures under one sample don't tell runs apart.
- `device-checks.js`: the runner for a project's checks of a MIDI device. `main(cases,
  {device, builds, build, longNames, notes, beats, compare, openHooks, onFail, tempo,
  reachMs})` loads the newest `<device> YYYY.MM.DD.N.amxd` in `builds` onto a new track. For
  another naming, `build` names the file: a file name, or a function of the folder that
  returns one. It loads the build from whichever Places folder has it, and refuses, saying
  what to fix, unless exactly one does. It places a clip in the Arrangement there. For each
  case it sets parameters, records the device's Post FX output on a second track, and
  compares it with the case's `expect(ctx)`. Both tracks are deleted afterwards. `--keep`
  leaves them, and `--tempo <bpm>` sets the song's tempo first and leaves it. `--build <file>`
  loads that file of `builds`, such as a scratch build, in place of the newest or of the one
  `build` names.
  Settings use long names when the project passes `longNames`, a function of the build file
  that returns every visible parameter's long name (needed when short names repeat).
  Otherwise they use Live's short names. `compare: {edgeBeats}` skips notes near the start
  and the stop, for a device whose first notes are late by design. Durations are compared
  only with `compare: {durationToleranceMs}`. Set it for a device whose note lengths matter.
  The case shape, the options, and `ctx` are described at the top of `run()`.
  A case's `during` actions run while Live records. Each gets the song time just before and
  after it, a window about one AbletonOSC tick (100 ms) wide. A `{beat, set: {name: value}}`
  entry sends the change without waiting, so the window brackets only it. An action that
  syncs or sleeps widens it. `reachMs` is how long after a `during` window a change may
  still reach the device (default 50 ms). With `grid`, a case fails when its change may have
  crossed a grid line, because the step it hit is then unknown. The grid step must be well
  over one tick plus `reachMs` (about 250 ms), or every run fails.
  `buildScript(file)` reads the [v8] script out of a build, so expected notes can come from
  the very build loaded. `latestBuild(folder, device)` finds the newest build. `clipNotes()`
  is the default test clip.
- `plugin.js`: makes every parameter of an Audio Unit effect a DeviceParameter, without
  typing into Live (ADR-0003). `buildPluginSet(name)` makes a set whose one track holds the
  installed effect named `name` with all its parameters DeviceParameters (see
  [live-notes.md](live-notes.md)). It makes it from the fixture `sets/au-plugin.als`, a
  stateless AUDelay with every slot free and Main silent like that of `empty.als`.
  `sets/make-au-plugin.js` remakes the fixture in Live when the set format changes.
  `buildPluginSet` finds the component by name in the Info.plists under
  `~/Library/Audio/Plug-Ins/Components`, `/Library/Audio/Plug-Ins/Components`, and
  `/System/Library/Components`. It needs exactly one effect, or it refuses. `AUDelay` works
  with no plug-in of your own. It reads the parameters from the AU itself, in its
  `ParameterList` order, with `au-parameters.swift`. That helper is built with `swiftc` on
  first use and kept in the system temp folder's `ableton-harness-tools`, where each new
  build of a helper deletes that helper's builds unused for 7 days. `buildPluginSet` has
  `auval -v` validate the plug-in, and starts each parameter at its default, the plug-in
  with no saved state.
  `checkPluginLoaded(live, name, parameters)` checks that Live lists them all and runs the
  plug-in itself, not a stand-in: an enum's value string must be the plug-in's own.
  `exposePluginParameters(live, name)` returns the plug-in if the open set already holds it
  that way. Otherwise it opens such a set in the running Live, behind other windows, and the
  song becomes the fixture's, at 120 BPM. It resolves with `{track, device, parameters,
  file}`. It refuses to replace a set the harness didn't make (one outside its temp folder),
  since opening discards unsaved changes. After a relaunch, `relaunch.js --plugin <name>`
  starts Live on the set instead.
  `buildPluginSet` refuses instruments (`aumu`) and VST3 plug-ins. Instruments are untested,
  and VST3 parameter IDs need a VST3 host to read.
- `audio.js`: measuring an audio effect's output. `signalTracks(live, {track, device,
  notes, beats, instrument, bitDepth})` adds a MIDI track, `harness-signal`, that plays
  `notes` in the Arrangement on Operator, or on another instrument that `instrument` names as
  `[root, item]`. It moves the effect onto an audio track of its own, `harness-plugin`, fed
  by that track. It adds `harness-dry` and `harness-wet` to record the signal and the
  effect's Post FX output. Its `restore()` moves the effect back to where it was, deletes
  the four tracks, and disarms the effect's track if that armed it. `signalTracks` refuses in a set that already holds a `harness-signal` or
  `harness-plugin` track, as one saved with a rig in it does.
  `recordSignal(live, rig, {start, length, during})` records both (through
  `recordArrangement`, so `during` actions work) and resolves with `{dry, wet,
  sampleRate, files, windows}`, one `Float32Array` per channel. Sample 0 is the recording's
  start, `start` in song beats, in both takes. `recordedSamples(live, track)` reads a
  track's last recorded clip. A check that needs float passes `bitDepth: 32`.
  `signalTracks` then refuses before adding tracks unless Live records at 32-bit float, and
  `recordSignal` refuses a take that isn't (see "Record bit depth" below).
- `wav.js`: `readWav(file)` reads a WAV file into `{sampleRate, bits, float, channels}`, with
  samples scaled to -1..1. It reads PCM at 8, 16, 24, or 32 bits, or float at 32 or 64 bits.
- `midi.js`: MIDI into Live as from a controller (ADR-0018). `openMidiPort()` opens the
  harness's own MIDI input port, `Harness`, and resolves with `cc(channel, controller,
  value)`, `noteOn(channel, pitch, velocity)`, `noteOff(channel, pitch)` (channels 1-16,
  each resolving once the message is sent), and `close()`. With MIDI Map Mode on
  (`setMidiMapMode`, `macos.js`), a press on a control (`device-ui.js`) and a CC map the
  control to that CC. With it off, the CC sets the control. A key is mapped the same way in
  Key Map Mode, and pressed with `typeInLive`. `midi.js` needs Remote on for the port ("What
  Live needs").
- `macos.js`: what the LOM can't do, through Live's menus with AppleScript. It saves
  (`saveSet`), saves as (`saveSetAs`), and opens a set (`openSetAndWait(live, file)`).
  `openSetAndWait` opens the set behind other windows. It stops the transport first, answers
  "Save changes?" and "This action will stop audio?", and resolves once the set has loaded.
  `macos.js` also sets Key Map and MIDI Map Mode (`setKeyMapMode`, `setMidiMapMode`), and
  reads the name of the step Edit > Undo would undo (`undoName`). `tempFolder(prefix)` makes
  a folder in `<system temp>/ableton-harness/`, where every set the harness saves goes.
  `relaunch.js` and `quit.js` empty it.
- `device-ui.js`: presses a device's controls with real mouse events (ADR-0004), and
  captures its panel. It does the same in a plug-in's own window (ADR-0008). Its clicks, with
  the asking and the overlay below, are **harness-computer-use**.
  On the machine `local.json` names as `clickHost` it clicks at once. On any other, a run's
  first press builds the click helper and the overlay, if they aren't built, then shows a
  dialog, and the run clicks only after Allow. Don't Allow or no answer in 2 minutes throws
  `DeviceUiError` (ADR-0006). From Allow until the run's process ends, the overlay
  (`computer-use-overlay.swift`) shows that the run may take the pointer: a breathing purple
  glow in from the screen's edges, and a pill naming the run. A notification says when the
  run has ended.
  Stop on the pill, or the stop key, takes the mouse back. How Stop works is in
  [ADR-0012](../docs/adr/0012-stop-a-run-from-its-pill-whatever-fails.md),
  [ADR-0015](../docs/adr/0015-keep-the-pill-up-while-a-stopped-run-ends.md), which replaces
  part of ADR-0012, and [ADR-0017](../docs/adr/0017-stop-a-run-with-a-key-too.md). Stop
  removes the run's click token, without which the run and its click helper don't click. The
  glow goes at once, and the pill stays, its button reading Stopping, until the run's process
  has ended. A run still going 10 s after Stop is left running, and the notification says
  so. If Stop can't remove the token, it signals the run instead. The glow then stays until
  the run has ended, and a run still there 10 s after the signal is killed. A killed run
  cleans nothing up.
  For a check, Stop means this. The press under way stops, with a button it holds released,
  and throws `DeviceUiError`, as do the run's later presses. So a check fails at the press
  that throws and still cleans up. After the signal, it has 10 s to clean up and end. If only
  the press's release was left, the click or the drag has happened. `error.done` is `true` on
  that press's error, and set on no other, so a check that must undo what a click did reads it in its cleanup. A stopped run
  doesn't bring Live to the front, so a capture of a plug-in's window throws too.
  The stop key is Control-Option-Command-Space (⌃⌥⌘Space), which the pill shows before its
  Stop and the dialog names. While the overlay runs, no app gets that key, Live included,
  nor the same key with Shift, which the overlay claims too for a press that comes while the
  helper holds Shift for a Shift-click (ADR-0019). A
  run whose overlay couldn't claim the key, or can't show, or goes while the run goes on and
  wasn't stopped, says so on stderr in a line starting `warn harness-computer-use`, and
  clicks on. When the overlay couldn't be built, the dialog says that nothing on screen will
  show that the run may take the pointer, and that there will be no Stop and no stop key.
  The dialog, the pill, and the notification name a check in `tests/live/` as
  `tests/live/<check>.js`, and another script by its file. They don't name code run with
  `node -e` or given on stdin.
  The calls for a Max for Live device:

  - `openDeviceUi(live, {track, device, build})` takes the controls from the `.amxd`.
  - `ui.press(name)` or `ui.press(tabName, item)` clicks. With `{ double: true }` or
    `{ shift: true }` after them, it double-clicks or Shift-clicks (ADR-0019). Stop between a
    double-click's clicks ends it with the first made, its error saying `done`.
  - `ui.press(name, {double: {ms, right, up, clicks}})` (with `item` too for a tab) is a
    double-click whose second press comes `ms` after the first release (a whole number, 1 to
    2000), `right` and `up` points from the first press (fractions allowed, at most 20 either
    way, 0 if not given), and carries click count `clicks` (1 or 2, 2 if not given)
    (ADR-0023). It is for a view that tells a double-click by its own reading of time and
    distance. The Info View is checked over the control only, and both points are checked
    topmost before the first click. It resolves with `{gapMs, clicks}`, the time the helper
    measured from the release to the press and the count; a check that rests on that time
    asserts on it. The first click holds the button 70 ms, so from press to press is about
    70 ms more. The harness doesn't model the count macOS would give a person's press at
    that time and distance. Stop between the clicks ends it with the first made, its error
    saying `done`. A window over the second point after the first click refuses the second
    press; that error has no `done`, and says that the first click had happened.
  - `ui.drag(name, {up, right})` turns a control by dragging it that many whole points with
    the button down, in one move (ADR-0013). A fraction of a point throws `DeviceUiError`.
    Auto Filter's knobs turn one of their 126 steps per point up. A Max for Live number box
    moves in 2-point steps, and the distances to drag it by are in `live-notes.md`. A drag
    that stays under 4 points from the press, or has no vertical part, is refused on a
    `live.numbox` or a `live.dial` of a build, which ignore it.
  - `ui.drag(name, {up, right}, {hold, then: {up, right}})` is a held drag (ADR-0021). After
    that move it keeps the button down and the pointer still for `hold` ms (a whole number, 1
    to 2000), then moves `then` further before the release. It is for a view that acts on
    what happens while the button is down. The second drag event goes to the press point plus
    both moves. Stop during the hold brings the button up at once with no second move, its
    error saying `done`. A knob of one of Live's devices counts both events from the press
    point, so it turns further than both moves.
  - `ui.drag(name, {up, right}, {after: {click, ms}})` clicks the control `click` first, then
    presses `name` `ms` after that click's release (a whole number, 1 to 2000) and drags it,
    held too when `hold` and `then` are given (ADR-0022). It is for a view that reads a press
    soon after a click, near it or not, as part of a double-click. Both controls need an Info
    View title, and both are checked before the click. The press carries click count 1, and
    no hover comes before it, only one pointer move. It resolves with `{gapMs}`, the time the
    helper measured from the release to the press; a check that rests on that time asserts
    on it. Stop after the click ends the gesture there, its error saying `done`. A window
    over the drag's point after the click refuses the drag; that error has no `done`, and
    says that the click had happened. A drag after a click on its own control is refused.
  - `ui.choose(name, item)` opens the menu a control opens (a chooser) and clicks the one row
    that reads `item` (ADR-0014). If no row or more than one row reads `item`, or anything
    else fails once the menu's control was clicked, it closes the menu with Escape. After
    Stop it types Escape only once no modifier key is held, since the stop key's modifiers
    may be (ADR-0017). It waits 2 s at most, and leaves the menu open with a warning if one
    still is. A capture of the menu that isn't its width at a whole number of pixels per
    point fails the choice, and closes the menu, before any row is clicked (ADR-0024).
  - `ui.text([x, y, w, h])` resolves with the lines shown in that part of the panel, in
    device units.

  A press looks for the panel again and brings Live to the front. It throws `DeviceUiError`
  without clicking unless the screen is unlocked, Live's main window is on top at the point,
  and the Info View names the control. It finds the panel from the device's frame in Device
  Detail, which Accessibility gives (ADR-0020). It needs the Info View and Device Detail
  visible, and Live at 100% zoom. The device must be in view, with its name unique on its
  track. The `.amxd` must be unfrozen, and the control must have an `annotation_name`. A
  `live.tab` must be a single column. Most of a press's time goes to reading the Info View
  from a capture. `press` resolves when the click is sent, so read what it did from Live.
  Any other device or plug-in, with its controls in Live's device view and not in its own
  window, is pressed at measured points (ADR-0007):
  `openDeviceUi(live, {track, device, controls, width})`, with `controls` as
  `{name: {x, y, info}}`. Each control has its centre in points from the panel's corner at
  100% zoom, and the Info View title expected over it. With neither `build` nor `controls`,
  the points come from the harness's own measurements (`MEASURED_DEVICES`, by class name):
  Auto Filter's knobs, named as its parameters (`Frequency`, `Resonance`, `Dry/Wet`, and the
  others).
  `ui.capture(file)` saves a PNG of the device, title bar and frame included, from a capture
  of Live's window. Its width comes from the build, the measured device, or `width`. A
  device whose frame isn't wholly inside Live's window throws `DeviceUiError`, which says to
  bring it into view.
  A plug-in's own window, where its editor opens (ADR-0008):
  `openPluginWindow(live, {track, device, size, controls})` selects the device and opens the
  window if it isn't open, through Accessibility, with no pointer. It resolves with an object
  with the methods below. Opening or closing the window, like a press, a text read or a
  capture of a device's panel, selects the device and its track first, and throws
  `DeviceUiError` if Live leaves another track selected.

  - `press(name)` clicks a control. Any option but `{right: true}` throws.
  - `press(name, {right: true})` right-clicks a control: the right button pressed and
    released 70 ms later, after the same checks (ADR-0024). A menu it opens stays open, so
    open a context menu with `contextMenu` instead.
  - `contextMenu(name, item)` right-clicks a control and clicks the one row of the context
    menu that opens that reads `item`, as `ui.choose` does (ADR-0024). The menu is a native
    one (`NSMenu`), a window of its own over the editor. The call waits 2 s at most for it,
    reads its rows from a capture of its part of the screen, and, whatever fails once the
    right-click was posted, closes the menu with Escape, after Stop as `ui.choose` does. A
    menu drawn inside the editor isn't found. Read what the row did from Live afterwards, and
    poll for it: a row's parameter can take a second or more to read back (`live-notes.md`).
  - `contextMenu(name, {hold})` right-clicks a control and keeps the context menu that opens
    open until `hold` ms (a whole number, 1 to 10000) after the right-click's helper returns,
    clicking no row. Then the helper, if the menu is still open and Live in front, posts
    Escape and waits 2 s at most for the menu to go (`close-menu`). It resolves with
    `{openMs}`, the time from that return to the Escape, which a busy Mac makes longer than
    `hold`: a menu first seen after that time is closed at once. A menu that closed during
    the hold fails the call, as one does that another app closed by coming to the front
    (`live-notes.md`). Stop during the hold ends it at once and closes the menu.
  - `drag(name, {up, right})` turns a control (ADR-0013). Plug-in windows are mainly what
    dragging is for, as Live's own devices are set over OSC. It makes one move only, and a
    held drag throws.
  - `dragFile(name, {track, scene})` drags the file a control offers onto the empty clip
    slot of `track` and `scene` (indices) in the Session view (ADR-0025). The control must
    start the system's drag session on a drag of a few points, as a JUCE component's
    `mouseDrag` that calls `performExternalDragDropOfFiles` does. The helper presses, moves 8
    points toward the slot, waits up to 1 s for the session's window, then moves to the slot,
    stays there 250 ms and releases. It throws, with the button released on the control, if
    no session starts. A slot that holds a clip, or whose track shares its name with another
    track, is refused before the pointer moves. The slot is found by the Accessibility title
    Live gives it, from the track's and scene's names, and is refused unless exactly one empty
    slot has that title,
    in view, with Live's main window on top at its centre. Live opens a plug-in's window over
    the Session view, so a wide editor covers the first tracks' slots: a slot under it is
    refused with an error that says so. Move the window clear first with `moveTo`.
    Whatever stops the drag before its drop, Stop included, cancels the session with Escape,
    so nothing is dropped. It resolves once the session has ended. Read the clip from Live
    (`has_clip`, the clip's `file_path` and `length`), polling briefly. The Arrangement isn't
    a target.
  - `moveTo({x, y})` moves the window so that its top left is at `x`, `y`, whole points from
    the screen's top left, through Accessibility, with no pointer (ADR-0026). It brings Live
    to the front and resolves with where the window and its editor then are
    (`{x, y, w, h, editor: {x, y, w, h}}`). After Stop it throws and moves nothing, also when
    Stop comes while it waits for the window. A place where the window wouldn't fit on screen
    is refused, moving nothing, and a window that ends anywhere else, as macOS keeps it below
    the menu bar, throws, saying where it is. To clear a clip slot for `dragFile`, put it at
    the bottom right of `liveMainWindow()`, left of which are the tracks a check makes.
  - `capture(file)` saves a PNG of the whole editor, without Live's title bar.
  - `close()` closes the window.

  `size` is the editor's `[w, h]`, and `controls` is `{name: {x, y}}`, each control's centre.
  Both are in points from the editor's top left. The editor is all of the window below Live's
  title bar, whichever of its parts Accessibility shows. The title bar's height is read from
  the window's close button, and a window without one is refused. Live shows the window only while it is in
  front with the display on, so `press` and `capture` wake the display and bring Live to the
  front. `capture` gives the front back. A press throws `DeviceUiError` without clicking
  unless the screen is unlocked, the editor is `size`, the point is inside it, and the
  plug-in's window is on top at the point. There is no Info View to confirm the control. A
  moved point clicks another control of the plug-in, so take the evidence from Live. A press
  needs `size`, and opening and capturing don't.
  How to measure a plug-in's points is in
  [writing-checks.md](../skills/verify-ableton/writing-checks.md#measure-a-plug-ins-points).
- `video.js`: a video of Live, for proof of something that changes over time (ADR-0016),
  for any project's checks as for the harness's own. A fixed state needs a still
  (`captureWindow`, `ui.capture`). `recordVideo(file, {window, screen, seconds})` records
  Live's main window, another of Live's windows by its id (from `liveWindows`), or with
  `screen` the whole main display. It records to `file`, a `.mov`, making its folder and
  replacing a file there. With no `file`, it records to a new file in the captures folder
  (`captures.js`). It resolves once the recording has started, with
  `{file, pid, stop(), done()}`. `pid` is the recording helper's. `stop()` ends the
  recording now, and `done()` waits for it to end by itself. Both resolve with
  `{file, seconds, bytes}`, the video's length and size, `early`, the reason, when it ended
  before it was stopped, and `window`, below. A window recording ends when its window closes (a
  relaunch of Live closes the main window).
  A window is recorded alone, as `captureWindow` captures it: behind other windows, without
  the overlay's glow and pill, and without the menus, dialogs, and other windows that open
  over it, each a window of its own. One attached to it as a child window (AppKit's
  `addChildWindow`) shows with it. The screen has everything on it, those, the glow, the
  pill, and other apps included. The pointer shows in both.
  A recording keeps its window in the picture, wherever that goes, and `window` says what it did
  to it. It is left out when it did nothing:

  - `movedOntoDisplay`: the window was partly off its display, and was moved onto it before the
    recording. `resizedToFit`, `[w, h]` in points, says that it was also made smaller. `putBack`
    says whether it is back where it was. It isn't when something else moved it meanwhile. With
    several recordings of the window at once, only the last to end puts it back and says so. A
    window that outgrew its display during the recording is made smaller and put back too.
  - `cut`: it is too large for its display and can't be made smaller, or can't be moved onto it, so
    the video has only what the display shows, or the last picture while that is nothing. A window
    that no display shows as the recording starts, and that can't be moved, can't be recorded.
  - `followed` and `resized`: how many times it moved or changed size. The video keeps its size, so
    a window that changed is scaled whole into it, with black beside it.
  - `notFollowed`: macOS refused to record the window where it moved to, and why. The video stays on
    its last picture.
  - `movedBackOntoDisplay`: how many times it was moved back after it left its display.
  - `broughtBack` and `hidden`: how many times it was told to show again after it was hidden,
    minimised or on another Space, and for how many seconds it was hidden. The video stays on its last
    picture meanwhile. Bringing it back can bring Live to the front. That is done 3 times at the
    most, one before the recording included, and after that the video stays on its last picture
    until the window shows again.

  Moving a window and showing a minimised one need Accessibility for the terminal app. Without
  it, a window that is partly off its display is recorded as `cut`.
  It records H.264 at up to 30 frames a second, at 1 Mbit a second on average, or 0.12 bits a
  second for each pixel if that is more. Measured with Live playing on a 2x display on an Intel
  Mac, that is about 0.1 MB a second for Live's window, a plug-in's, and the display alike. So a
  recording of the default 10 minutes is about 60 MB, also with Live idle.
  Several recordings can run at once, 21 at most. Each after the first runs from a copy of the
  helper, deleted as it ends.
  It builds the helper first, then wakes the display, and keeps it on while it records. A
  display that sleeps leaves the video on its last picture. The recording stops at the first
  of these:

  - after `seconds`, a finite number above 0 (10 minutes if not given)
  - on `stop()`
  - when the run's process ends, however it ends
  - when the run's stderr is a pipe or a socket, once nothing reads it any more, as when the
    ssh session of a run on the remote ends. The run itself goes on, and the result doesn't
    say why the recording stopped.

  A recorder still waiting for macOS's list of windows by then ends at once, with no file.
  A run whose stderr goes to a process still reading it, such as a check that started the
  run, records on. The file is whole each time. A run that fails or is killed still leaves
  the video up to then, and need not wait for it. A helper killed itself leaves a file that can
  be read, without about its last half second, or up to 1.5 s of a picture that stands still. One it was writing in the captures folder stays there under its hidden name, in
  `.unfinished`, until the folder's prune deletes it (`captures.js`). The helper runs in a
  session of its own, a process group with no terminal, so Ctrl-C on the run doesn't reach
  it. The run stops it. A plug-in's own window shows only while Live is in front (ADR-0008),
  so recording it brings Live to the front whenever another app takes it, up to the 3 times.
  `videoFrame(file, seconds, png)` saves the frame the video shows at that time. It resolves
  with `{file, at, w, h, seconds}`, where `seconds` is the video's length. `videoFrame` is
  how an agent, which can't watch a video, sees what a video shows. With no `png`, the frame
  goes to the captures folder, named as other captures are: the time, then
  `<video's name>-<seconds>s.png`. The PNG has the resolution of the display recorded (144 dpi
  at 2 pixels per point), as a still has. Both need macOS 15 or later, and are refused below it
  with that reason. The helper (`video.swift`) is built with `swiftc` on first use, as the
  click helper is. A recording also needs what "What Live needs" lists for it.
- `captures.js`: where a capture given no path goes, from `cli.js`'s `capture`,
  `plugin-window`, `video`, and `video-frame`, and from `recordVideo` and `videoFrame`. Such
  a capture goes to the captures folder, `ableton-harness-captures` in the system temp
  folder. That folder is apart from the harness's temp folder that `relaunch.js` and
  `quit.js` empty. A capture there is named by the local time and what it shows. Every
  capture they make goes through `startCapture`, given a path or none. `captureWindow` and
  `ui.capture` take a path. Code that saves one of their captures uses
  `saveCapture(file, { name, ext }, write)`, with no `file` for the folder. A capture is
  proof to show once, not part of a project, so no project keeps a folder or a `.gitignore`
  line for one.
  macOS doesn't clear unused files from that temp folder within days. On macOS 26, whose
  clean-up (`dirhelper`) is set to 3 days, files more than 3 days old by both their times
  were still there after its daily runs. So each capture saved there deletes, once it is
  saved, the captures there older than 7 days. A capture left there lasts until a capture
  is saved more than 7 days after it. Two captures of one thing named in one millisecond get
  `-2`, `-3` after the name, and no capture given no path replaces a file.
  A capture is written in the folder's hidden `.unfinished` folder and moved out once it is
  finished, a video by its helper. So a file in the captures folder itself is whole.
  `.unfinished` is a folder because `screencapture` refuses a file name that starts with a
  dot. A path the caller gives outside the folder is used as given, its folder made if it is
  missing, and nothing deletes it. A capture that fails deletes the folders made for it that
  are still empty, once no other capture of its process is being saved there. The error of
  one that fails in the captures folder gives its name there, not its hidden one. A path
  inside the folder follows the folder's rules. A capture of Live's window
  (`captureWindow`, `cli.js capture`) is written in the harness's temp folder and moved to
  its file once whole. A run killed while it captures leaves it in that temp folder, which
  `relaunch.js` and `quit.js` empty, and nothing beside the file. Only for a file on another
  volume than the temp folder is the whole picture copied beside it first, as the hidden
  `.<file's name>.capturing-<random>`, and a run killed during that copy can leave it there.
  `node harness/captures.js finished` lists the folder's finished captures, for `remote.sh`.
- `doctor.js`: a read-only check that Live is ready to be driven. Run it first. What it
  checks and what to do about each line are in the
  [`verify-ableton` skill](../skills/verify-ableton/SKILL.md).
- `relaunch.js [--kill] [--suite | --app <path>] [--plugin <name>]`: quits Live if it runs
  and starts Live again. It starts the Live named by `--app <path>`, else Ableton Live 12
  Suite with `--suite`, else `"app"` in `local.json`, else the Live that was running, else
  the only one in `/Applications`. It refuses to guess between several. It checks that the
  Live exists before quitting anything.
  Live starts behind other windows, not on the user's template but on a fresh copy of
  `sets/empty.als`. That set has one MIDI track, unarmed, no devices, no returns, nothing on
  Main, and Main at -inf dB so runs are silent. Recordings take tracks' Post FX, before
  Main. The set was saved by Live 12.4.25b1 and opens in Suite 12.4.3.
  `relaunch.js` answers "Save changes?" with Don't Save and "delete the temporary files?"
  with Delete. It kills Live if Live is still running 10 s after the quit or the last answer
  (`--kill` kills at once). After a kill, or when it finds that Live crashed, it moves Live's
  recovery data into the preferences folder's `Crash` folder, so Live starts without asking
  to recover. Once the old Live has exited, it deletes that Live's Temp Projects and empties
  the harness's temp folder. It stops at any other dialog, leaving it open.
  Live puts a downloaded update in place after it quits. If that is under way when
  `relaunch.js` is about to start Live, it waits up to 60 s for it to finish, and says so. If it
  takes longer, `relaunch.js` fails without starting Live. An update that begins only after
  that look is missed. Live can then stop at a message that an update is in progress, which
  `relaunch.js` names, stopping with it open: run it again once the update is done. Or Live
  starts and that update isn't installed this time. Reading that message needs Screen Recording
  for the terminal app.
  Once Live is up, it creates and deletes an audio and a MIDI track (`warmUp`). Live's first
  track after it starts loads the plug-ins of the user's default track. Loading them held
  Live for over 2 s, long enough for a check's next get to time out. `relaunch.js` holds UDP
  11001 throughout.
  With `--plugin <name>`, Live starts instead on a set holding only the Audio Unit effect
  named `name` on track 0, every parameter listed (`buildPluginSet`, checked with
  `checkPluginLoaded`). Its last line names the component and when its code was built
  (`builtAt`), since Live plays the build it loaded until it relaunches. The set is built
  before Live is quit, so a plug-in that can't be found or read leaves Live running as it
  was. Any other option is refused, and so is `--suite` with `--app`.
- `quit.js [--kill]`: quits Live and leaves it quit, for when the user asks for that. It
  stops Live as `relaunch.js` does: the same answers, the same kill after 10 s, `--kill`
  killing at once, and a stop at any other dialog. Then it moves Live's recovery data aside,
  deletes its Temp Projects, and empties the harness's temp folder. It holds UDP 11001
  throughout, so it refuses while another client runs. Any other option is refused.
- `add-place.js <folder> [--suite | --app <path>] [--remove]`: adds a folder to Places in
  `Library.cfg`, for the Live `relaunch.js` would start with those options. It refuses while
  Live runs and does nothing if the folder is already there. Places are told apart by path,
  so any number can be named `builds`. With `--remove` it takes that folder's entry out
  instead, leaves the rest of the file as it was, and does nothing if the folder isn't there;
  the folder needn't exist any more. Live shows the change when it next starts. Any other
  option is refused, and so is `--suite` with `--app`.
- `max/hook.js`, `live.openHooks()`, and `live.waitForHook()`: the test hook of
  [ADR-0002](../docs/adr/0002-test-hook.md), for reading what a development build of a
  device reports (status line, check results) over UDP 11002. Take the time before the
  action and pass it as `since`: `const since = Date.now(); live.setParameter(...);
  await live.waitForHook("check", { since })`.
- `tools.js` and `amxd.js`: shared by the modules above.
  `run(cmd, args, {env, started})` runs a command, in the environment `env` if one is given.
  It hands the command's process to `started` if one is given, for a caller that may have to
  signal it.
  `helperBinary(source)` compiles a Swift helper once per version of its source into
  `ableton-harness-tools` in the system temp folder. After each build, it deletes that
  helper's other builds there unused for 7 days. A build counts as used when a process of
  this checkout found it, which marks it the first time, or ran it, by the later of its
  access and modification times. An older checkout of the harness doesn't mark the builds
  it finds, so one it has found but not yet run can be deleted under it.
  `escapeXml(text)` escapes text for XML. `patcherChunk(bytes)` finds the patcher in an
  `.amxd`.
- `ready.js`: `whenSaid(child, pattern, {streams, ms, late})` waits for a program to say that
  it is ready, for `video.js` and the harness's checks.
- `user-session.js`: runs a command where it sees the user's own Audio Units. A process
  started over ssh can't reach the user's component registrar. So outside the GUI session,
  the command runs as a one-shot launchd job in the user's GUI domain (`launchctl bootstrap
  gui/<uid>`, no root needed). Its output and exit status come back through files.
- `settings.js`: Live's settings, read from `Preferences.cfg` without touching Live's
  window. `recordBitDepth()` resolves with `{bits, float}` (16, 24, or 32 and float).
  `requireRecordBitDepth(bits)` rejects unless Live records at `bits`, with a message
  saying what to ask the user. A check that records but isn't on `audio.js` calls it before
  setting up its recording. `sampleRate()` resolves with `{rate}` in Hz, read from Live's
  log (`Log.txt`). `requireSampleRate(rate)` rejects unless Live runs at `rate`, the same
  way. A check that needs a sample rate calls it before recording.
- `log.js`: Live's own log. `maxMessages({since})` resolves with the Max console messages
  (`{at, level, text}`) Live logged from `since` (ms timestamp or Date) on. Take the time
  before a run and read them after it, to see why a device that loaded and answers OSC
  does nothing.
- `run-log.js`: saves each run of a project's check in `tests/live/` in that project's repo,
  one file per run in `tests/live/logs/` ("Running"). `connect()` starts it. Only a script
  inside a `tests/live/` folder is logged, and no `node -e` script. A log that can't be
  written never fails the check.
- `cli.js`: `node harness/cli.js ping | reload | query <address> [args] | send <address> [args] | notes <track> <clip> [--arrangement] | song-notes <track> | max-log [since] | windows | capture [<png>] [--window <id>] | plugin-window <track> <device> [<png>] | video [<file.mov>] [--seconds <n>] [--window <id> | --screen] [-- <command...>] | video-frame <file.mov> <seconds> [<png>] | midi-port [--seconds <n>]`.
  `max-log` reads Live's log, not OSC, so it runs beside a check, except on the remote, where
  `remote.sh` starts no second run beside one. `since` is ms or a local
  time such as `2026-10-31T11:18`, and defaults to Live's start. `windows` lists Live's
  windows on screen with their layer (`liveWindows` in `device-ui.js`). A dialog or a panel
  is a window of its own, and so is a plug-in's window (layer 3), listed only while Live is
  in front. `capture` saves a picture of Live's main window, or with `--window <id>` of one
  from that list, taken with Live behind other windows (`captureWindow`). Both need Screen
  Recording for the terminal app, and Automation for System Events. They wake the display
  first, as `macos.js` does. `plugin-window` opens a plug-in's own window if it isn't open
  and saves a picture of its editor (`openPluginWindow`), bringing Live to the front while it
  captures. It also needs Accessibility.
  `video` records Live's main window, a window from `windows` with `--window <id>`, or the
  main display with `--screen` (`recordVideo`). It says `recording <file>` on stderr once it
  records, and nothing before that line is in the video. Then it records until the command
  after `--` ends, the `--seconds` given, Ctrl-C, or SIGTERM, for 10 minutes at most without
  `--seconds`. It prints `{file, seconds, bytes}`, with `early` when it ended before it was
  stopped. With a command, the command runs in a session of its own with no input. Each
  Ctrl-C, SIGTERM, SIGHUP, or SIGQUIT that `video` gets reaches the command's whole process
  group once, as a terminal's would. The recording goes on until the command has ended, and
  `video` exits with the command's status, adding it as `status`. A recording that fails as
  it stops is reported as `error`, with the status kept. What the command leaves running in
  its group gets SIGTERM as the command ends, or as `video` ends first, unless a signal that
  `video` doesn't handle ends it (SIGKILL, SIGUSR2, an abort).
  `video` needs no OSC, so it runs around a check, which is the way to record one. From a
  project's repo, run `node ~/dev/ableton-live-test-harness/harness/cli.js video -- node
  tests/live/<check>.js`. `video-frame` saves the frame a video shows at a time, in seconds
  (`videoFrame`). Given a file, `capture`, `plugin-window`, `video`, and `video-frame` make
  its folder if it is missing. Given no file, they save to the captures folder
  (`captures.js`). Each prints the file's path. `midi-port` holds the `Harness` port open
  until Ctrl-C, or for the seconds given.
- `checks/record-roundtrip.js`: checks the recording path and the note addresses. It adds
  two tracks, records one's clip into the other through MIDI routing, and compares both the
  clip's notes read back (`songNotes()`) and the recording with the notes the clip plays.
  Then it reads the Session clip the Arrangement clip was copied from, and removes its
  notes, with no arguments, and deletes the tracks. The clip holds notes at pitches 0 and
  127 and two outside the clip, more than 8192 beats before and after its start, which only
  the Session read and the removal see. It prints a PASS or FAIL line per comparison, with
  the missing and extra notes on a failure.
- `checks/automation-record.js`: checks `recordArrangement`'s `automation` option on Auto
  Filter, with no track armed. A pass sets Frequency to 0.8 at beat 1 and to 0.3 at beat 3. A
  second pass, with nothing set, reads Frequency at beat 2: 0.3 without the option, as Live
  then writes no automation, and 0.8 with it. Each runs with Automation Arm off and then on,
  on a new track each time, and must leave Automation Arm as it found it. The tracks are
  deleted at the end. The check needs Count-In off.
- `checks/plugin-record.js [--keep]`: checks the plug-in path on Apple's AUDelay, which
  every Mac has. It exposes the parameters, records Operator through the plug-in, and checks
  that the output equals the signal at Dry/Wet Mix 0. At Mix 1 it checks that the output
  trails the signal by the Delay Time set, at two settings. Mix and Delay Time are float
  parameters. A delay of the time set shows that the output track records the plug-in and that both float parameters
  reach it. AUDelay has no enum parameters, so enum slots are not checked in Live. The check
  replaces the open set with one holding only the plug-in, as `exposePluginParameters` does,
  so it refuses a set the harness didn't make.
- `checks/plugin-set.js <name> [--keep]`: checks the set built for the AU effect `<name>`
  against the plug-in as Live lists it itself. It exposes the parameters, loads the
  plug-in again from the Plug-Ins browser onto a new track, and checks three things. The
  built device lists the AU's parameters in its order. Live's own list is that list with at
  most some left out. Both read the same values. It refuses a plug-in with more than 64
  parameters, the most that Live lists by itself. It replaces the open set, as
  `plugin-record.js` does.
- `checks/example-device-check.js`: a template for a project's check, on Live's stock Pitch
  device, runnable as it stands.
- `checks/example-transpose-check.js`: the same for a Max for Live device, on
  `device-checks.js` and `devices/Example Transpose.amxd`. `devices/` must be in Live's
  Places. `devices/make-example-transpose.js` regenerates the device.
- `checks/save-reopen.js`: checks the save and reopen path. It replaces the open set with
  a new one saved in a temp folder. The file the set was opened from is untouched.
- `checks/pointer-guards.js`: checks what `device-ui.swift` posts and what it refuses, and
  what Stop on the pill of `computer-use-overlay.swift` and its stop key do, with real mouse
  events. It runs only on the click host, with no Live, and takes about 380 s. Its cases are
  listed at the top of the file.
- `checks/file-drag.js`: checks the helper's file drag (ADR-0025) between two windows of its
  own (`checks/file-drag-windows.swift`), with real mouse events and no Live: the drop, a
  drop point under another window and a source that starts no session refused, and Stop,
  also with Control, Option and Command held, with the pointer over the target, before a
  late session has shown, or at the press of a source that starts its session on mouse-down,
  and SIGTERM cancelling the session with nothing dropped, and Stop
  and SIGTERM after the drop ending the helper at once. It runs only on the click host. Its cases are listed at the top of the
  file.
- `checks/editor-guards.js`: checks what the helper's `click-editor`, its right-click
  (`right`) included, `drag-editor`, and `drag-file-editor` refuse. `pointer-guards.js` can't run them, since
  they take only a plug-in window of Live's (ADR-0008). In Live, the check adds an audio track with Apple's AUDelay, opens its
  window, and runs the helper against the editor's Dry/Wet Mix slider, with a click token as
  a run's helpers have. It runs the helper once for each command in each case. It compares
  the helper's exit status and error, the mouse events the helper posted
  (`checks/event-tap.swift`, a listen-only event tap), and Dry/Wet Mix, read over OSC.
  A click, a right-click and a drag reach the editor, under the overlay's glow too, and the
  drag moves the slider as measured. They reach a point just under the title bar of Apple's
  AUPeakLimiter too, whose window shows Accessibility no group. Each command is refused, posting nothing and leaving the
  value as it was, in these cases:

  - a window of another app over the point
  - an editor that isn't the size given, by its width or by its height
  - a point on any of the editor's four edges, left of it, or on the window's title bar
  - the plug-in's window closed
  - a coordinate that is no number
  - a notification's banner that keeps the screen covered past the 10 s the helper waits for
    it to go

  A window that comes over the point during the hover gets no button event and is named in
  the error. The helper has then posted only the hover's two moves. The tap suspends the
  helper at its first move (SIGSTOP) until that window shows. A run whose token is gone
  posts nothing and exits 3. A drag is refused too for a fraction of a point, for no
  distance, for over 400 points, and for an end off the screen. For the end off the screen,
  the check uses a point past the main display's top edge, or past its left edge where the
  top is more than 400 points away. So the check assumes no display beyond either.
  `moveTo` must refuse a place off the screen and throw for the screen's top, and the
  helper's `plugin-move` must move nothing for a stopped run. A file drag
  runs the cases that refuse before its press, with the plug-in's window moved with `moveTo`
  to the bottom right of Live's main window so that it covers no clip slot, and is refused
  too for a clip slot the Session view doesn't list, for one scrolled out of view, and for a control
  that starts no file drag, the slider, whose button it releases. A case fails if the system
  turned the tap off during it.
  These cases are not run:

  - the locked screen, since staging it would lock the Mac
  - a point under the pill, whose refusal by the same guard `pointer-guards.js` checks
  - two windows of the editor's title, which Live doesn't show at once
  - a window with no close button, since each plug-in's window looked at has one

  The check takes the pointer, so it runs only on the click host, with Live open. It brings
  Live to the front, deletes its track at the end, and takes about 140 s.
- `checks/context-menu.js`: checks the right-click in a plug-in's window and the context menu
  it opens (ADR-0024), in Live, on a plug-in of its own, since no Mac has one whose editor
  opens a native context menu. `checks/menu-plugin.js` builds it with `clang` and `swiftc`,
  fetching nothing, from `checks/menu-plugin.c`, an Audio Unit effect written against the
  component interface itself, and `checks/menu-plugin-view.swift`, its Cocoa editor, and
  installs it in the user's Components folder. `auval -v` must validate it. Live lists a new
  plug-in only after a start, so the check relaunches Live on the empty set, and refuses an
  open set the harness didn't make, when it starts and again just before each relaunch. A
  right-click on the editor's left half opens a menu
  whose rows set the parameter Pick, and one on its right half opens nothing. The plug-in
  counts the right-clicks it receives and the menus it opens, and measures how long each menu
  was open, in parameters the check reads over OSC. `press` with `{right: true}` must open
  the menu and leave it open. `contextMenu` must set Pick to each row by its text, refuse a
  text no row reads, and with `hold` keep the menu open for its time and pick nothing. On
  the half that opens no menu it must be refused, and the Escape it then types must change
  nothing in Live. Another app brought to the front must close the open menu, picking
  nothing: the helper's `close-menu` must then exit 1, and `contextMenu` with `hold` must be
  refused and bring Live back to the front. At the end, after a failure too, the check
  removes the plug-in and relaunches Live on the empty set, so that Live lists it no more.
  A run ended by SIGINT, SIGTERM, SIGHUP or SIGQUIT removes the plug-in and leaves Live as
  it was. A run killed outright, by SIGKILL or a crash, leaves the plug-in installed until
  the next run, which replaces it.
  It takes the pointer, so it runs only on the click host, brings Live and the Finder to the
  front, and takes about 120 s.
- `checks/video-record.js [--out <folder>]`: checks `video.js` and its helper in Live. It
  plays Live, so that its window changes, and makes these videos:

  - Live's main window, and the main display with Live in front, for 4 s each.
  - The window of Apple's AUDelay for 4 s, on a track of the check's own, with Live in front.
    Dry/Wet Mix goes from 20 % to 80 % after 2 s, and a frame from each half must show its value.
  - The same window for 4 s, with another app brought to the front so that, about 3 s in, Live
    hides it and the video stands still. The comparison of its frames must say that it froze.
  - Three videos of Live's main window at once, for 3 s each, the last started while the
    others record. None may end early, and macOS must be told that each has stopped.
  - A video around a command that runs 3 s and exits 3. The status must come back.
  - Videos of the window and of the display stopped as soon as they record, and one around a
    command that ends at once. Each must stop then, with its file finished.
  - Recordings by two copies of the helper, one that ignores the stream saying that it
    captures and one that ignores its first picture. A recording begins with both, so neither may
    say that it records, and each, stopped after 5 s, must say which never came and leave no file.
  - A video around a command given Ctrl-C after 2 s, as a terminal gives it, to the run's
    whole process group. The command takes 1 s to clean up and exits 5. It must get one
    SIGINT, the status must come back, and the video must hold the clean-up. A
    `cli.js video` still running 15 s after fails the case.
  - A video that `cli.js video` stops on SIGTERM after 3 s. It must exit 0 within 30 s and
    finish the file.
  - A video whose run's stderr closes after 2 s, as an ssh session's does when it ends. The
    recording must end then.
  - A video of a window that closes after 2 s, a panel of its own
    (`checks/pointer-target.swift`), and one of such a window that is stopped as it closes. Each
    result must say that the video ended early, and macOS must be told that each has stopped.
  - A video of AUDelay's window for 12 s, which the check moves, and which Live hides as another
    app comes to the front. It must say both, show a value set while it was hidden, and have no
    black frame.
  - Videos of Live's main window, minimised just before, asked for by default and by its id, and one
    with another app's window in full screen meanwhile. Each must say that the window was brought
    back.
  - Videos of a green window of the check's own (`checks/recorded-window.swift`), each of which must
    be as long as asked, show the window whole, and say what was done to it: one half off its
    display, one larger than its display, one that is and can't be made smaller, one that moves 3
    times, one that moves half off its display, one that changes size, and one minimised 4 times.
    What was moved before the recording must be back afterwards. One that changes size just before
    must be recorded at its new size. One that a single look at it misses, and one that the list
    of windows gives places it isn't at (copies of the helper), must be recorded in full, with
    nothing done to it. One with a child window over its left half must show that too.
  - More of the green window, for what goes wrong around it, most with copies of the helper changed so
    that it does: its app never shows it again, or takes 14 s to; it leaves its display again as it is
    moved back, or can't be moved back; it outgrows its display; macOS refuses to change the part
    recorded, twice or each time; another window of its app is at the same place; its app doesn't
    answer Accessibility; its last change comes while the encoder is behind. Each must say what was
    done, and keep the last good picture.
  - The green window half off its display, in a recording stopped as it is moved, and in two
    recordings at once. It must be back where it was.
  - A video whose recorder is killed after 4 s, with the window standing still. It must be read, and
    be more than 2.2 s long.
  - A video whose run is killed after 3 s. Its helper must end within 15 s, with the file
    whole and 3 s long.

  macOS must be told that each recording has stopped: of the three at once, of the copies of the
  helper, and of every window that moves, hides, changes, or closes.

  Each video must be within 0.6 s of its length. The one around the command must be within
  1.2 s over its length, and the Ctrl-C one at least 2.4 s long. A window's frames must be
  the window's size at the display's scale, and say that resolution. Each video must have a
  frame at each time checked, saved beside it. The frames of a video that moved, at each second
  and every 0.25 s of its last one, must each differ from the one before. So a video that froze, as one does
  while the display sleeps, fails, unless it froze in its last 0.5 s.
  The check also runs `cli.js video`, `capture`, and `video-frame` with no file. Each must
  save to the captures folder, moved out of its unfinished folder, and say where. The check
  deletes what they saved. The frames are for looking at. With `--out` the videos and frames
  are kept in that folder, and otherwise deleted. The check leaves the transport stopped,
  and takes about 15 minutes.
- `checks/midi-map.js`: checks `midi.js` (ADR-0018) and the map modes on Auto Filter. It
  opens the `Harness` port, maps Frequency to a CC in MIDI Map Mode (a press through
  `device-ui.js` and a CC), and checks that CCs then move Frequency to its ends and between.
  Then it maps Resonance to a key in Key Map Mode and checks that pressing the key toggles it.
  It needs Remote on for the `Harness` input and what `device-ui.js` needs ("What Live
  needs"), and runs on the click host. It brings Live to the front for the key, and deletes
  the track and its mappings afterwards.

Project checks live in each project's repo, in `tests/live/`, and use this folder as a
library by path. Checks of a MIDI device run on `device-checks.js`. Checks of audio or a
control signal have their own loop.

## Settings

What differs per machine is in `harness/local.json`, which git ignores. Copy
`local.example.json` to start one. Every key is optional, and `doctor.js` prints what each
is set to and what is off without it. `remote.sh` copies the file to the remote with the
rest of the clone, so both machines read the same values.

- `app`: the path of the Live `relaunch.js` and `add-place.js` use when `--app` and
  `--suite` aren't given. Unset, `relaunch.js` uses the running Live, else the only one in
  `/Applications`. `add-place.js` runs with Live quit, so it uses the only one. Both refuse
  when several are installed.
- `remote`: the ssh destination (`user@host`) of the second Mac `remote.sh` runs on
  ("Running on a second Mac"). `LIVE_REMOTE` names another for one run.
- `clickHost`: the hostname (without `.local`) of the one machine `device-ui.js` clicks on
  without asking. A click takes that machine's pointer, so name your own only if the agent
  may take it from you (ADR-0005). Any other machine asks first (ADR-0006).

## Running

From the repo root, with Live open and AbletonOSC selected:

```sh
node harness/checks/record-roundtrip.js   # the harness's own recording path
node harness/checks/automation-record.js  # recordArrangement's automation option, on Auto Filter
node harness/checks/example-device-check.js  # a template for a project's check
node harness/checks/example-transpose-check.js  # the same on device-checks.js (needs harness/devices in Places)
node harness/checks/plugin-record.js      # the plug-in path, on AUDelay (replaces a set the harness made)
node harness/checks/plugin-set.js <name>  # a plug-in's built set against Live's own (replaces a set the harness made)
node harness/checks/save-reopen.js        # the save and reopen path (replaces the open set)
node harness/checks/pointer-guards.js     # what the click helper posts and refuses (Live not needed; on the click host only)
node harness/checks/editor-guards.js      # what the click helper refuses in a plug-in's editor, on AUDelay (on the click host only)
node harness/checks/context-menu.js       # a right-click and its context menu in a plug-in's window, on a plug-in it builds (relaunches Live; on the click host only)
node harness/checks/file-drag.js          # the click helper's file drag between two windows of its own (Live not needed; on the click host only)
node harness/checks/video-record.js       # video recordings of Live, and their frames
node harness/checks/midi-map.js           # MIDI and key mapping through the Harness port, on Auto Filter (on the click host)
node ~/dev/<repo>/tests/live/<check>.js              # a project's checks
node ~/dev/<repo>/tests/live/<check>.js --keep       # leave its test tracks
node ~/dev/<repo>/tests/live/<check>.js --tempo 97   # at another tempo (left so)
node ~/dev/<repo>/tests/live/<check>.js --build "<file>.amxd"  # on that file of the builds folder
node --test harness/tests/*.test.js       # unit tests, against a fake server; Live not needed
```

A check prints one PASS or FAIL line per case and exits 1 if any case fails. It adds its
own tracks at the end of the open set and deletes them afterwards, so any set will do, but
the transport, loop, and Record Quantization are left changed. Only one client can run at a
time (UDP 11001). `recordArrangement()` refuses to start while a track the check didn't arm
is armed.

Each run of a check in a project's `tests/live/` is saved in that repo, one file per run in
`tests/live/logs/`, named `<time>-<check>.txt`. The file holds the script, arguments,
machine, time, commit, and whether the code had uncommitted changes. Then it holds
everything the run printed, then `exit: <code>`. No exit line means the run was killed.
`connect()` starts the log, through `run-log.js`. The harness's own tools and checks are not
logged. The `verify-ableton` skill tells agents to commit these logs in the project's repo.
The harness works without that.

## Running on a second Mac

The remote is a second Mac with its own Live, for running checks without touching this Mac's.
`remote.sh` runs any command there from this Mac:

```sh
harness/remote.sh ableton-live-test-harness node harness/doctor.js
harness/remote.sh <repo> node tests/live/<check>.js --tempo 97
```

The repos are the folders beside this clone (`~/dev` for a clone at
`~/dev/ableton-live-test-harness`), which must be under your home folder. On the remote they
are the folder at the same path under its user's home. `<repo>` is one of these:

- a git repo there
- a git repo one level down (`product/repo`, for a folder that holds a repo per format)
- a git worktree of such a repo at any depth there (`project/.worktrees/branch`)
- a folder that isn't in git, there or one level down

`remote.sh` refuses any other path. It refuses a folder that isn't a repo but has one, a bare
repo, or a worktree at any depth inside it (`product`). So it never syncs, or deletes in, a
parent of a repo on the remote. It doesn't look in `.venv`, `node_modules`, and `__pycache__`,
which it doesn't copy. It refuses a folder that isn't in git when one of those names, or `logs`,
is in its path, as a sync that starts there would delete what is only on the remote. It refuses
a folder inside a repo, and a `tests` folder, as the logs of its checks wouldn't come back: give
the repo, or the folder that holds `tests`. It checks the remote's folder in the same way, once
it holds the lock, before it copies anything, so repos that only the remote has are safe too.
For a worktree it copies its repo's `.git` too, and points the remote's copy of the worktree's
`.git` file at it. So git, and the commit in a check's log, work there. The rest of the repo's
working copy isn't copied.
To run checks from a worktree of this clone, so that runs from the clone don't see changes
in progress, put the worktree in a folder beside the clone (`../<clone>-<branch>` from the
clone). Don't put it inside the clone: `remote.sh` refuses it there, as its repo isn't then
one of the repos. Run the worktree's own `remote.sh`, with the worktree's folder name as
`<repo>` for its own checks.
`remote.sh` copies the working copies of this clone and of `<repo>` to the same paths in the
remote's home, uncommitted changes included, since the remote can't fetch from this Mac. It
runs the command in `<repo>` there, with `LIVE_HARNESS` set to the remote's copy of
`harness/`, and exits with its status. The remote is the host named as `remote` in
`harness/local.json` ("Settings"). The remote's own `.venv`, `node_modules`, and
`__pycache__` are not copied or deleted. A project that needs them installs them there over
ssh.
A file whose content changed gets the time it was copied, whatever its time on this Mac. Any
other file keeps its time there, though it was touched here. So a build on the remote compiles
what changed, and only that, in a build folder kept there from an earlier run. Keep that folder
outside `<repo>`, as the next run replaces `<repo>`. To tell what changed, a run reads every file
on both Macs.
A build copied from this Mac, in `build/` or `build-*/` of `<repo>`, can still be compared with
its sources by time. `copied-times.js` makes each of its files newer than the sources it is
newer than here, and older than a source changed since. They can be microseconds apart, so
compare them more finely than by the second, as `-nt` in macOS's `sh` does. The time of a
copied program on the remote is not when it was built.
Xcode's intermediate files (`<target>.build` and `XCBuildData` in the `build` folder of a
`build*` folder) are not copied, and are deleted on the remote. Finished programs are copied.
A check's logs (`tests/live/logs/`, at any depth, so a worktree's inside a repo too) are not
copied or deleted either. `remote.sh` moves those of `<repo>` to this Mac after the command,
after a failure too. Logs it can't move come back after the next run. A worktree's logs come
back when the run names the worktree, not its repo. Stills, videos, and frames taken on the
remote with no path come back too, from its captures folder to this Mac's (`captures.js`).
Only finished ones come back, not a video still being recorded. A capture whose name this
Mac's folder has already stays on the remote, and `remote.sh` says so. `remote.sh` names
each one it brings back, at its path here. A path given on the remote stays there.
Ctrl-C on `remote.sh` ends it and its ssh, as the terminal signals both, and no signal
reaches the remote. The run there goes on to its end. A SIGTERM sent to `remote.sh` alone
ends only `remote.sh`. Its ssh, and so the session, goes on to the run's end. A recording
there whose run's stderr is the session's stops when the session ends, as nothing reads that
stderr any more (`video.js`), and its file is finished. A recording whose run's stderr goes
to another process there records on. The run's logs and captures stay there and come back
after the next run.

Only one run at a time goes on the remote. `remote.sh` holds a lock there from before it copies
anything until the run's logs and captures are back. The command holds one too, so when
`remote.sh` was stopped, its command still keeps other runs out until it ends. A command that
hadn't started when its `remote.sh` was killed doesn't start once another run has begun. A run
that finds the lock held copies and runs nothing. It names the run that holds it (its `<repo>`
and command, and the Mac, process, and time it started) and exits with 75. A command can exit
with 75 too, but only a refusal says that another run has the remote. A lock ends with the
process that holds it, however that ends, so there is none to remove by hand. A command that
never ends by itself, such as `cli.js midi-port` after Ctrl-C, keeps the lock until it is ended:
the refusal then gives the `ssh` line that ends it. The other wait is after this Mac loses power
or its network during a run. The remote should then hold that run's lock until it gives the
connection up, a little over 2 hours by macOS's defaults (not waited for in a test). When that
run is surely dead, end the lock's holder there to free it sooner:
`kill $(lsof -t ~/Library/Application\ Support/ableton-live-test-harness/run.lock)`. The lock
covers what runs through `remote.sh`. The rule below on who holds the remote's Live covers the
rest, and the time between two runs.

With `--wait` before `<repo>`, `remote.sh` waits for the run in its way instead of refusing:

```sh
harness/remote.sh --wait <repo> node tests/live/<check>.js
harness/remote.sh --wait <repo> sh -c 'node "$LIVE_HARNESS/relaunch.js" && node tests/live/<check>.js'
```

Runs that wait go in the order they asked. A run without `--wait` is still refused while others
wait. A waiting run says on stderr which run it waits for, again every 5 minutes, and when its
turn has come. It also waits for a stopped run's command, and gives the line that ends it. It
copies the working copies when its turn comes, so what it checks is what is there then. Another
run can go between two runs, so give what must run together, such as a relaunch and its check, as
one command (the second example). A wait that is stopped, with Ctrl-C or a kill, runs nothing and
keeps no other run out. One whose Mac sleeps or loses its network when its turn comes loses the
turn after 30 s, and exits with 75 if it goes on later. One that finds its connection gone while
it waits exits with ssh's status, 255.

The remote only runs checks. Its copies are mirrors, replaced on every run, `.git` included.
Never edit or commit in them, since the next run discards the work. Changes are made and
committed on this Mac.

The session working on the remote holds the remote's Live, with full control (launch, quit,
save, settings, anything). Before taking it, that session asks the user whether another
session is working in Live there. If one is, it agrees with that session on when each one
uses Live.

To set up the remote:

1. Link AbletonOSC into `~/Music/Ableton/User Library/Remote Scripts` from the remote's
   copy of this repo.
2. Give Live the same settings as on this Mac (Control Surface, Count-In, and any
   Options.txt entries).
3. Add each project's builds folder to the remote's Places, pointing at the remote's copy
   (`<repo>/builds` there). With Live quit there, run
   `harness/remote.sh <repo> node ../ableton-live-test-harness/harness/add-place.js builds`.
   For a repo one level down, use `../../ableton-live-test-harness`. If the clone's folder
   has another name, use that name.
4. Give `/usr/libexec/sshd-keygen-wrapper` Accessibility in
   **System Settings > Privacy & Security**, since `macos.js` there runs under sshd. System
   Events then needs no separate Automation approval.
5. Keep the user logged in at the remote's screen. A command run over ssh can't see the
   user's own Audio Units, so `plugin.js` runs `auval` and its parameter helper as launchd
   jobs in the GUI session (`user-session.js`), which needs that login.
6. Keep the screen saver off. While the remote's display sleeps, Live can't be brought to
   the front, so `macos.js` wakes the display (declares user activity) before any step
   through Live's menus. Waking doesn't reliably dismiss the screen saver.

A worktree's builds folder isn't in Places unless added the same way. A build is found by
its file name in every Places folder (`device-checks.js`), so a worktree's build named as
the repo's is refused as being in two Places. Either give the worktree's builds names of
their own and add its builds folder to Places, or copy the build into the repo's builds
folder there before the check. A run that names the worktree doesn't replace the repo's
working copy, and one that names the repo does.

## What Live needs

- AbletonOSC selected as a Control Surface.
- For `macos.js` and `doctor.js`: the terminal app that runs node allowed in
  **System Settings > Privacy & Security > Accessibility**, and under
  **Automation > (that app) > System Events**.
- For `device-ui.js` and for `cli.js windows` and `capture`: Screen Recording for the
  terminal app, to capture Live's window. The two `cli.js` commands also need the Automation
  permission above. `device-ui.js` also needs Accessibility, and Automation for System
  Events: every press, `ui.text`, and `ui.capture` finds the panel through Accessibility
  (ADR-0020) and wakes the display through System Events.
- For `video.js` and `cli.js video`: macOS 15 or later, Screen Recording for the terminal
  app, and Automation for System Events, which wakes the display first, as for `capture`. To
  move a window or show a minimised one, Accessibility for the terminal app too.
  For `video-frame`, macOS 15 or later only. A recording that can't wake the display says
  why, and names the Automation permission when System Events refused the terminal app.
- For a plug-in's own window (`openPluginWindow`, `cli.js plugin-window`): Accessibility for
  the terminal app too, and a Live that names its device view over Accessibility, as Live
  12.4 does (seen in 12.4.25b1, and earlier versions not tried). Without it the window isn't
  opened, and the error says what it didn't find.
- Live in front while `saveSetAs()` types into it, since keystrokes go to the frontmost app.
  `saveSetAs()` brings Live forward itself and types only from a script that finds Live in
  front. If another app comes forward, it brings Live back. It tries three times in all,
  then fails having typed nothing. It puts the app that was in front back afterwards. Don't
  click or type in another app meanwhile, or the save fails. Menu commands (`clickMenu`:
  `saveSet`, Key and MIDI Map Mode) bring Live forward for the click and put it back too. A
  plug-in window's `press` and `capture` bring Live forward, since Live shows the window
  only then. `capture` puts the app back. Device presses (`ui.press`, `ui.drag`,
  `ui.choose`) also bring Live forward and leave it there, and so does `typeInLive` outside
  `saveSetAs`.
- For `midi.js`: Remote on for the MIDI input `Harness` in Live's
  **Settings > Link, Tempo & MIDI**, and Track on for notes into a track. Set them once per
  Mac while `node harness/cli.js midi-port` holds the port open. Live keeps them after the
  port closes and after a relaunch.
- Count-In off (see "Installation" in the main README).
- Recording uses the Arrangement. `recordArrangement()` turns the loop off and sets Record
  Quantization to None, and leaves them that way. It turns Automation Arm off while it
  records, or on with `automation: true` to write automation, and puts it back after. A
  relocation while it records ends Live's take, so it throws if Record is off after a
  `during` action or at the end (`live-notes.md`).
- The record bit depth a check needs, if it needs one (see "Record bit depth").

## Record bit depth

Live records audio at the bit depth set in **Settings > Record, Warp & Launch > Bit Depth**.
Two settings matter here:

- 24-bit: integer samples. A sample above 1.0 (0 dBFS) is clipped to full scale, and every
  sample is rounded to the nearest of 2^24 steps, so a recording differs from the signal
  by up to half a step (about -144 dBFS).
- 32-bit float: the samples Live computed, unchanged. Nothing clips above 1.0 and nothing
  is rounded, so a take compares exactly with another or with what the code computed.

A check that measures levels above full scale, or compares samples more finely than 24-bit
rounding, needs 32-bit float. It says so (in its `tests/live/README.md` and its code) and
requires it: `bitDepth: 32` on `signalTracks`, or `requireRecordBitDepth(32)` before it
records. When Live is set otherwise the check refuses without recording. Checks that don't
need it work at either. `doctor.js` reports the current setting (`info records at 32-bit float`).
The setting is Live's, on each machine, and the remote's is its own.

## Notes from Live

[live-notes.md](live-notes.md) records how Live behaves under the harness, found by running it. Read
it when Live does something unexpected.
