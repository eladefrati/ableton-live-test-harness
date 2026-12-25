// Sees and clicks Live's windows for device-ui.js (ADR-0004, ADR-0008):
//
//   device-ui window                  Live's main window: {"id", "x", "y", "w", "h"} in points
//   device-ui windows                 all of Live's windows on screen, front to back:
//                                     [{"id", "title", "layer", "x", "y", "w", "h"}]
//   device-ui plugin-window state|open|close <device>
//                                     reads, or presses until it reads so, the Show/Hide
//                                     Plug-In Window checkbox of the device of that name in
//                                     Device Detail: {"open"}
//   device-ui device <title>          the one device of that title in Device Detail, which
//                                     shows the selected track's devices: {"x", "y", "w",
//                                     "h"} in points, as Accessibility frames it
//   device-ui plugin-editor <title>   the plug-in window of that title and its editor, the
//                                     window below Live's title bar:
//                                     {"id", "x", "y", "w", "h", "editor": {"x", "y", "w", "h"}}
//   device-ui editor-frame <x> <y> <w> <h> <bx> <by> <bw> <bh>
//                                     the editor plugin-editor finds in a window of the first
//                                     frame whose close button has the second: {"x", "y",
//                                     "w", "h"}. Reads no window
//   device-ui plugin-move <title> <x> <y>
//                                     moves the plug-in window of that title through
//                                     Accessibility so that its top left is at <x> <y>, whole
//                                     points on the screen, and prints where it and its editor
//                                     then are, as plugin-editor does (ADR-0026). Exits 1,
//                                     moving nothing, unless each corner of the window there is
//                                     on a display; exits 1 if the window isn't there within
//                                     MOVE_WAIT_MS, saying where it is
//   device-ui text <png>              the text in an image, in pixels: {"width", "lines":
//                                     [{"text", "x", "y", "w", "h", "words": [{"text", "x"}]}]}
//   device-ui crop <png> <width> <x> <y> <w> <h> <out>
//                                     saves the rectangle of the image as a PNG of the image's
//                                     resolution: <x> <y> <w> <h> in points of an image that
//                                     is <width> points wide, as a window's capture is
//   device-ui hover <window> <x> <y>  moves the pointer to a point on the screen, in points
//   device-ui click <window> <x> <y> [double [<ms> <dx> <dy> <clicks>] | shift]
//                                     moves the pointer there, presses and releases; with
//                                     double, presses and releases again 0.1 s later, as a
//                                     double-click; with shift, holds Shift down through the
//                                     click (ADR-0019); with double <ms> <dx> <dy> <clicks>,
//                                     presses again <ms> after the first release, <dx>, <dy>
//                                     points from the first press, the second press and
//                                     release carrying click count <clicks>, and prints
//                                     {"gapMs", "clicks"}: the time from the release to the
//                                     press as posted, and that count (ADR-0023)
//   device-ui click-editor <title> <x> <y> <w> <h> [right]
//                                     clicks the point <x> <y> of the plug-in window's editor,
//                                     in points from its top left, if the editor is <w> x <h>;
//                                     with right, with the right button (ADR-0024)
//   device-ui drag <window> <x> <y> <dx> <dy> [hold <ms> <dx2> <dy2>]
//   device-ui drag-editor <title> <x> <y> <w> <h> <dx> <dy>
//                                     as click and click-editor, but with the button down
//                                     moves the pointer by <dx>, <dy> whole points (right,
//                                     down) in one move, and releases the button where the
//                                     pointer then is (ADR-0013); with hold, keeps the button
//                                     down and the pointer still for <ms> after that move, then
//                                     moves it by <dx2>, <dy2> more before the release
//                                     (ADR-0021)
//   device-ui close-menu <window> <at>
//                                     waits until <at>, ms since 1970, then, if the menu
//                                     window <window> of Live's is still on screen with Live
//                                     frontmost, posts Escape and waits up to 2 s for the menu
//                                     to go, and prints {"escapedAt"}: when Escape was posted,
//                                     ms since 1970 (ADR-0024). Exits 1, posting nothing, if
//                                     <at> is more than MAX_MENU_HOLD_MS ahead, or if at <at>
//                                     the menu has gone or Live isn't frontmost; exits 1 after
//                                     Escape if the menu is still open MENU_GONE_MS later
//   device-ui click-drag <window> <cx> <cy> <ms> <x> <y> <dx> <dy> [hold <ms> <dx2> <dy2>]
//                                     clicks <cx> <cy>, then, <ms> after the click's release,
//                                     drags from <x> <y> as drag does, with no hover there, and
//                                     prints {"gapMs"}: the time from the release to the
//                                     drag's press as posted (ADR-0022)
//   device-ui drag-file <window> <x> <y> <target> <tx> <ty>
//   device-ui drag-file-editor <title> <x> <y> <w> <h> <slot>
//                                     drags a file out of a control that starts the system's
//                                     drag session when dragged (ADR-0025): presses at <x> <y>,
//                                     moves FILE_DRAG_FIRST_MOVE points toward the drop point,
//                                     waits for the session, then moves to the drop point,
//                                     stays there FILE_DRAG_DWELL_MS and releases. drag-file
//                                     drops at <tx> <ty> of the window <target>; drag-file-editor
//                                     drags from the point of the plug-in window's editor, as
//                                     click-editor, and drops at the centre of the clip slot of
//                                     Live's Session view whose Accessibility title is <slot>
//
// hover, click and drag refuse, posting nothing, unless the screen is unlocked and <window> is
// the topmost window at the point, which a click and a drag check again after their hover,
// before the button goes down; the editor's commands also unless the point is inside the
// editor and the editor is the size given; a file drag also unless its window <target> is the
// topmost at the drop point, or, from the editor, unless exactly one slot has the title given,
// inside Live's main window, which is topmost at its centre; a drag also unless each of its moves is whole
// points, at least 1 on its longer axis and at most MAX_DRAG on either, and ends on a screen,
// and its hold is whole ms from 1 to MAX_HOLD_MS. click-drag refuses as a click and a drag do,
// both points checked before the click, and unless its wait is whole ms from 1 to MAX_HOLD_MS;
// after the click it checks only that <window> is still topmost at the drag's point, and
// doesn't wait out a notification's banner. A timed double-click refuses as a click does,
// both of its points checked before the first click, and unless its wait is whole ms from 1 to
// MAX_GAP_MS, its offset at most MAX_DOUBLE_OFFSET points either way and its click count 1 or
// 2; after the first click it checks only that <window> is still topmost at the second point.
// Exits 1 with the reason on stderr if anything fails, saying so if click-drag's click, or a
// timed double-click's first click, had happened.
//
// Once the run is stopped (ADR-0012), hover, click and drag post nothing but the release of a
// button this helper holds, and exit 3 saying so; close-menu posts no Escape, and exits 3 too. The run counts as stopped unless the helper
// can tell that it wasn't: the click token named in HARNESS_COMPUTER_USE_TOKEN can be read,
// and its folder written to. A run that has ended counts as stopped too, whatever became of
// its token, since the helper posts only while the process that started it is still its parent.
// So does a run that Stop signalled because it couldn't remove the token: the run passes the
// signal, SIGUSR2, on to this helper, which handles it from its start, whatever its command. A
// click or a drag with only that release left has happened. The helper posts it and exits 4,
// saying that too; so does a double-click stopped after its first click, which happened, and a
// held drag stopped during its hold, which releases the button at once, its first move
// having happened (ADR-0021), and a click-drag stopped after its click, which posts nothing
// more (ADR-0022), and a timed double-click stopped after its first click (ADR-0023). A
// helper that fails, or is sent SIGINT, SIGQUIT, SIGTERM or SIGHUP, while it holds the button
// or Shift releases them before it ends: by that signal, or with status 131 after SIGQUIT.
// A file drag's release before its drop first cancels its session with Escape, and exits 4 if
// the session didn't end, since the release may then have dropped the file (ADR-0025).

import AppKit
import ApplicationServices
import Foundation
import Vision

// Stop's last resort (ADR-0012). A Stop that can't remove the click token sends the run
// SIGUSR2, and the run passes it on to the helpers it has running. Handled before anything
// else, whatever the command, since the signal ends a program that doesn't handle it.
var stopSignalled: sig_atomic_t = 0
signal(SIGUSR2) { _ in stopSignalled = 1 }

// Stop (ADR-0012). The run names its click token in HARNESS_COMPUTER_USE_TOKEN: a file that
// exists while the run may click, which the pill's Stop removes.
let CLICK_TOKEN = ProcessInfo.processInfo.environment["HARNESS_COMPUTER_USE_TOKEN"]
let STOPPED_STATUS: Int32 = 3
// Stopped with only a button's release left: the click or the drag happened.
let HAPPENED_STATUS: Int32 = 4

// What the helper of a run that Stop on its pill stopped says.
let STOPPED_FROM_PILL = "harness-computer-use was stopped from its pill: this run clicks no more"

// The run that started this helper: its parent as it starts. A run that a signal killed
// leaves its token behind, and its helper gets process 1 for a parent.
let RUN = getppid()

// Why this helper may post no more, or nil while it may: while the run that started it is
// still its parent, Stop hasn't signalled it, and the token can be opened for reading and its
// folder can be written to and searched, so that Stop can remove the token. Anything else
// counts as stopped, since the helper can't tell that the run wasn't; device-ui.js reads the
// token the same way. A helper given no token, as on the click host, has no Stop to obey, and
// still posts no more once its run has ended.
func stopped() -> String? {
    // Process 1 from the start is a run that ended before the helper got going.
    if RUN == 1 || getppid() != RUN { return "harness-computer-use's run has ended: this helper clicks no more" }
    if stopSignalled != 0 { return STOPPED_FROM_PILL }
    guard let token = CLICK_TOKEN else { return nil }
    let folder = (token as NSString).deletingLastPathComponent
    func cantTell(_ why: String) -> String {
        "harness-computer-use can't tell that it wasn't stopped (\(why)), which counts as stopped: this run clicks no more"
    }
    if access(folder, W_OK | X_OK) != 0 {
        return cantTell(errno == ENOENT ? "the token's folder \(folder) is gone"
            : "the folder \(folder) can't be written to, so Stop couldn't remove the token")
    }
    let file = open(token, O_RDONLY)
    if file >= 0 {
        close(file)
        return nil
    }
    return errno == ENOENT ? STOPPED_FROM_PILL : cantTell("the token \(token) can't be read")
}

// The button-up event, while this helper holds the button. It is made before the button goes
// down, when failing to make it leaves nothing held, so that whatever fails with the button
// down has the event to release it with.
var held: CGEvent? = nil
// Whether this helper holds Shift down, for a Shift-click. A posted key event leaves its key
// held until its release is posted (live-notes.md), so every way out releases it (release).
var shiftHeld = false
let SHIFT_KEY: CGKeyCode = 56
// A signal that would end the helper, as Ctrl-C on the run does, is held back once the button
// goes down. The helper releases the button first, then ends by that signal (obeySignal).
let ENDING_SIGNALS = [SIGINT, SIGQUIT, SIGTERM, SIGHUP]
var signalled: sig_atomic_t = 0

// Where click-drag's click was, once it had happened (ADR-0022), for the helper to say so
// however it ends.
var clickedAt: CGPoint? = nil
// Where a timed double-click's first click was, once it had happened (ADR-0023), likewise.
var firstClickAt: CGPoint? = nil
// When either of those clicks was released, with no wait after the release, on the system's
// uptime clock in ns (clickDrag, timedDouble).
var bareReleaseAt: UInt64? = nil

func fail(_ message: String) -> Never {
    release()
    afterFirstRelease()
    let clicked = clickedAt.map { " (the click at \($0.x), \($0.y) had happened)" }
        ?? firstClickAt.map { " (the first click of the double-click at \($0.x), \($0.y) had happened)" } ?? ""
    FileHandle.standardError.write(Data((message + clicked + fileDragNote() + "\n").utf8))
    exit(fileDragMayHaveDropped ? HAPPENED_STATUS : 1)
}

func printJSON(_ value: Any) {
    let data = try! JSONSerialization.data(withJSONObject: value)
    print(String(data: data, encoding: .utf8)!)
}

// The normal (layer 0) windows on screen, front to back.
func windows() -> [[String: Any]] {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        as? [[String: Any]] ?? []
    return list.filter { ($0[kCGWindowLayer as String] as? Int ?? 1) == 0 }
}

func bounds(_ window: [String: Any]) -> CGRect {
    CGRect(dictionaryRepresentation: window[kCGWindowBounds as String] as! CFDictionary) ?? .zero
}

func number(_ window: [String: Any]) -> Int { window[kCGWindowNumber as String] as? Int ?? -1 }

func mainWindow() {
    let live = windows().filter { ($0[kCGWindowOwnerName as String] as? String) == "Live" }
    guard let window = live.max(by: { bounds($0).width * bounds($0).height < bounds($1).width * bounds($1).height })
    else { fail("Live has no window on screen") }
    let r = bounds(window)
    printJSON(["id": number(window), "x": r.minX, "y": r.minY, "w": r.width, "h": r.height])
}

func isLive(_ window: [String: Any]) -> Bool { (window[kCGWindowOwnerName as String] as? String) == "Live" }

func liveWindows() {
    printJSON(clickableWindows().filter(isLive).map { window -> [String: Any] in
        let r = bounds(window)
        return ["id": number(window), "title": window[kCGWindowName as String] as? String ?? "",
                "layer": window[kCGWindowLayer as String] as? Int ?? 0,
                "x": r.minX, "y": r.minY, "w": r.width, "h": r.height]
    })
}

// Live's Accessibility tree (ADR-0008). Live 12.4 names its device view's parts there; the
// search stays near the top, as the browser's lists below hold thousands of elements.
func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func children(_ element: AXUIElement) -> [AXUIElement] { attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] }

func frame(_ element: AXUIElement) -> CGRect {
    var origin = CGPoint.zero, size = CGSize.zero
    if let value = attribute(element, kAXPositionAttribute) { AXValueGetValue(value as! AXValue, .cgPoint, &origin) }
    if let value = attribute(element, kAXSizeAttribute) { AXValueGetValue(value as! AXValue, .cgSize, &size) }
    return CGRect(origin: origin, size: size)
}

func liveElement() -> AXUIElement {
    guard AXIsProcessTrusted() else { fail("Reading Live's window needs Accessibility for the terminal app") }
    let list = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []
    let pids = Set(list.filter(isLive).compactMap { $0[kCGWindowOwnerPID as String] as? Int })
    guard pids.count == 1, let pid = pids.first else { fail(pids.isEmpty ? "Live isn't running" : "More than one Live is running") }
    let app = AXUIElementCreateApplication(pid_t(pid))
    AXUIElementSetMessagingTimeout(app, 3)
    return app
}

func axWindows(_ app: AXUIElement) -> [AXUIElement] { attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? [] }

func within(_ element: AXUIElement, depth: Int, _ match: (AXUIElement) -> Bool) -> [AXUIElement] {
    (match(element) ? [element] : []) + (depth == 0 ? [] : children(element).flatMap { within($0, depth: depth - 1, match) })
}

let SHOW_PLUGIN_WINDOW = "Show/Hide Plug-In Window"

// The one device named `device` in Device Detail, which shows the selected track's devices.
func deviceElement(_ device: String) -> AXUIElement {
    let app = liveElement()
    let detail = axWindows(app).flatMap { within($0, depth: 3) { attribute($0, kAXTitleAttribute) as? String == "Device Detail" } }
    guard !detail.isEmpty else { fail("Live's Device Detail isn't in its window: is the Detail View shown?") }
    let devices = detail.flatMap(children).filter { attribute($0, kAXTitleAttribute) as? String == device }
    guard devices.count == 1 else {
        fail(devices.isEmpty ? "Device Detail shows no device named \(device): is it selected?" : "Device Detail shows \(devices.count) devices named \(device)")
    }
    return devices[0]
}

func printDevice(_ device: String) {
    let r = frame(deviceElement(device))
    printJSON(["x": r.minX, "y": r.minY, "w": r.width, "h": r.height])
}

// The Show/Hide Plug-In Window checkbox of the one device named `device` in Device Detail.
func pluginWindowButton(_ device: String) -> AXUIElement {
    guard let button = children(deviceElement(device)).first(where: { attribute($0, kAXDescriptionAttribute) as? String == SHOW_PLUGIN_WINDOW })
    else { fail("\(device) has no \(SHOW_PLUGIN_WINDOW) button: is it a plug-in?") }
    return button
}

func isOpen(_ button: AXUIElement) -> Bool { (attribute(button, kAXValueAttribute) as? Int ?? 0) == 1 }

func pluginWindow(_ action: String, _ device: String) {
    let button = pluginWindowButton(device)
    if action != "state" && isOpen(button) != (action == "open") {
        guard AXUIElementPerformAction(button, kAXPressAction as CFString) == .success
        else { fail("Pressing \(device)'s \(SHOW_PLUGIN_WINDOW) failed") }
        var tries = 0
        while isOpen(button) != (action == "open") {
            tries += 1
            if tries > 30 { fail("\(device)'s plug-in window didn't \(action)") }
            usleep(100_000)
        }
    }
    printJSON(["open": isOpen(button)])
}

// The editor in a plug-in's window: all of the window below Live's title bar, in whose middle,
// from top to bottom, the close button is (ADR-0008). Nil if the button isn't in the window's
// upper half, as when Accessibility gave no frame for it: the title bar isn't known then.
func editorFrame(window: CGRect, closeButton: CGRect) -> CGRect? {
    let titleBar = 2 * (closeButton.midY - window.minY)
    guard closeButton.height > 0, window.contains(closeButton), titleBar < window.height else { return nil }
    return CGRect(x: window.minX, y: window.minY + titleBar, width: window.width, height: window.height - titleBar)
}

// The plug-in window titled `title` (Live names it "<device>/<track>") and its editor. Only on
// screen while Live is in front and the display is on.
func pluginEditor(_ title: String) -> (id: Int, window: CGRect, editor: CGRect) {
    let shown = clickableWindows().filter { isLive($0) && $0[kCGWindowName as String] as? String == title }
    guard shown.count == 1 else {
        fail(shown.isEmpty ? "The plug-in window \(title) isn't on screen" : "\(shown.count) windows are titled \(title)")
    }
    let window = bounds(shown[0])
    let matching = axWindows(liveElement()).filter { attribute($0, kAXTitleAttribute) as? String == title && frame($0) == window }
    guard matching.count == 1 else { fail("Accessibility shows \(matching.count) windows titled \(title)") }
    guard let button = attribute(matching[0], kAXCloseButtonAttribute),
          let editor = editorFrame(window: window, closeButton: frame(button as! AXUIElement))
    else { fail("The plug-in window \(title) shows no close button in a title bar, so its editor can't be told from the title bar") }
    // A window that moved between the two reads would give a title bar of another height.
    guard frame(matching[0]) == window else { fail("The plug-in window \(title) moved while its title bar was read") }
    return (number(shown[0]), window, editor)
}

// How long a moved window may take to be where it was put.
let MOVE_WAIT_MS = 1000.0

// Moves the plug-in window titled `title` so that its top left is at `to`, through its
// Accessibility position, as plugin-window presses its button: no pointer moves (ADR-0026).
// A stopped run moves nothing, so Stop is looked for just before the move.
func moveEditor(_ title: String, to: CGPoint) {
    let (id, window, _) = pluginEditor(title)
    guard to.x == to.x.rounded(), to.y == to.y.rounded() else { fail("A plug-in window moves to whole points, not \(to.x), \(to.y)") }
    let moved = CGRect(origin: to, size: window.size)
    let corners = [CGPoint(x: moved.minX, y: moved.minY), CGPoint(x: moved.maxX - 1, y: moved.minY),
                   CGPoint(x: moved.minX, y: moved.maxY - 1), CGPoint(x: moved.maxX - 1, y: moved.maxY - 1)]
    for corner in corners {
        var count: UInt32 = 0
        guard CGGetDisplaysWithPoint(corner, 0, nil, &count) == .success, count > 0
        else { fail("The plug-in window \(title), \(window.width) x \(window.height) points, at \(to.x), \(to.y) would leave the screen") }
    }
    let matching = axWindows(liveElement()).filter { attribute($0, kAXTitleAttribute) as? String == title && frame($0) == window }
    guard matching.count == 1 else { fail("Accessibility shows \(matching.count) windows titled \(title)") }
    if let why = stopped() {
        FileHandle.standardError.write(Data("\(why). Not moved\n".utf8))
        exit(STOPPED_STATUS)
    }
    var point = to
    guard let value = AXValueCreate(.cgPoint, &point),
          AXUIElementSetAttributeValue(matching[0], kAXPositionAttribute as CFString, value) == .success
    else { fail("Live refused to move the plug-in window \(title)") }
    // The window server and Accessibility each report the move a moment apart, so the wait is
    // for both to have the window at `to`.
    let shownAt = { clickableWindows().first(where: { number($0) == id }).map { bounds($0).origin } }
    let deadline = Date().addingTimeInterval(MOVE_WAIT_MS / 1000)
    while (shownAt() != to || frame(matching[0]).origin != to) && Date() < deadline { usleep(20_000) }
    guard let at = shownAt(), at == to, frame(matching[0]).origin == to else {
        let at = shownAt().map { "at \($0.x), \($0.y)" } ?? "not on screen"
        fail("The plug-in window \(title) is \(at), not at \(to.x), \(to.y), \(Int(MOVE_WAIT_MS)) ms after it was moved")
    }
    printEditor(title)
}

func printEditor(_ title: String) {
    let (id, window, editor) = pluginEditor(title)
    printJSON(["id": id, "x": window.minX, "y": window.minY, "w": window.width, "h": window.height,
               "editor": ["x": editor.minX, "y": editor.minY, "w": editor.width, "h": editor.height]])
}

func text(in path: String) {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { fail("Cannot read \(path)") }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    do {
        try VNImageRequestHandler(cgImage: image).perform([request])
    } catch {
        fail("Text recognition failed: \(error)")
    }
    let (w, h) = (Double(image.width), Double(image.height))
    let lines = (request.results ?? []).compactMap { result -> [String: Any]? in
        guard let candidate = result.topCandidates(1).first else { return nil }
        let string = candidate.string
        let box = result.boundingBox // normalized, origin at the bottom left
        // Each word's own left edge, since a line's box takes in icons read as characters.
        let words = string.split(separator: " ").map { word -> [String: Any] in
            let edge = (try? candidate.boundingBox(for: word.startIndex..<word.endIndex))?.boundingBox.minX ?? box.minX
            return ["text": String(word), "x": edge * w]
        }
        return ["text": string, "x": box.minX * w, "y": (1 - box.maxY) * h, "w": box.width * w, "h": box.height * h,
                "words": words]
    }
    printJSON(["width": image.width, "lines": lines])
}

// Saves the rectangle `rect` of an image as a PNG: in points of an image `width` points
// wide, as a capture of a window is of its window. Each edge is rounded to a pixel by
// itself, so that a rectangle inside the image in points is inside it in pixels. Its size
// rounded by itself could end it a pixel past the edge. The PNG is given the image's
// resolution, which a capture carries (144 dpi on a display of 2 pixels per point). A PNG
// that gives none reads as 72 dpi, twice the size.
// sips can't do this, because it leaves an image whole, with no error, when the rectangle
// starts below the top and reaches the bottom edge, as a plug-in's editor does in its window
// (sips-316, macOS 26).
func crop(_ path: String, width: Double, _ rect: CGRect, to out: String) {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { fail("Cannot read \(path)") }
    let scale = Double(image.width) / width
    let (left, top) = ((rect.minX * scale).rounded(), (rect.minY * scale).rounded())
    let pixels = CGRect(x: left, y: top, width: (rect.maxX * scale).rounded() - left, height: (rect.maxY * scale).rounded() - top)
    guard pixels.width >= 1, pixels.height >= 1, CGRect(x: 0, y: 0, width: image.width, height: image.height).contains(pixels),
          let part = image.cropping(to: pixels)
    else { fail("\(rect) isn't inside the \(width) x \(Double(image.height) / scale) point image \(path)") }
    guard let destination = CGImageDestinationCreateWithURL(URL(fileURLWithPath: out) as CFURL, "public.png" as CFString, 1, nil)
    else { fail("Cannot write \(out)") }
    let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] ?? [:]
    let resolution = properties.filter { $0.key == kCGImagePropertyDPIWidth || $0.key == kCGImagePropertyDPIHeight }
    CGImageDestinationAddImage(destination, part, resolution as CFDictionary)
    if !CGImageDestinationFinalize(destination) { fail("Cannot write \(out)") }
}

// How long the screen has to be unlocked, and clear of loginwindow's window, in ms.
let UNLOCK_WAIT_MS = 3000.0

// Whether a window of loginwindow's covers the main display. Just after the display wakes,
// loginwindow keeps one over the screen for up to about a second after the session's lock
// flag has cleared (live-notes.md).
func loginwindowCovers() -> Bool {
    let screen = CGDisplayBounds(CGMainDisplayID())
    return clickableWindows().contains { ($0[kCGWindowOwnerName as String] as? String) == "loginwindow" && bounds($0).contains(screen) }
}

// A locked screen takes the events itself. The flag clears a moment after the display wakes,
// and loginwindow's window over the screen goes a moment after that. Both are waited for
// under the one limit. A window of loginwindow's still there then is left to the guard of the
// point, which names it.
func requireUnlocked() {
    let deadline = Date().addingTimeInterval(UNLOCK_WAIT_MS / 1000)
    while true {
        let session = CGSessionCopyCurrentDictionary() as? [String: Any]
        let locked = (session?["CGSSessionScreenIsLocked"] as? Bool) == true
        if !locked && !loginwindowCovers() { return }
        if Date() >= deadline {
            if locked { fail("The screen is locked") }
            return
        }
        usleep(100_000)
    }
}

// Every window on screen that can take a click, front to back: all layers, since a floating
// window (a plug-in's, layer 3) or the menu bar covers Live's main window, but none from the
// cursor's layer up, as the cursor is a window too and sits on the point after a hover. Nor
// harness-computer-use's own overlay (computer-use-overlay.swift, ADR-0012), which covers the
// screen and lets every click through: its title, and its program's name, cut short as macOS
// reports it. A window that reports no layer counts as a normal one (layer 0). Left out, it
// could cover the point unseen.
func clickableWindows() -> [[String: Any]] {
    let cursor = Int(CGWindowLevelForKey(.cursorWindow))
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        as? [[String: Any]] ?? []
    return list.filter { ($0[kCGWindowLayer as String] as? Int ?? 0) < cursor && !isOverlay($0) }
}

func isOverlay(_ window: [String: Any]) -> Bool {
    (window[kCGWindowName as String] as? String) == "harness-computer-use overlay"
        && (window[kCGWindowOwnerName as String] as? String ?? "").hasPrefix("computer-use-overlay")
}

// harness-computer-use's pill (ADR-0012), which takes clicks, so the guard doesn't skip it.
func isPill(_ window: [String: Any]) -> Bool {
    (window[kCGWindowName as String] as? String) == "harness-computer-use pill"
        && (window[kCGWindowOwnerName as String] as? String ?? "").hasPrefix("computer-use-overlay")
}

// While a notification banner shows, from any app, Notification Center holds a transparent
// window over the whole screen. Rather than guess whether the point is under the banner, the
// guard waits for that window to go.
let NOTIFICATION_WAIT_SECONDS = 10.0

func isNotificationCover(_ window: [String: Any]) -> Bool {
    (window[kCGWindowOwnerName as String] as? String) == "Notification Center"
        && bounds(window) == CGDisplayBounds(CGMainDisplayID())
}

func requireOnTop(_ id: Int, _ point: CGPoint) {
    let deadline = Date().addingTimeInterval(NOTIFICATION_WAIT_SECONDS)
    var top = clickableWindows().first(where: { bounds($0).contains(point) })
    while let cover = top, isNotificationCover(cover), Date() < deadline {
        if let why = stopped() { halt(why) }
        usleep(250_000)
        top = clickableWindows().first(where: { bounds($0).contains(point) })
    }
    guard let top else { fail("No window at the point") }
    if isNotificationCover(top) { fail("A notification has covered the screen for \(Int(NOTIFICATION_WAIT_SECONDS)) s") }
    if isPill(top) { fail("The point is under harness-computer-use's pill") }
    if number(top) != id {
        fail("The window at the point is \(top[kCGWindowOwnerName as String] ?? "?") \(number(top)), not \(id)")
    }
}

// `clicks`: the click count the event carries, 2 for a double-click's second press and release.
// A right button's event carries the right button, and every other the left (ADR-0024).
func mouseEvent(_ type: CGEventType, _ point: CGPoint, clicks: Int64 = 1) -> CGEvent {
    let button: CGMouseButton = type == .rightMouseDown || type == .rightMouseUp ? .right : .left
    guard let event = CGEvent(mouseEventSource: CGEventSource(stateID: .hidSystemState), mouseType: type,
                              mouseCursorPosition: point, mouseButton: button)
    else { fail("Cannot create a mouse event") }
    event.setIntegerValueField(.mouseEventClickState, value: clicks)
    return event
}

func emit(_ type: CGEventType, _ point: CGPoint, moved: CGVector? = nil, clicks: Int64 = 1) {
    let event = mouseEvent(type, point, clicks: clicks)
    if let moved {
        event.setIntegerValueField(.mouseEventDeltaX, value: Int64(moved.dx))
        event.setIntegerValueField(.mouseEventDeltaY, value: Int64(moved.dy))
    }
    event.post(tap: .cghidEventTap)
}

// The button up, for a click, a drag and a release alike, and then a wait, since a mouse event
// posted as the last thing a program does is lost (live-notes.md).
func buttonUp(_ point: CGPoint) {
    guard let up = held else { return }
    up.location = point
    up.post(tap: .cghidEventTap)
    held = nil
    // A signal held back cuts a sleep short, so the rest of it is slept again.
    var (wait, left) = (timespec(tv_sec: 0, tv_nsec: 100_000_000), timespec())
    while nanosleep(&wait, &left) != 0 && errno == EINTR { wait = left }
}

// Shift's key up, if this helper holds it, and then a wait, as after a button up, since an
// event posted as the last thing a program does is lost.
func releaseShift() {
    guard shiftHeld else { return }
    guard let up = CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: SHIFT_KEY, keyDown: false)
    else { return }
    up.flags = up.flags.subtracting(.maskShift)
    up.post(tap: .cghidEventTap)
    shiftHeld = false
    usleep(100_000)
}

// Holds Shift down, as a person does before a Shift-click. The mouse events made after it
// from the keyboard's state carry it. Ending signals are held back from here on, as once the
// button is down, so that Shift is released before the helper ends.
func pressShift() {
    obeySignal()
    if let why = stopped() { halt(why) }
    guard let down = CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: SHIFT_KEY, keyDown: true)
    else { fail("Cannot create a key event") }
    down.flags = down.flags.union(.maskShift)
    holdBackSignals()
    down.post(tap: .cghidEventTap)
    shiftHeld = true
    usleep(50_000)
}

// The events a helper that is halting or failing still posts: the button up where the pointer
// is, if it holds the button, and Shift's release, if it holds Shift. Returns that point.
@discardableResult func release() -> CGPoint? {
    defer { releaseShift() }
    guard let up = held else { return nil }
    // A release during a file drag's session would drop the file where the pointer is.
    cancelFileDrag()
    let point = CGEvent(source: nil)?.location ?? up.location
    buttonUp(point)
    return point
}

// A signal the helper was started ignoring, as under nohup, stays ignored.
func holdBackSignals() {
    for number in ENDING_SIGNALS {
        if let before = signal(number, { signalled = $0 }) { signal(number, before) }
    }
}

// Ends by a signal that was held back, once the button is up: dies by it, or after a quit
// signal exits with the status a shell reports for that death. The system writes a crash
// report for a program that dies by a quit signal, and a release that went as designed is no
// crash (ADR-0012).
func obeySignal() {
    guard signalled != 0 else { return }
    release()
    afterFirstRelease()
    let note = fileDragNote()
    if !note.isEmpty { FileHandle.standardError.write(Data("The helper was signalled\(note)\n".utf8)) }
    if signalled == SIGQUIT { exit(128 + SIGQUIT) }
    signal(signalled, SIG_DFL)
    raise(signalled)
}

// Ends a helper that the run's stop, for the reason `why`, lets post nothing more: by a
// signal held back, or else as stopped.
func halt(_ why: String) -> Never {
    // After click-drag's click, which had happened (ADR-0022).
    if clickedAt != nil { stoppedAfterClick(why) }
    // After a timed double-click's first click, which had happened (ADR-0023).
    if firstClickAt != nil { stoppedAfterFirstClick(why) }
    let released = release()
    obeySignal()
    let did = released.map { "released the button at \($0.x), \($0.y)" } ?? "held no button"
    FileHandle.standardError.write(Data("\(why), and the helper \(did)\(fileDragNote())\n".utf8))
    exit(fileDragMayHaveDropped ? HAPPENED_STATUS : STOPPED_STATUS)
}

// The one function a hover's, a click's and a drag's events leave from, the button-up apart
// (complete), so it checks Stop before each, as requireOnTop does while it waits. Stopped, it
// ends the helper with `onStop`: halt, unless what was posted before has happened.
func post(_ type: CGEventType, _ point: CGPoint, moved: CGVector? = nil, clicks: Int64 = 1,
          onStop: (String) -> Never = halt) {
    obeySignal()
    if let why = stopped() { onStop(why) }
    if type == .leftMouseDown || type == .rightMouseDown {
        // The release of the button pressed, which every way out posts (release).
        let up = mouseEvent(type == .rightMouseDown ? .rightMouseUp : .leftMouseUp, point, clicks: clicks)
        holdBackSignals()
        emit(type, point, clicks: clicks)
        held = up
    } else {
        emit(type, point, moved: moved)
    }
}

// The button-up that completes a click or a drag, posted whether or not the run is stopped,
// since the click or the drag has happened by then. A helper stopped by then ends as stopped
// all the same, with a status of its own and saying what happened, so that the run can clear
// up what the click did (ADR-0012). A signal held back comes first.
func complete(_ gesture: String, at point: CGPoint) {
    buttonUp(point)
    releaseShift()
    obeySignal()
    guard let why = stopped() else { return }
    FileHandle.standardError.write(Data("\(why), and the helper released the button at \(point.x), \(point.y): the \(gesture) had happened\n".utf8))
    exit(HAPPENED_STATUS)
}

// The longest drag either way, in points (ADR-0013).
let MAX_DRAG = 400.0

// Refuses a drag from `point` by `delta`, before any event is posted, unless it moves whole
// points, at least 1 on its longer axis and at most MAX_DRAG on either, and ends on a screen.
// Whole points, because a knob of one of Live's devices reads positions in whole points. What
// a fraction of a point turned would depend on the fraction the press point happens to have.
func requireDrag(_ point: CGPoint, _ delta: CGVector) {
    guard delta.dx == delta.dx.rounded(), delta.dy == delta.dy.rounded(),
          abs(delta.dx) <= MAX_DRAG, abs(delta.dy) <= MAX_DRAG, max(abs(delta.dx), abs(delta.dy)) >= 1
    else { fail("A drag moves whole points, at least 1 on its longer axis and at most \(Int(MAX_DRAG)) on either, not \(delta.dx), \(delta.dy)") }
    let end = CGPoint(x: point.x + delta.dx, y: point.y + delta.dy)
    var count: UInt32 = 0
    guard CGGetDisplaysWithPoint(end, 0, nil, &count) == .success, count > 0 else { fail("A drag to \(end) ends off screen") }
}

// The longest hold of a held drag, in ms (ADR-0021). It holds the person's mouse.
let MAX_HOLD_MS = 2000.0

// Refuses a hold, before any event is posted, unless it is whole ms from 1 to MAX_HOLD_MS.
func requireHold(_ ms: Double) {
    guard ms == ms.rounded(), ms >= 1, ms <= MAX_HOLD_MS
    else { fail("A drag holds still for whole ms, from 1 to \(Int(MAX_HOLD_MS)), not \(ms)") }
}

// A held drag's pause and second move (ADR-0021).
struct Hold {
    let ms: Double
    let then: CGVector
}

// Button down at `point`, one drag event at the end of `delta`, button up where the pointer
// then is. One event, not a path of steps. For every drag event, a knob of one of Live's
// devices adds how far that event is from the press point and, when the event has a vertical
// part, moves the pointer back there, so a path measured from the press point is counted
// again at each step (live-notes.md). A control that reads where the pointer is ends at the
// same value either way. The event carries the whole distance in its delta fields too, for
// controls that read how far the mouse moved.
//
// With `hold`, the button stays down and the pointer still for `hold.ms` after that event,
// then a second drag event goes to the press point plus both moves, carrying the second in
// its delta fields: placed from the press point, not from where the pointer is, which a
// control may have moved (ADR-0021).
func drag(_ point: CGPoint, by delta: CGVector, hold: Hold? = nil) {
    var end = CGPoint(x: point.x + delta.dx, y: point.y + delta.dy)
    post(.leftMouseDown, point)
    usleep(70_000)
    post(.leftMouseDragged, end, moved: delta)
    if let hold {
        holdStill(hold.ms)
        end = CGPoint(x: end.x + hold.then.dx, y: end.y + hold.then.dy)
        post(.leftMouseDragged, end, moved: hold.then, onStop: stoppedInHold)
    }
    usleep(50_000)
    // Live has moved the pointer back to the press point by now after a move with a vertical
    // part; after any other, and on other controls, it is at the end.
    complete("drag", at: CGEvent(source: nil)?.location ?? end)
}

// How often a hold looks for Stop and for an ending signal held back, in µs.
let HOLD_POLL_US: UInt64 = 10_000

// Posts nothing for `ms`, with the button down, on the system's uptime clock. Stop or an
// ending signal held back ends the hold within HOLD_POLL_US, the button released where the
// pointer is. A signal cuts a sleep short, so the wait is to a deadline, not a count of sleeps.
func holdStill(_ ms: Double) {
    waitUntil(DispatchTime.now().uptimeNanoseconds + UInt64(ms * 1_000_000), onStop: stoppedInHold)
}

// Posts nothing until `deadline`, on the system's uptime clock, looking for Stop and an ending
// signal held back every HOLD_POLL_US, and ends the helper with `onStop` on either.
func waitUntil(_ deadline: UInt64, onStop: (String) -> Never) {
    while true {
        obeySignal()
        if let why = stopped() { onStop(why) }
        let now = DispatchTime.now().uptimeNanoseconds
        if now >= deadline { return }
        usleep(UInt32(min(HOLD_POLL_US, (deadline - now) / 1000)))
    }
}

// Ends a held drag that Stop caught after its first move, before its second. The button comes
// up where the pointer is, and the helper exits as a gesture that had happened, since what
// the first move did happened (ADR-0021).
func stoppedInHold(_ why: String) -> Never {
    let point = release() ?? CGEvent(source: nil)?.location ?? .zero
    obeySignal()
    FileHandle.standardError.write(Data("\(why), and the helper released the button at \(point.x), \(point.y) during the drag's hold: its first move had happened, its second hadn't\n".utf8))
    exit(HAPPENED_STATUS)
}

// The longest wait between click-drag's click and its drag, in ms (ADR-0022): as a hold, it
// keeps the person's mouse.
let MAX_GAP_MS = MAX_HOLD_MS

// Refuses click-drag's wait, before any event is posted, unless it is whole ms from 1 to
// MAX_GAP_MS.
func requireGap(_ ms: Double) {
    guard ms == ms.rounded(), ms >= 1, ms <= MAX_GAP_MS
    else { fail("A click-drag waits whole ms, from 1 to \(Int(MAX_GAP_MS)), not \(ms)") }
}

// Ends a click-drag that Stop, or an ending signal, caught after its click, before its drag
// had happened: the button released where the pointer is if the drag's press was posted, and
// nothing more. The helper exits as a gesture that had happened, since the click had (ADR-0022).
func stoppedAfterClick(_ why: String) -> Never {
    let released = release()
    obeySignal()
    afterFirstRelease()
    let click = clickedAt ?? .zero
    let did = released.map { ", and the helper released the button at \($0.x), \($0.y)" } ?? ""
    FileHandle.standardError.write(Data("\(why)\(did), after the click at \(click.x), \(click.y): the click had happened, the drag hadn't\n".utf8))
    exit(HAPPENED_STATUS)
}

// Window `id` topmost at `point`, at once: no wait under a notification's banner, which would
// take click-drag's wait past its time, so the banner's cover refuses it as another window does.
func requireOnTopNow(_ id: Int, _ point: CGPoint) {
    guard let top = clickableWindows().first(where: { bounds($0).contains(point) }) else { fail("No window at the point") }
    if isPill(top) { fail("The point is under harness-computer-use's pill") }
    if number(top) != id {
        fail("The window at the point is \(top[kCGWindowOwnerName as String] ?? "?") \(number(top)), not \(id)")
    }
}

// A click at `click`, then the drag from `point` as drag does, its press posted `gapMs` after
// the click's release, or as soon after as the helper can (ADR-0022). Between them: one pointer
// move to `point`, as a person's pointer travels there, and the check that the window is still
// topmost there. Prints the time measured from the release to the press.
func clickDrag(_ id: Int, click: CGPoint, gapMs: Double, _ point: CGPoint, by delta: CGVector, hold: Hold?) {
    post(.leftMouseDown, click)
    usleep(70_000)
    // The release without buttonUp's wait, which would eat into the gap; the drag's events
    // that follow keep it from being the helper's last, and a helper that ends before them
    // waits first (afterFirstRelease).
    guard let up = held else { fail("The click's button isn't held") }
    up.location = click
    up.post(tap: .cghidEventTap)
    held = nil
    let released = DispatchTime.now().uptimeNanoseconds
    clickedAt = click
    bareReleaseAt = released
    post(.mouseMoved, point, onStop: stoppedAfterClick)
    requireOnTopNow(id, point)
    waitUntil(released + UInt64(gapMs * 1_000_000), onStop: stoppedAfterClick)
    let pressed = DispatchTime.now().uptimeNanoseconds
    // Stopped at the drag's press or first move, halt ends it as stoppedAfterClick does.
    drag(point, by: delta, hold: hold)
    printJSON(["gapMs": Double(pressed - released) / 1_000_000])
}

// A click; `double`, a double-click: a second press and release at the same point, 0.1 s after
// the first release (buttonUp's wait), carrying click count 2, as a person's second click does.
// Stop after the first click ends it there, as a click that happened (ADR-0019). `right`, a
// click with the right button, held as long as a left one (ADR-0024).
func press(_ point: CGPoint, double: Bool = false, right: Bool = false) {
    post(right ? .rightMouseDown : .leftMouseDown, point)
    usleep(70_000)
    guard double else { return complete(right ? "right-click" : "click", at: point) }
    buttonUp(point)
    obeySignal()
    if let why = stopped() {
        FileHandle.standardError.write(Data("\(why), after the first click of the double-click at \(point.x), \(point.y): that click had happened\n".utf8))
        exit(HAPPENED_STATUS)
    }
    post(.leftMouseDown, point, clicks: 2)
    usleep(70_000)
    complete("double-click", at: point)
}

// How far a timed double-click's second press may be from its first, either way, in points
// (ADR-0023).
let MAX_DOUBLE_OFFSET = 20.0

// Refuses a timed double-click, before any event is posted, unless its wait is whole ms from 1
// to MAX_GAP_MS, its offset at most MAX_DOUBLE_OFFSET points either way, and its click count 1
// or 2.
func requireDouble(_ ms: Double, _ offset: CGVector, _ clicks: Double) {
    guard ms == ms.rounded(), ms >= 1, ms <= MAX_GAP_MS
    else { fail("A double-click's second press comes whole ms after the first release, from 1 to \(Int(MAX_GAP_MS)), not \(ms)") }
    guard offset.dx.isFinite, offset.dy.isFinite, abs(offset.dx) <= MAX_DOUBLE_OFFSET, abs(offset.dy) <= MAX_DOUBLE_OFFSET
    else { fail("A double-click's second press is at most \(Int(MAX_DOUBLE_OFFSET)) points from its first either way, not \(offset.dx), \(offset.dy)") }
    guard clicks == 1 || clicks == 2 else { fail("A double-click's second press carries click count 1 or 2, not \(clicks)") }
}

// A timed double-click and a click-drag post their first release with no wait after it
// (timedDouble, clickDrag). A helper that ends within a button-up's wait of that release
// waits out the rest of it here first, since a mouse event posted as the last thing a
// program does is lost (live-notes.md). After a later button-up, whose own wait ends past
// this one, nothing is left to wait.
func afterFirstRelease() {
    guard let released = bareReleaseAt else { return }
    let deadline = released + 100_000_000
    // A signal held back cuts a sleep short, so the wait is to a deadline.
    while true {
        let now = DispatchTime.now().uptimeNanoseconds
        if now >= deadline { return }
        usleep(UInt32((deadline - now) / 1000))
    }
}

// Ends a timed double-click that Stop caught after its first click, before its second press:
// the button released where the pointer is if the second press was posted, and nothing more.
// The helper exits as a gesture that had happened, as ADR-0019's double-click does. An ending
// signal held back ends the helper by that signal instead (obeySignal), after the same release.
func stoppedAfterFirstClick(_ why: String) -> Never {
    let released = release()
    obeySignal()
    afterFirstRelease()
    let first = firstClickAt ?? .zero
    let did = released.map { ", and the helper released the button at \($0.x), \($0.y)" } ?? ""
    FileHandle.standardError.write(Data("\(why)\(did), after the first click of the double-click at \(first.x), \(first.y): that click had happened\n".utf8))
    exit(HAPPENED_STATUS)
}

// A double-click whose second press comes `gapMs` after the first release, or as soon after as
// the helper can, at `second`, carrying click count `clicks` (ADR-0023). Between them: a pointer
// move to `second` if it isn't the first point, and the check that the window is still topmost
// there. Prints the time measured from the release to the press, and the click count.
func timedDouble(_ id: Int, _ point: CGPoint, second: CGPoint, gapMs: Double, clicks: Int64) {
    post(.leftMouseDown, point)
    usleep(70_000)
    // The release without buttonUp's wait, which would eat into the gap; the second click's
    // events that follow keep it from being the helper's last, and a helper that ends before
    // them waits first (afterFirstRelease).
    guard let up = held else { fail("The first click's button isn't held") }
    up.location = point
    up.post(tap: .cghidEventTap)
    held = nil
    let released = DispatchTime.now().uptimeNanoseconds
    firstClickAt = point
    bareReleaseAt = released
    if second != point { post(.mouseMoved, second, onStop: stoppedAfterFirstClick) }
    requireOnTopNow(id, second)
    waitUntil(released + UInt64(gapMs * 1_000_000), onStop: stoppedAfterFirstClick)
    let pressed = DispatchTime.now().uptimeNanoseconds
    post(.leftMouseDown, second, clicks: clicks, onStop: stoppedAfterFirstClick)
    usleep(70_000)
    complete("double-click", at: second)
    printJSON(["gapMs": Double(pressed - released) / 1_000_000, "clicks": clicks])
}

// The furthest close-menu's time may lie ahead, in ms: the longest hold of a context menu
// (ADR-0024), as device-ui.js holds it.
let MAX_MENU_HOLD_MS = 10000.0
// How long close-menu waits for the menu to go after Escape, in ms.
let MENU_GONE_MS = 2000.0
let ESCAPE_KEY: CGKeyCode = 53

// Live's window `id`, if it is on screen above layer 0, as a menu is.
func liveMenu(_ id: Int) -> [String: Any]? {
    clickableWindows().first { isLive($0) && number($0) == id && ($0[kCGWindowLayer as String] as? Int ?? 0) > 0 }
}

// Closes the context menu `id` at `at`, ms since 1970 on the system's clock, which the run reads
// too (ADR-0024). The wait is in the helper, so that the menu closes at the time given, not a
// helper's start or an osascript's later. Stop during the wait ends it as stopped, and the run
// closes the menu. Then, unless the menu has gone or Live isn't frontmost, which a key would
// not reach, it posts Escape's press and release, and waits for the menu to go.
func closeMenu(_ id: Int, at: Double) {
    let ahead = at - Date().timeIntervalSince1970 * 1000
    guard at.isFinite, ahead <= MAX_MENU_HOLD_MS
    else { fail("close-menu's time is at most \(Int(MAX_MENU_HOLD_MS)) ms ahead, not \(at)") }
    if ahead > 0 { waitUntil(DispatchTime.now().uptimeNanoseconds + UInt64(ahead * 1_000_000), onStop: halt) }
    guard let menu = liveMenu(id) else { fail("The menu \(id) isn't open") }
    let pid = menu[kCGWindowOwnerPID as String] as? Int ?? -1
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid_t(pid)
    else { fail("Live isn't frontmost, so Escape would not reach the menu \(id)") }
    obeySignal()
    if let why = stopped() { halt(why) }
    let source = CGEventSource(stateID: .hidSystemState)
    guard let down = CGEvent(keyboardEventSource: source, virtualKey: ESCAPE_KEY, keyDown: true),
          let up = CGEvent(keyboardEventSource: source, virtualKey: ESCAPE_KEY, keyDown: false)
    else { fail("Cannot create a key event") }
    down.post(tap: .cghidEventTap)
    let escaped = Date().timeIntervalSince1970 * 1000
    up.post(tap: .cghidEventTap)
    let deadline = Date().addingTimeInterval(MENU_GONE_MS / 1000)
    // Also keeps the key's release from being the helper's last event, which would be lost.
    repeat { usleep(20_000) } while liveMenu(id) != nil && Date() < deadline
    if liveMenu(id) != nil { fail("The menu \(id) was still open \(Int(MENU_GONE_MS)) ms after Escape") }
    printJSON(["escapedAt": escaped])
}

// A file drag (ADR-0025). The control starts the system's drag session on a drag event; the
// session shows as a window of the control's app at the dragging layer, topmost everywhere,
// until it ends.
let FILE_DRAG_FIRST_MOVE = 8.0
let FILE_DRAG_SESSION_MS = 1000.0
let FILE_DRAG_DWELL_MS = 250.0
let FILE_DRAG_DWELL_EVERY_MS = 50.0
// How long the session's window may take to go, after the drop or after Escape.
let FILE_DRAG_GONE_MS = 2000.0
// How long the session's window must stay unlisted to count as gone. As a session starts to
// slide its image back, after Escape or a drop the target refused, the window server lists no
// such window for a moment, then lists it again until the slide ends (live-notes.md).
let FILE_DRAG_UNLISTED_MS = 150.0
let DRAGGING_LAYER = Int(CGWindowLevelForKey(.draggingWindow))

// While a file drag's session may be running, from its press until its release: the control's
// app, the session windows it had before the press, and the time by which its session must
// show, in uptime nanoseconds.
var fileDrag: (pid: Int, before: Set<Int>, shownBy: UInt64)? = nil
// What cancelling the session did, for the error to say: nil if nothing was cancelled.
var fileDragCancelled: Bool? = nil
var fileDragMayHaveDropped: Bool { fileDragCancelled == false }

func fileDragNote() -> String {
    switch fileDragCancelled {
    case true: return ", after cancelling the file drag with Escape: nothing was dropped"
    case false: return ", but the file drag's session was still on screen \(Int(FILE_DRAG_GONE_MS)) ms after Escape: the file may have been dropped where the pointer was"
    default: return ""
    }
}

// The windows of the app `pid` at the dragging layer, on screen.
func sessionWindows(_ pid: Int) -> Set<Int> {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
    return Set(list.filter { ($0[kCGWindowLayer as String] as? Int) == DRAGGING_LAYER && ($0[kCGWindowOwnerPID as String] as? Int) == pid }.map(number))
}

func sessionShown(_ drag: (pid: Int, before: Set<Int>)) -> Bool { !sessionWindows(drag.pid).subtracting(drag.before).isEmpty }

// Waits up to `ms` for `done`, looking every 10 ms. Posts nothing, and doesn't look for Stop:
// it runs on the ways out too.
func waitFor(_ ms: Double, _ done: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(ms / 1000)
    while !done() {
        if Date() >= deadline { return false }
        usleep(10_000)
    }
    return true
}

// Waits up to `ms` for the session's window to go: unlisted in every reading for
// FILE_DRAG_UNLISTED_MS, since one reading without it can fall in the moment a session that is
// still on leaves it out. Looks every 10 ms, calling `each` first. Posts nothing, and doesn't
// look for Stop itself: it runs on the ways out too.
func sessionGone(_ drag: (pid: Int, before: Set<Int>), within ms: Double, each: () -> Void = {}) -> Bool {
    let deadline = DispatchTime.now().uptimeNanoseconds + UInt64(ms * 1_000_000)
    var unlistedSince: UInt64? = nil
    while true {
        each()
        let now = DispatchTime.now().uptimeNanoseconds
        if sessionShown(drag) {
            unlistedSince = nil
            if now >= deadline { return false }
        } else if let since = unlistedSince {
            if now - since >= UInt64(FILE_DRAG_UNLISTED_MS * 1_000_000) { return true }
        } else {
            unlistedSince = now
        }
        usleep(10_000)
    }
}

// Cancels a file drag's session before its button comes up anywhere but at the drop: Escape,
// with no modifier flags, which ends the session with no drop also while Control, Option and
// Command are held, then a wait for the session's window to go. A session not yet shown is
// waited for until the time it has to show by, since a session that starts after the button
// comes up drops the file where the pointer was. Records what it did for the error.
func cancelFileDrag() {
    guard let drag = fileDrag else { return }
    fileDrag = nil
    let now = DispatchTime.now().uptimeNanoseconds
    let showMs = drag.shownBy > now ? Double(drag.shownBy - now) / 1_000_000 : 0
    guard waitFor(showMs, { sessionShown((drag.pid, drag.before)) }) else { return }
    let source = CGEventSource(stateID: .hidSystemState)
    for down in [true, false] {
        guard let key = CGEvent(keyboardEventSource: source, virtualKey: ESCAPE_KEY, keyDown: down) else { continue }
        key.flags = []
        key.post(tap: .cghidEventTap)
    }
    fileDragCancelled = sessionGone((drag.pid, drag.before), within: FILE_DRAG_GONE_MS)
}

// The window at the point, front to back, leaving out a file drag's session windows, which
// cover every point while it lasts.
func requireOnTopDuringDrag(_ id: Int, _ point: CGPoint) {
    guard let top = clickableWindows().first(where: { ($0[kCGWindowLayer as String] as? Int) != DRAGGING_LAYER && bounds($0).contains(point) })
    else { fail("No window at the drop point") }
    if number(top) != id {
        fail("The window at the drop point is now \(top[kCGWindowOwnerName as String] ?? "?") \(number(top)), not \(id)")
    }
}

func ownerPid(_ id: Int) -> Int {
    guard let window = clickableWindows().first(where: { number($0) == id }), let pid = window[kCGWindowOwnerPID as String] as? Int
    else { fail("The window \(id) isn't on screen") }
    return pid
}

// Presses at `point`, moves FILE_DRAG_FIRST_MOVE points toward `target`, and waits for the
// session that the control of the app `pid` starts. Then moves to `target`, in the window
// `targetId`, posts a drag event there every FILE_DRAG_DWELL_EVERY_MS for FILE_DRAG_DWELL_MS, so
// the target sees the drag before the drop, checks the window is still topmost there, and
// releases: the drop. Waits for the session's window to go, since it covers every point and
// the next press would find it on top; a Stop or an ending signal during that wait ends the
// helper at once, as after any gesture that had happened. Both ends were checked before
// (ADR-0025).
func dragFile(_ point: CGPoint, pid: Int, to target: CGPoint, targetId: Int) {
    let before = sessionWindows(pid)
    let distance = hypot(target.x - point.x, target.y - point.y)
    let scale = min(1, FILE_DRAG_FIRST_MOVE / max(distance, 1))
    let first = CGPoint(x: (point.x + (target.x - point.x) * scale).rounded(), y: (point.y + (target.y - point.y) * scale).rounded())
    post(.leftMouseDown, point)
    // The cancel is armed from the press, since a control may start its session on mouse-down,
    // before any drag event. Such a session has as long to show from the press as one has from
    // the first drag event.
    fileDrag = (pid, before, DispatchTime.now().uptimeNanoseconds + UInt64(FILE_DRAG_SESSION_MS * 1_000_000))
    usleep(70_000)
    post(.leftMouseDragged, first, moved: CGVector(dx: first.x - point.x, dy: first.y - point.y))
    let shownBy = DispatchTime.now().uptimeNanoseconds + UInt64(FILE_DRAG_SESSION_MS * 1_000_000)
    fileDrag = (pid, before, shownBy)
    while !sessionShown((pid, before)) {
        obeySignal()
        if let why = stopped() { halt(why) }
        if DispatchTime.now().uptimeNanoseconds >= shownBy {
            // No session: the release is a plain one, on the control.
            fileDrag = nil
            fail("The control at \(point.x), \(point.y) started no file drag within \(Int(FILE_DRAG_SESSION_MS)) ms of a drag of \(Int(FILE_DRAG_FIRST_MOVE)) points")
        }
        usleep(10_000)
    }
    post(.leftMouseDragged, target, moved: CGVector(dx: target.x - first.x, dy: target.y - first.y))
    for _ in 0..<Int(FILE_DRAG_DWELL_MS / FILE_DRAG_DWELL_EVERY_MS) {
        waitUntil(DispatchTime.now().uptimeNanoseconds + UInt64(FILE_DRAG_DWELL_EVERY_MS * 1_000_000), onStop: halt)
        post(.leftMouseDragged, target, moved: .zero)
    }
    requireOnTopDuringDrag(targetId, target)
    // From here the release is the drop.
    fileDrag = nil
    complete("file drag", at: target)
    let gone = sessionGone((pid, before), within: FILE_DRAG_GONE_MS) {
        obeySignal()
        if let why = stopped() {
            FileHandle.standardError.write(Data("\(why), and the helper released the button at \(target.x), \(target.y): the file drag had happened\n".utf8))
            exit(HAPPENED_STATUS)
        }
    }
    if !gone {
        // The drop was posted, so the error says done, as for a gesture that had happened.
        FileHandle.standardError.write(Data("The file drag's session was still on screen \(Int(FILE_DRAG_GONE_MS)) ms after the drop had been posted: the drop had happened\n".utf8))
        exit(HAPPENED_STATUS)
    }
}

// Live's main window: its id and frame.
func mainLiveWindow() -> (Int, CGRect) {
    let live = windows().filter(isLive)
    guard let window = live.max(by: { bounds($0).width * bounds($0).height < bounds($1).width * bounds($1).height })
    else { fail("Live has no window on screen") }
    return (number(window), bounds(window))
}

// The centre of the one clip slot of Live's Session view titled `title`, inside the slots' group
// as it is in view and in Live's main window, whole points, with Live's main window topmost there
// (ADR-0025).
func clipSlotPoint(_ title: String, under editor: (id: Int, title: String)) -> (Int, CGPoint) {
    let (id, window) = mainLiveWindow()
    let groups = axWindows(liveElement()).flatMap { within($0, depth: 3) { attribute($0, kAXTitleAttribute) as? String == "Slots" } }
    guard !groups.isEmpty else { fail("Live's window shows no clip slots: is the Session view shown?") }
    // Live lists every slot, those scrolled out of view too, with frames outside the slots' group,
    // some over other parts of its window (live-notes.md).
    let slots = groups.flatMap { group in children(group).filter { attribute($0, kAXTitleAttribute) as? String == title }.map { (frame(group), frame($0)) } }
    guard slots.count == 1 else {
        fail(slots.isEmpty ? "The Session view shows no clip slot titled \"\(title)\": is the slot empty?" : "The Session view shows \(slots.count) clip slots titled \"\(title)\"")
    }
    let (shown, slot) = slots[0]
    guard shown.contains(slot) else { fail("The clip slot \"\(title)\" at \(slot) is scrolled out of the Session view's slots at \(shown)") }
    let point = CGPoint(x: slot.midX.rounded(), y: slot.midY.rounded())
    var count: UInt32 = 0
    guard window.contains(slot), CGGetDisplaysWithPoint(point, 0, nil, &count) == .success, count > 0
    else { fail("The clip slot \"\(title)\" at \(slot) isn't inside Live's main window on screen") }
    // Live opens a plug-in's window over the Session view, so say so in plain words.
    if clickableWindows().first(where: { bounds($0).contains(point) }).map(number) == editor.id {
        fail("The plug-in window \(editor.title) covers the clip slot \"\(title)\" at \(point.x), \(point.y): move the window, or drop on a slot it leaves clear")
    }
    requireOnTop(id, point)
    return (id, point)
}

// Within this of a size counts as that size, since Accessibility reports whole points.
let SIZE_TOLERANCE = 0.5

// The plug-in window's id and the screen point of <x> <y> in its editor, if the editor is
// `size` and the point inside it.
func editorPoint(_ title: String, _ x: Double, _ y: Double, _ size: CGSize) -> (Int, CGPoint) {
    let (id, _, editor) = pluginEditor(title)
    if abs(editor.width - size.width) > SIZE_TOLERANCE || abs(editor.height - size.height) > SIZE_TOLERANCE {
        fail("The editor of \(title) is \(editor.width) x \(editor.height) points, not \(size.width) x \(size.height)")
    }
    guard x > 0, y > 0, x < editor.width, y < editor.height else {
        fail("\(x), \(y) isn't inside the editor of \(title), \(editor.width) x \(editor.height) points")
    }
    return (id, CGPoint(x: editor.minX + x, y: editor.minY + y))
}

// To the point, checked on top before and after the hover, since a window can come over the
// point while the pointer travels, and Live hides a plug-in's window when it leaves the front.
func aim(_ id: Int, _ point: CGPoint) {
    requireOnTop(id, point)
    hover(point)
    requireOnTop(id, point)
}

// Two moves, because the Info View updates when the pointer moves, not when it arrives. The
// first is off the control, because after Escape closed a menu, the Info View stayed blank
// while the pointer moved within the control that opened it.
func hover(_ point: CGPoint) {
    post(.mouseMoved, CGPoint(x: point.x - 15, y: point.y - 10))
    usleep(120_000)
    post(.mouseMoved, point)
    usleep(120_000)
}

let arguments = CommandLine.arguments
func pointer(gestures: [String] = []) -> (Int, CGPoint) {
    let usage = "usage: device-ui \(arguments[1]) <window> <x> <y>" + gestures.map { " [\($0)]" }.joined(separator: "")
    guard arguments.count == 5 || (arguments.count == 6 && gestures.contains(arguments[5])),
          let id = Int(arguments[2]), let x = Double(arguments[3]), let y = Double(arguments[4])
    else { fail(usage) }
    return (id, CGPoint(x: x, y: y))
}

switch arguments.count > 1 ? arguments[1] : "" {
case "window":
    mainWindow()
case "windows":
    liveWindows()
case "text":
    guard arguments.count == 3 else { fail("usage: device-ui text <png>") }
    text(in: arguments[2])
case "crop":
    let numbers = arguments.dropFirst(3).prefix(5).compactMap { Double($0) }
    guard arguments.count == 9, numbers.count == 5, numbers[0] > 0 else { fail("usage: device-ui crop <png> <width> <x> <y> <w> <h> <out>") }
    crop(arguments[2], width: numbers[0], CGRect(x: numbers[1], y: numbers[2], width: numbers[3], height: numbers[4]), to: arguments[8])
case "hover":
    let (id, point) = pointer()
    requireUnlocked()
    requireOnTop(id, point)
    hover(point)
case "click" where arguments.count > 6:
    let numbers = arguments.dropFirst(6).compactMap { Double($0) }
    guard arguments.count == 10, arguments[5] == "double", let id = Int(arguments[2]), let x = Double(arguments[3]), let y = Double(arguments[4]), numbers.count == 4
    else { fail("usage: device-ui click <window> <x> <y> [double [<ms> <dx> <dy> <clicks>] | shift]") }
    let offset = CGVector(dx: numbers[1], dy: numbers[2])
    requireDouble(numbers[0], offset, numbers[3])
    let point = CGPoint(x: x, y: y)
    let second = CGPoint(x: x + offset.dx, y: y + offset.dy)
    requireUnlocked()
    requireOnTop(id, second)
    aim(id, point)
    timedDouble(id, point, second: second, gapMs: numbers[0], clicks: Int64(numbers[3]))
case "click":
    let (id, point) = pointer(gestures: ["double", "shift"])
    let gesture = arguments.count == 6 ? arguments[5] : ""
    requireUnlocked()
    aim(id, point)
    // Shift goes down after the aim's checks and hover, just before the button.
    if gesture == "shift" { pressShift() }
    press(point, double: gesture == "double")
case "plugin-window":
    guard arguments.count == 4, ["state", "open", "close"].contains(arguments[2])
    else { fail("usage: device-ui plugin-window state|open|close <device>") }
    pluginWindow(arguments[2], arguments[3])
case "device":
    guard arguments.count == 3 else { fail("usage: device-ui device <title>") }
    printDevice(arguments[2])
case "plugin-editor":
    guard arguments.count == 3 else { fail("usage: device-ui plugin-editor <title>") }
    printEditor(arguments[2])
case "editor-frame":
    let numbers = arguments.dropFirst(2).compactMap { Double($0) }
    guard arguments.count == 10, numbers.count == 8 else { fail("usage: device-ui editor-frame <x> <y> <w> <h> <bx> <by> <bw> <bh>") }
    let frames = [0, 4].map { CGRect(x: numbers[$0], y: numbers[$0 + 1], width: numbers[$0 + 2], height: numbers[$0 + 3]) }
    guard let editor = editorFrame(window: frames[0], closeButton: frames[1]) else { fail("No title bar can be told from a close button at \(frames[1]) in a window at \(frames[0])") }
    printJSON(["x": editor.minX, "y": editor.minY, "w": editor.width, "h": editor.height])
case "plugin-move":
    guard arguments.count == 5, let x = Double(arguments[3]), let y = Double(arguments[4]), x.isFinite, y.isFinite
    else { fail("usage: device-ui plugin-move <title> <x> <y>") }
    moveEditor(arguments[2], to: CGPoint(x: x, y: y))
case "click-editor", "drag-editor":
    let dragging = arguments[1] == "drag-editor"
    let right = !dragging && arguments.count == 8 && arguments[7] == "right"
    let numbers = arguments.dropFirst(3).prefix(dragging ? 6 : 4).compactMap { Double($0) }
    guard arguments.count == (dragging ? 9 : right ? 8 : 7), numbers.count == (dragging ? 6 : 4)
    else { fail("usage: device-ui click-editor <title> <x> <y> <w> <h> [right] | drag-editor <title> <x> <y> <w> <h> <dx> <dy>") }
    requireUnlocked()
    let (id, point) = editorPoint(arguments[2], numbers[0], numbers[1], CGSize(width: numbers[2], height: numbers[3]))
    if dragging {
        let delta = CGVector(dx: numbers[4], dy: numbers[5])
        requireDrag(point, delta)
        aim(id, point)
        drag(point, by: delta)
    } else {
        aim(id, point)
        press(point, right: right)
    }
case "drag":
    let numbers = arguments.dropFirst(3).prefix(4).compactMap { Double($0) }
    let holding = arguments.dropFirst(8).compactMap { Double($0) }
    guard arguments.count == 7 || (arguments.count == 11 && arguments[7] == "hold" && holding.count == 3),
          let id = Int(arguments[2]), numbers.count == 4
    else { fail("usage: device-ui drag <window> <x> <y> <dx> <dy> [hold <ms> <dx2> <dy2>]") }
    let (point, delta) = (CGPoint(x: numbers[0], y: numbers[1]), CGVector(dx: numbers[2], dy: numbers[3]))
    requireDrag(point, delta)
    let hold = holding.isEmpty ? nil : Hold(ms: holding[0], then: CGVector(dx: holding[1], dy: holding[2]))
    if let hold {
        requireHold(hold.ms)
        requireDrag(CGPoint(x: point.x + delta.dx, y: point.y + delta.dy), hold.then)
    }
    requireUnlocked()
    aim(id, point)
    drag(point, by: delta, hold: hold)
case "drag-file":
    let numbers = arguments.dropFirst(2).compactMap { Double($0) }
    guard arguments.count == 8, numbers.count == 6, let id = Int(arguments[2]), let targetId = Int(arguments[5])
    else { fail("usage: device-ui drag-file <window> <x> <y> <target> <tx> <ty>") }
    let (point, target) = (CGPoint(x: numbers[1], y: numbers[2]), CGPoint(x: numbers[4], y: numbers[5]))
    requireUnlocked()
    requireOnTop(targetId, target)
    let pid = ownerPid(id)
    aim(id, point)
    dragFile(point, pid: pid, to: target, targetId: targetId)
case "drag-file-editor":
    let numbers = arguments.dropFirst(3).prefix(4).compactMap { Double($0) }
    guard arguments.count == 8, numbers.count == 4
    else { fail("usage: device-ui drag-file-editor <title> <x> <y> <w> <h> <slot>") }
    requireUnlocked()
    let (id, point) = editorPoint(arguments[2], numbers[0], numbers[1], CGSize(width: numbers[2], height: numbers[3]))
    let (targetId, target) = clipSlotPoint(arguments[7], under: (id, arguments[2]))
    let pid = ownerPid(id)
    aim(id, point)
    dragFile(point, pid: pid, to: target, targetId: targetId)
case "close-menu":
    guard arguments.count == 4, let id = Int(arguments[2]), let at = Double(arguments[3])
    else { fail("usage: device-ui close-menu <window> <at>") }
    closeMenu(id, at: at)
case "click-drag":
    let numbers = arguments.dropFirst(3).prefix(7).compactMap { Double($0) }
    let holding = arguments.dropFirst(11).compactMap { Double($0) }
    guard arguments.count == 10 || (arguments.count == 14 && arguments[10] == "hold" && holding.count == 3),
          let id = Int(arguments[2]), numbers.count == 7
    else { fail("usage: device-ui click-drag <window> <cx> <cy> <ms> <x> <y> <dx> <dy> [hold <ms> <dx2> <dy2>]") }
    let click = CGPoint(x: numbers[0], y: numbers[1])
    let (point, delta) = (CGPoint(x: numbers[3], y: numbers[4]), CGVector(dx: numbers[5], dy: numbers[6]))
    requireGap(numbers[2])
    requireDrag(point, delta)
    let hold = holding.isEmpty ? nil : Hold(ms: holding[0], then: CGVector(dx: holding[1], dy: holding[2]))
    if let hold {
        requireHold(hold.ms)
        requireDrag(CGPoint(x: point.x + delta.dx, y: point.y + delta.dy), hold.then)
    }
    requireUnlocked()
    requireOnTop(id, point)
    aim(id, click)
    clickDrag(id, click: click, gapMs: numbers[2], point, by: delta, hold: hold)
default:
    fail("usage: device-ui window | windows | device <title> | text <png> | crop <png> <width> <x> <y> <w> <h> <out> | hover <window> <x> <y> | click <window> <x> <y> [double [<ms> <dx> <dy> <clicks>] | shift] | "
        + "plugin-window state|open|close <device> | plugin-editor <title> | editor-frame <x> <y> <w> <h> <bx> <by> <bw> <bh> | plugin-move <title> <x> <y> | click-editor <title> <x> <y> <w> <h> [right] | "
        + "drag <window> <x> <y> <dx> <dy> [hold <ms> <dx2> <dy2>] | "
        + "click-drag <window> <cx> <cy> <ms> <x> <y> <dx> <dy> [hold <ms> <dx2> <dy2>] | drag-editor <title> <x> <y> <w> <h> <dx> <dy> | "
        + "close-menu <window> <at> | drag-file <window> <x> <y> <target> <tx> <ty> | drag-file-editor <title> <x> <y> <w> <h> <slot>")
}
