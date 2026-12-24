// A window that reports the mouse events it receives, for pointer-guards.js: a floating panel
// that takes clicks without taking the front.
//
//   pointer-target <x> <y> <w> <h> [--cover] [--return] [--stop <file>] [--stop-at-drag <file>]
//                  [--stop-after-click <file>] [--signal <name>] [--signal-at-drag <name>]
//                  [--signal-parent <name>] [--freeze move|down] [--pointer-inside]
//                                     at that rectangle, in points from the screen's top left
//   pointer-target --under <title>    at the rectangle of the window of that title, under it
//   pointer-target --screen           over the whole main screen, clear, above every app's
//                                     windows and letting clicks through, as the window that
//                                     loginwindow keeps there just after the display wakes
//                                     (live-notes.md), for a check that runs a copy of this
//                                     program under that name
//
// Prints {"window", "x", "y", "w", "h"} once the panel is on screen and no notification's
// banner covers the screen, which the helper would wait out, then one line per mouse
// event a window of its receives: {"type": "move" | "down" | "drag" | "up", "window", "x", "y",
// "dx", "dy", "flags", "held", "clicks", "at"}, the event's position in points from the screen's
// top left, its delta fields, the modifier keys it carries (shift, control, option, command),
// those the keyboard's state reads as held as it is received, which an app may read instead of
// the event's, its click count (2 for a double-click's second click), and when it was
// received, in ms. With
// --cover it shows a second window over the panel when the pointer first moves in it. With
// --return it moves the pointer back to where the button went down at every drag event, as a
// knob of one of Live's devices does after an event with a vertical part. When the button goes
// down, with --stop it removes <file>,
// as Stop on harness-computer-use's pill removes a run's click token, with --signal it
// sends the signal of that name to the process that posted the event, and with
// --signal-parent to that process's parent alone, the run that started it. With
// --stop-at-drag it removes <file> at a drag event, with --stop-after-click at the first
// pointer move after a button-up, and with --signal-at-drag it sends the
// signal of that name to the process that posted the first drag event. Having removed <file>,
// signalled the parent, or sent the process that posted the event SIGUSR2, the signal of
// Stop's last resort, it prints {"stopped": <when, in ms>}, after the line of the event it did
// so at.
// With --freeze it suspends the process that posted an event (SIGSTOP), once: at the first
// pointer move a process posted (move) or when the button goes down (down). It prints
// {"frozen": <that process's id>} after the event's line, for the check to let the process
// go on (SIGCONT).
// With --pointer-inside it brings the pointer into the panel, with one pointer move to the
// panel's centre, before it prints the panel's line, unless the pointer is there already. A
// window gets no move event for the move that brings the pointer into it, so a hover that
// starts outside the panel would have its first move go unreported, and --cover and --freeze
// move would act at its second.
//
// SIGTERM ends it, and so does the end of the process that started it. A process it
// suspended is then let go on. If the left button is held then, it posts the button up first
// and prints {"released": <whether that released it>}.

import AppKit

setvbuf(stdout, nil, _IOLBF, 0)

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func printJSON(_ value: [String: Any]) {
    print(String(data: try! JSONSerialization.data(withJSONObject: value), encoding: .utf8)!)
}

// The time, in ms, on the clock pointer-guards.js reads too.
func now() -> Double { Date().timeIntervalSince1970 * 1000 }

// The modifier keys an event may carry, by name.
let MODIFIER_NAMES: [(flag: CGEventFlags, name: String)] = [
    (.maskShift, "shift"), (.maskControl, "control"), (.maskAlternate, "option"), (.maskCommand, "command")]
func names(_ flags: CGEventFlags) -> [String] { MODIFIER_NAMES.filter { flags.contains($0.flag) }.map { $0.name } }

final class Pad: NSView {
    var onFirstMove: (() -> Void)?
    var onMove: ((CGEvent) -> Void)?
    var onDown: ((CGEvent) -> Void)?
    var onDrag: ((CGEvent) -> Void)?
    var onUp: (() -> Void)?
    // Whether the pointer has come into the view since it was shown.
    var entered = false
    var returnsPointer = false
    var pressed = CGPoint.zero
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        pressed = event.cgEvent?.location ?? .zero
        report("down", event)
        if let posted = event.cgEvent { onDown?(posted) }
    }
    override func mouseDragged(with event: NSEvent) {
        report("drag", event)
        if let posted = event.cgEvent { onDrag?(posted) }
        if returnsPointer { CGWarpMouseCursorPosition(pressed) }
    }
    override func mouseUp(with event: NSEvent) {
        report("up", event)
        onUp?()
    }
    override func mouseEntered(with event: NSEvent) { entered = true }
    override func mouseMoved(with event: NSEvent) {
        report("move", event)
        onFirstMove?()
        onFirstMove = nil
        if let posted = event.cgEvent { onMove?(posted) }
    }
    override func draw(_ dirtyRect: NSRect) {
        NSColor(white: 0.2, alpha: 0.85).setFill()
        bounds.fill()
    }
    func report(_ type: String, _ event: NSEvent) {
        guard let posted = event.cgEvent else { return }
        printJSON(["type": type, "window": window?.windowNumber ?? -1, "x": posted.location.x, "y": posted.location.y,
                   "dx": posted.getIntegerValueField(.mouseEventDeltaX), "dy": posted.getIntegerValueField(.mouseEventDeltaY),
                   "flags": names(posted.flags), "held": names(CGEventSource.flagsState(.combinedSessionState)),
                   "clicks": posted.getIntegerValueField(.mouseEventClickState), "at": now()])
    }
}

final class Panel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

// A panel at `rect`, in points from the top left of the screen with the menu bar, set up by
// `prepare` before it shows.
func showPanel(_ rect: CGRect, prepare: (Panel, Pad) -> Void = { _, _ in }) -> (Panel, Pad) {
    let screen = NSScreen.screens[0].frame
    let panel = Panel(contentRect: NSRect(x: rect.minX, y: screen.height - rect.maxY, width: rect.width, height: rect.height),
                      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.level = .floating
    panel.hidesOnDeactivate = false
    panel.collectionBehavior = [.canJoinAllSpaces, .stationary]
    let pad = Pad(frame: NSRect(origin: .zero, size: rect.size))
    // A window that isn't key gets the pointer's moves only through a tracking area.
    pad.addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: pad))
    panel.contentView = pad
    prepare(panel, pad)
    panel.orderFrontRegardless()
    return (panel, pad)
}

// The rectangle of the window titled `title`, waiting up to 5 s for it to show.
func windowTitled(_ title: String) -> CGRect {
    for _ in 0..<50 {
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
        if let window = list.first(where: { $0[kCGWindowName as String] as? String == title }),
           let rect = CGRect(dictionaryRepresentation: window[kCGWindowBounds as String] as! CFDictionary) {
            return rect
        }
        usleep(100_000)
    }
    fail("No window titled \(title) is on screen")
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
// Each drag event as it was posted, not several merged into one.
NSEvent.isMouseCoalescingEnabled = false

var options = Array(CommandLine.arguments.dropFirst())
func flag(_ name: String) -> Bool {
    guard let index = options.firstIndex(of: name) else { return false }
    options.remove(at: index)
    return true
}
func value(_ name: String) -> String? {
    guard let index = options.firstIndex(of: name), index + 1 < options.count else { return nil }
    defer { options.removeSubrange(index...index + 1) }
    return options[index + 1]
}
let (token, dragToken, afterClickToken) = (value("--stop"), value("--stop-at-drag"), value("--stop-after-click"))
func stop(_ token: String?) {
    guard let token, unlink(token) == 0 else { return }
    printJSON(["stopped": now()])
}
let SIGNALS = ["SIGINT": SIGINT, "SIGQUIT": SIGQUIT, "SIGTERM": SIGTERM, "SIGHUP": SIGHUP, "SIGUSR2": SIGUSR2]
func signalOption(_ option: String) -> Int32? {
    value(option).map { name -> Int32 in
        guard let number = SIGNALS[name] else { fail("\(option) takes \(SIGNALS.keys.sorted().joined(separator: ", ")), not \(name)") }
        return number
    }
}
let (sent, sentToParent) = (signalOption("--signal"), signalOption("--signal-parent"))
var sentAtDrag = signalOption("--signal-at-drag")
// The parent of the process `pid`, or 0 if the system doesn't say.
func parent(of pid: pid_t) -> pid_t {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size ? pid_t(info.pbi_ppid) : 0
}
let freezeAt = value("--freeze")
if let freezeAt, !["move", "down"].contains(freezeAt) { fail("--freeze takes move or down, not \(freezeAt)") }
// The process --freeze suspended, 0 until it has.
var frozen: pid_t = 0
func freeze(_ posted: CGEvent) {
    let poster = pid_t(posted.getIntegerValueField(.eventSourceUnixProcessID))
    // Never 0, which the events of a real mouse carry. It would suspend this program's own
    // process group.
    guard frozen == 0, poster > 0, kill(poster, SIGSTOP) == 0 else { return }
    frozen = poster
    printJSON(["frozen": Int(poster)])
}
let (cover, returnsPointer, pointerInside) = (flag("--cover"), flag("--return"), flag("--pointer-inside"))
// The window layer of the window loginwindow keeps over the screen (live-notes.md).
let LOGINWINDOW_LAYER = 2000
let overScreen = options == ["--screen"]
let rect: CGRect
if overScreen {
    rect = CGDisplayBounds(CGMainDisplayID())
} else if options.count == 2, options[0] == "--under" {
    rect = windowTitled(options[1])
} else {
    let numbers = options.compactMap { Double($0) }
    guard options.count == 4, numbers.count == 4
    else { fail("usage: pointer-target <x> <y> <w> <h> [--cover] [--return] [--stop <file>] [--stop-at-drag <file>] [--stop-after-click <file>] [--signal <name>] [--signal-at-drag <name>] [--signal-parent <name>] [--freeze move|down] [--pointer-inside] | --under <title> | --screen") }
    rect = CGRect(x: numbers[0], y: numbers[1], width: numbers[2], height: numbers[3])
}

let (panel, pad) = showPanel(rect) { panel, pad in
    guard overScreen else { return }
    panel.level = NSWindow.Level(rawValue: LOGINWINDOW_LAYER)
    // At its full size from the start. A window that grows to its size as it shows is
    // listed at smaller sizes first, and covers the screen only once it has grown.
    panel.animationBehavior = .none
    panel.ignoresMouseEvents = true
    panel.isOpaque = false
    panel.backgroundColor = .clear
    pad.isHidden = true
}
pad.returnsPointer = returnsPointer
pad.onDown = { posted in
    stop(token)
    let poster = pid_t(posted.getIntegerValueField(.eventSourceUnixProcessID))
    // Never 0, which would signal this program's own process group.
    if let sent, poster > 0, kill(poster, sent) == 0, sent == SIGUSR2 { printJSON(["stopped": now()]) }
    // Nor process 1, the parent of a poster whose own has ended.
    if let sentToParent, poster > 0, case let run = parent(of: poster), run > 1, kill(run, sentToParent) == 0 {
        printJSON(["stopped": now()])
    }
    if freezeAt == "down" { freeze(posted) }
}
// Whether a button-up has come: the next pointer move is the one after a click.
var clicked = false
pad.onUp = { clicked = true }
pad.onMove = { posted in
    if freezeAt == "move" { freeze(posted) }
    if clicked { stop(afterClickToken) }
}
pad.onDrag = { posted in
    stop(dragToken)
    let poster = pid_t(posted.getIntegerValueField(.eventSourceUnixProcessID))
    // Once, at the first drag event; never to process 0, this program's own process group.
    if let signal = sentAtDrag, poster > 0 {
        sentAtDrag = nil
        if kill(poster, signal) == 0, signal == SIGUSR2 { printJSON(["stopped": now()]) }
    }
}
var over: Panel?
if cover { pad.onFirstMove = { over = showPanel(rect).0 } }
// While a notification's banner shows, Notification Center holds a transparent window over
// the whole screen (live-notes.md).
func isNotificationCover(_ window: [String: Any]) -> Bool {
    (window[kCGWindowOwnerName as String] as? String) == "Notification Center"
        && CGRect(dictionaryRepresentation: window[kCGWindowBounds as String] as! CFDictionary) == CGDisplayBounds(CGMainDisplayID())
}
// Longer than a banner shows.
let COVER_WAIT_SECONDS = 15.0
let started = Date()
// How long the pointer has to come into the panel once the move that brings it there is
// posted, and when that was.
let ENTER_WAIT_SECONDS = 2.0
var broughtInside: Date?
// The window server lists the panel only once the run loop below has run: 50 to 70 ms after
// it was ordered front, and a click posted before that went to the window under it.
Timer.scheduledTimer(withTimeInterval: 0.01, repeats: true) { timer in
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
    guard list.contains(where: { $0[kCGWindowNumber as String] as? Int == panel.windowNumber }) else { return }
    if list.contains(where: isNotificationCover) {
        if Date().timeIntervalSince(started) > COVER_WAIT_SECONDS { fail("A notification has covered the screen for \(Int(COVER_WAIT_SECONDS)) s") }
        return
    }
    if pointerInside, !pad.entered, !rect.contains(CGEvent(source: nil)?.location ?? .zero) || broughtInside != nil {
        if let broughtInside {
            if Date().timeIntervalSince(broughtInside) > ENTER_WAIT_SECONDS { fail("The pointer didn't come into the panel within \(Int(ENTER_WAIT_SECONDS)) s of the move that brings it there") }
        } else {
            CGEvent(mouseEventSource: CGEventSource(stateID: .hidSystemState), mouseType: .mouseMoved,
                    mouseCursorPosition: CGPoint(x: rect.midX, y: rect.midY), mouseButton: .left)?.post(tap: .cghidEventTap)
            broughtInside = Date()
        }
        return
    }
    timer.invalidate()
    printJSON(["window": panel.windowNumber, "x": rect.minX, "y": rect.minY, "w": rect.width, "h": rect.height])
}

func finish() -> Never {
    if frozen > 0 { kill(frozen, SIGCONT) }
    if CGEventSource.buttonState(.combinedSessionState, button: .left) {
        let pointer = CGEvent(source: nil)?.location ?? .zero
        CGEvent(mouseEventSource: CGEventSource(stateID: .hidSystemState), mouseType: .leftMouseUp,
                mouseCursorPosition: pointer, mouseButton: .left)?.post(tap: .cghidEventTap)
        // An event posted just before the process exits is lost.
        usleep(100_000)
        printJSON(["released": !CGEventSource.buttonState(.combinedSessionState, button: .left)])
    }
    exit(0)
}

signal(SIGTERM, SIG_IGN)
let terminate = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
terminate.setEventHandler { finish() }
terminate.resume()
// A check that was killed can't end its target. launchd is then its parent, which is looked for here.
Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in if getppid() == 1 { finish() } }
app.run()
