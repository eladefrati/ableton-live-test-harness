// A window for video-record.js to record, plain green, that does as it is told while it is
// recorded.
//
//   recorded-window <x> <y> <w> <h> [--child | --twin | --fixed]
//                                     at that rectangle, in points from the main display's top left
//
// With --child, a red window attached to it as a child, as a dialog of its app's can be, covers
// its left half. With --twin, another window of the same app lies over it at the same place. With
// --fixed, its size can't be changed from outside. Prints {"window": <id>}
// once it is on screen, then does each line it reads on stdin: "move <x> <y>",
// "resize <w> <h>", which keeps its top left, "hide", "minimise", "redden", "fullscreen", which takes a
// Space of its own, and "where", which prints {"place": [<x>, <y>, <w>, <h>]}, and prints "done"
// after it. It ends when its stdin does.

import AppKit

setvbuf(stdout, nil, _IOLBF, 0)

let words = Array(CommandLine.arguments.dropFirst())
let numbers = words.prefix(4).compactMap(Double.init)
let flag = words.count == 5 ? words[4] : ""
guard numbers.count == 4, words.count == 4 || ["--child", "--twin", "--fixed"].contains(flag) else {
    fputs("usage: recorded-window <x> <y> <w> <h> [--child | --twin | --fixed]\n", stderr)
    exit(1)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)

// AppKit counts from the main display's bottom left.
func frame(_ x: Double, _ y: Double, _ w: Double, _ h: Double) -> NSRect {
    NSRect(x: x, y: NSScreen.screens[0].frame.height - y - h, width: w, height: h)
}

// Where it is told to be, also partly off the screen.
final class FreeWindow: NSWindow {
    override func constrainFrameRect(_ rect: NSRect, to screen: NSScreen?) -> NSRect { rect }
}

func open(_ rect: NSRect, _ color: NSColor, _ style: NSWindow.StyleMask) -> NSWindow {
    let window = FreeWindow(contentRect: rect, styleMask: style, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.animationBehavior = .none
    window.hasShadow = false
    window.backgroundColor = color
    window.level = .floating
    window.setFrame(rect, display: true)
    window.orderFrontRegardless()
    return window
}

var style: NSWindow.StyleMask = [.titled, .fullSizeContentView, .miniaturizable]
if flag != "--fixed" { style.insert(.resizable) }
let green = open(frame(numbers[0], numbers[1], numbers[2], numbers[3]), .green, style)
green.titlebarAppearsTransparent = true
green.title = "recorded"
let twin = flag == "--twin" ? open(green.frame, .blue, style) : nil
twin?.title = "twin"
if flag == "--child" {
    green.addChildWindow(open(frame(numbers[0], numbers[1], numbers[2] / 2, numbers[3]), .red, .borderless), ordered: .above)
}

func listed() -> Bool {
    let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
    return windows.contains { $0[kCGWindowNumber as String] as? Int == green.windowNumber }
}
func sayOnceListed() {
    if listed() { print("{\"window\": \(green.windowNumber)}") } else { DispatchQueue.main.asyncAfter(deadline: .now() + 0.02, execute: sayOnceListed) }
}
DispatchQueue.main.async(execute: sayOnceListed)

Thread.detachNewThread {
    while let line = readLine() {
        let command = line.split(separator: " ").map(String.init)
        let values = command.dropFirst().compactMap(Double.init)
        DispatchQueue.main.sync {
            let at = green.frame
            let top = NSScreen.screens[0].frame.height - at.maxY
            switch command.first {
            case "move" where values.count == 2: green.setFrame(frame(values[0], values[1], at.width, at.height), display: true)
            case "resize" where values.count == 2: green.setFrame(frame(at.minX, top, values[0], values[1]), display: true)
            case "hide": green.orderOut(nil)
            case "minimise": green.miniaturize(nil)
            case "redden": green.backgroundColor = .red
            case "fullscreen":
                app.setActivationPolicy(.regular)
                app.activate(ignoringOtherApps: true)
                green.level = .normal
                green.collectionBehavior = .fullScreenPrimary
                green.toggleFullScreen(nil)
            case "where": print("{\"place\": [\(at.minX), \(top), \(at.width), \(at.height)]}")
            default: fputs("not a command: \(line)\n", stderr)
            }
        }
        print("done")
    }
    exit(0)
}
app.run()
