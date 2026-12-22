// Two windows for file-drag.js (ADR-0025): a source that starts the system's drag session with a
// file on its first drag event, as a plug-in's editor that offers a file does, and a target that
// takes files. The app brings itself to the front, as Live is in front for a drag out of a
// plug-in's window, since the Escape that cancels a session goes to the front app.
//
//   file-drag-windows <file> [--no-session] [--hold-modifiers] [--session-late <ms>] [--drop-refused]
//                     [--session-at-down] [--stop-at-down <file>] [--signal-at-down]
//
// Prints {"source", "target", "pid", "front"} once both are on screen: each {"window", "x", "y",
// "w", "h"}, in points from the screen's top left, the app's process id, and whether the app
// came to the front within FRONT_WAIT_SECONDS. Then one line per event:
// {"type": "down" | "drag" | "up" | "session" | "shown" | "entered" | "drop" | "ended" | "gone" |
// "stopped" | "signalled", "at"}, when it came, in ms, with the path dropped for "drop" and the
// session's operation for "ended" (0 when it was cancelled). "shown" and "gone" are when the session's window, the app's
// window at the dragging layer, came on screen and went, each time it did: the window server
// leaves the window out for a moment as the session starts to slide its image back, so a "gone"
// can be followed by a "shown". With --no-session the source starts no session. With --hold-modifiers it holds
// Control, Option and Command down from the session's start, as a person who has just pressed
// harness-computer-use's stop key may, until the session has ended, and prints {"held": true}.
// With --session-late the source holds its main thread <ms> before it starts the session, as a
// slow host may, and takes files itself, so a drop on it is reported, with "on": "source".
// With --drop-refused the target refuses the drop it reports, so the session's window stays on
// screen while the dragged image slides back to the source.
// With --session-at-down the source starts the session at its mouse-down, before any drag event,
// and takes files itself. At its mouse-down, after it has started a session there, with
// --stop-at-down the source removes <file>, as Stop on harness-computer-use's pill removes a
// run's click token, and with --signal-at-down it sends SIGTERM to the process that posted the
// mouse-down. It prints "stopped" or "signalled" then, with "after": how long after the
// mouse-down was posted that was, in ms.
//
// SIGTERM ends it, and so does the end of the process that started it. It lets go of the
// modifiers it holds first.

import AppKit

setvbuf(stdout, nil, _IOLBF, 0)

func printJSON(_ value: [String: Any]) {
    print(String(data: try! JSONSerialization.data(withJSONObject: value), encoding: .utf8)!)
}

func now() -> Double { Date().timeIntervalSince1970 * 1000 }
func event(_ type: String, _ more: [String: Any] = [:]) { printJSON(["type": type, "at": now()].merging(more) { $1 }) }

let arguments = CommandLine.arguments
guard arguments.count >= 2 else {
    FileHandle.standardError.write(Data("usage: file-drag-windows <file> [--no-session] [--hold-modifiers] [--session-late <ms>] [--drop-refused] [--session-at-down] [--stop-at-down <file>] [--signal-at-down]\n".utf8))
    exit(1)
}
let file = URL(fileURLWithPath: arguments[1])
let noSession = arguments.contains("--no-session")
let holdModifiers = arguments.contains("--hold-modifiers")
func milliseconds(after option: String) -> UInt32? {
    arguments.firstIndex(of: option).flatMap { $0 + 1 < arguments.count ? UInt32(arguments[$0 + 1]) : nil }
}
let sessionLateMs = milliseconds(after: "--session-late")
let dropRefused = arguments.contains("--drop-refused")
let sessionAtDown = arguments.contains("--session-at-down")
let stopAtDown = arguments.firstIndex(of: "--stop-at-down").flatMap { $0 + 1 < arguments.count ? arguments[$0 + 1] : nil }
let signalAtDown = arguments.contains("--signal-at-down")

// Control, Option and Command, by key code, as press-key.swift names them.
let MODIFIER_CODES: [CGKeyCode] = [59, 58, 55]
var holding = false
// A key event posted as the last thing a program does is lost, so each is followed by a wait.
func setModifiers(down: Bool) {
    guard holding != down else { return }
    holding = down
    for code in down ? MODIFIER_CODES : MODIFIER_CODES.reversed() {
        CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: code, keyDown: down)?.post(tap: .cghidEventTap)
        usleep(50_000)
    }
}

// Whether the app has a window at the dragging layer on screen: a drag session's.
func sessionWindowShown() -> Bool {
    let layer = Int(CGWindowLevelForKey(.draggingWindow))
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
    return list.contains { ($0[kCGWindowLayer as String] as? Int) == layer && ($0[kCGWindowOwnerPID as String] as? Int) == Int(getpid()) }
}

// Reports the session's window coming on screen and going, each time it does, looking every
// 10 ms off the main thread, which the session's own tracking may hold.
func watchSessionWindow() {
    DispatchQueue.global().async {
        var shown = false
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            let now = sessionWindowShown()
            if now != shown {
                shown = now
                event(now ? "shown" : "gone")
            }
            usleep(10_000)
        }
    }
}

final class Source: NSView, NSDraggingSource {
    var started = false
    override init(frame: NSRect) {
        super.init(frame: frame)
        if sessionLateMs != nil || sessionAtDown { registerForDraggedTypes([.fileURL]) }
    }
    required init?(coder: NSCoder) { fatalError() }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation { .copy }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self]) as? [URL] ?? []
        event("drop", ["path": urls.first?.path ?? "", "on": "source"])
        return true
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with e: NSEvent) {
        started = false
        event("down")
        if sessionAtDown { startSession(with: e) }
        // An event's timestamp is on the system's uptime clock, from when it was posted.
        let after = (ProcessInfo.processInfo.systemUptime - e.timestamp) * 1000
        if let stopAtDown, unlink(stopAtDown) == 0 { event("stopped", ["after": after]) }
        // Never to process 0, which the events of a real mouse carry: this program's own group.
        if signalAtDown, let poster = e.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID), poster > 0, kill(pid_t(poster), SIGTERM) == 0 {
            event("signalled", ["after": after])
        }
    }
    override func mouseUp(with e: NSEvent) { event("up") }
    override func mouseDragged(with e: NSEvent) {
        event("drag")
        guard !noSession, !started, let current = window?.currentEvent else { return }
        startSession(with: current)
    }
    func startSession(with current: NSEvent) {
        started = true
        if let sessionLateMs { usleep(sessionLateMs * 1000) }
        let item = NSDraggingItem(pasteboardWriter: file as NSURL)
        let at = convert(current.locationInWindow, from: nil)
        item.setDraggingFrame(NSRect(x: at.x - 16, y: at.y - 16, width: 32, height: 32), contents: NSWorkspace.shared.icon(forFile: file.path))
        beginDraggingSession(with: [item], event: current, source: self)
        event("session")
        watchSessionWindow()
        if holdModifiers {
            setModifiers(down: true)
            printJSON(["held": true])
        }
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { .copy }
    func draggingSession(_ session: NSDraggingSession, endedAt point: NSPoint, operation: NSDragOperation) {
        event("ended", ["operation": operation.rawValue])
        setModifiers(down: false)
    }
    override func draw(_ rect: NSRect) { NSColor.systemBlue.setFill(); rect.fill() }
}

final class Target: NSView {
    override init(frame: NSRect) {
        super.init(frame: frame)
        registerForDraggedTypes([.fileURL])
    }
    required init?(coder: NSCoder) { fatalError() }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation { event("entered"); return .copy }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { .copy }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self]) as? [URL] ?? []
        event("drop", ["path": urls.first?.path ?? ""])
        return !dropRefused
    }
    override func draw(_ rect: NSRect) { NSColor.systemGreen.setFill(); rect.fill() }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let screen = NSScreen.screens[0].frame
// At [x, y, w, h], in points from the screen's top left.
func window(_ rect: [Double], _ view: NSView) -> NSWindow {
    let frame = NSRect(x: rect[0], y: screen.height - rect[1] - rect[3], width: rect[2], height: rect[3])
    let window = NSWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
    window.contentView = view
    window.level = .floating
    window.orderFrontRegardless()
    return window
}
let SOURCE_RECT = [100.0, 200.0, 300.0, 200.0]
let TARGET_RECT = [700.0, 200.0, 300.0, 200.0]
let windows = [window(SOURCE_RECT, Source(frame: .zero)), window(TARGET_RECT, Target(frame: .zero))]
app.activate(ignoringOtherApps: true)

func onScreen(_ window: NSWindow) -> Bool {
    let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(window.windowNumber)) as? [[String: Any]] ?? []
    return (list.first?[kCGWindowIsOnscreen as String] as? Bool) == true
}

func describe(_ window: NSWindow, _ rect: [Double]) -> [String: Any] {
    ["window": window.windowNumber, "x": rect[0], "y": rect[1], "w": rect[2], "h": rect[3]]
}

let FRONT_WAIT_SECONDS = 3.0
let started = Date()
// Says where both are once they are on screen and the app is in front, or has had its time.
func announce() {
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier == getpid()
    guard windows.allSatisfy(onScreen), front || Date().timeIntervalSince(started) > FRONT_WAIT_SECONDS else {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05, execute: announce)
        return
    }
    printJSON(["source": describe(windows[0], SOURCE_RECT), "target": describe(windows[1], TARGET_RECT), "pid": Int(getpid()), "front": front])
}
DispatchQueue.main.async(execute: announce)

let parent = getppid()
let signals = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
signal(SIGTERM, SIG_IGN)
signals.setEventHandler { setModifiers(down: false); exit(0) }
signals.resume()
Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { _ in
    if getppid() != parent { setModifiers(down: false); exit(0) }
}
app.run()
