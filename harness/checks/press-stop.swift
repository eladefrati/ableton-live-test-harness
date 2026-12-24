// Presses Stop on harness-computer-use's pill for pointer-guards.js, as a click on it would:
// through Accessibility, the button labelled "Stop" in the windows of the overlay <pid>
// (computer-use-overlay.swift). Once pressed the button is labelled "Stopping", and is
// pressed by that label too. Accessibility delivers that press whether or not a click
// would reach the button, which then lies under the view its light is drawn in.
//
//   press-stop <pid> [<run> | --click]
//
// With <run>, a run of the check's own, it finds the button, ends that process with SIGTERM
// and presses as soon as it has gone: sooner than the overlay looks for its run again.
//
// With --click it presses with a real mouse click instead, posted as events: the pointer
// moves to the middle of the button, as Accessibility frames it, and the left button goes
// down and comes up there. It clicks only where the overlay's pill is the topmost window.
//
// Exits 1, saying why, if the overlay shows no such button or refuses the press, or, with
// --click, if the pill isn't the topmost window at the button, posting nothing. An overlay
// whose run has ended obeys by ending before it answers, which Accessibility reports as a
// press it couldn't complete. That counts as pressed.

import ApplicationServices
import Foundation

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func stopButton(in element: AXUIElement, depth: Int) -> AXUIElement? {
    if attribute(element, kAXRoleAttribute) as? String == kAXButtonRole,
       ["Stop", "Stopping"].contains(attribute(element, kAXDescriptionAttribute) as? String) {
        return element
    }
    guard depth > 0 else { return nil }
    return (attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []).lazy.compactMap { stopButton(in: $0, depth: depth - 1) }.first
}

// A real click on `button`, of the overlay `pid`: a pointer move to its middle, the left button
// down and up. Never a click on anything else: only where that overlay's pill is the topmost
// window under the cursor's layer. The button is held as long as the click helper holds one,
// with ending signals ignored meanwhile, so that it always comes up.
func click(_ button: AXUIElement, of pid: pid_t) {
    var (origin, size) = (CGPoint.zero, CGSize.zero)
    guard let position = attribute(button, kAXPositionAttribute), let extent = attribute(button, kAXSizeAttribute),
          AXValueGetValue(position as! AXValue, .cgPoint, &origin), AXValueGetValue(extent as! AXValue, .cgSize, &size),
          size.width > 0, size.height > 0
    else { fail("The Stop button's frame couldn't be read") }
    let point = CGPoint(x: origin.x + size.width / 2, y: origin.y + size.height / 2)
    let cursor = Int(CGWindowLevelForKey(.cursorWindow))
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    let top = list.first { window in
        (window[kCGWindowLayer as String] as? Int ?? 0) < cursor
            && (CGRect(dictionaryRepresentation: window[kCGWindowBounds as String] as! CFDictionary) ?? .zero).contains(point)
    }
    guard let top, top[kCGWindowOwnerPID as String] as? Int == Int(pid), top[kCGWindowName as String] as? String == "harness-computer-use pill"
    else { fail("The pill of the process \(pid) isn't the topmost window at its Stop button, \(point.x), \(point.y). Not clicked") }
    func post(_ type: CGEventType) {
        guard let event = CGEvent(mouseEventSource: CGEventSource(stateID: .hidSystemState), mouseType: type,
                                  mouseCursorPosition: point, mouseButton: .left)
        else { fail("A mouse event couldn't be made") }
        event.setIntegerValueField(.mouseEventClickState, value: 1)
        event.post(tap: .cghidEventTap)
    }
    post(.mouseMoved)
    usleep(40_000)
    for number in [SIGINT, SIGTERM, SIGHUP] { signal(number, SIG_IGN) }
    post(.leftMouseDown)
    usleep(70_000)
    post(.leftMouseUp)
    // An event posted as the last thing a program does is lost.
    usleep(100_000)
}

let arguments = CommandLine.arguments
let clicks = arguments.count == 3 && arguments[2] == "--click"
guard (2...3).contains(arguments.count), let pid = pid_t(arguments[1]), let run = arguments.count == 3 && !clicks ? pid_t(arguments[2]) : 0
else { fail("usage: press-stop <pid> [<run> | --click]") }
guard AXIsProcessTrusted() else { fail("Pressing Stop needs Accessibility for the terminal app") }
guard let stop = stopButton(in: AXUIElementCreateApplication(pid), depth: 6) else { fail("The process \(pid) shows no Stop button") }
if clicks {
    click(stop, of: pid)
    exit(0)
}
if run > 0 {
    kill(run, SIGTERM)
    let deadline = Date().addingTimeInterval(3)
    while kill(run, 0) == 0 {
        if Date() > deadline { fail("The process \(run) didn't end") }
        usleep(1000)
    }
}
let pressed = AXUIElementPerformAction(stop, kAXPressAction as CFString)
guard pressed == .success || pressed == .cannotComplete else { fail("Pressing Stop failed: \(pressed.rawValue)") }
