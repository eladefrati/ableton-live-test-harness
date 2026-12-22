// The editor of the plug-in in menu-plugin.c: a Cocoa view of two halves, for
// checks/context-menu.js. A right-click on the left half, "Menu", opens a native context menu
// (an NSMenu shown with popUpContextMenu from the view's right mouse-down, ADR-0024) whose rows
// Alpha, Beta and Gamma each set the parameter Pick. A right-click on the right half, "No
// menu", opens nothing. The view counts every right-click it receives in Right-Clicks and
// every menu it opens in Menus, and sets Open ms to how long the menu was open, from just
// before popUpContextMenu to its return. It tells the host of each change, as an editor does
// for a control the user moved.

import AppKit
import AudioToolbox
import AudioToolbox.AUCocoaUIView

// The parameters' IDs, as menu-plugin.c lists them.
let PICK: AudioUnitParameterID = 0
let OPEN_MS: AudioUnitParameterID = 1
let MENUS: AudioUnitParameterID = 2
let RIGHT_CLICKS: AudioUnitParameterID = 3
// The menu's rows: Pick's values from 1 on.
let ROWS = ["Alpha", "Beta", "Gamma"]
// The counters' and Open ms's highest values, which they stay at.
let MAX_COUNT: Float = 100
let MAX_OPEN_MS: Float = 20000

let VIEW_SIZE = NSSize(width: 320, height: 120)

// The class the component names to the host, which makes the view from it.
@objc(HarnessMenuPluginViewFactory)
final class MenuPluginViewFactory: NSObject, AUCocoaUIBase {
    func interfaceVersion() -> UInt32 { 0 }

    func uiView(forAudioUnit unit: AudioUnit, with size: NSSize) -> NSView? { MenuPluginView(unit: unit) }
}

final class MenuPluginView: NSView {
    private let unit: AudioUnit

    init(unit: AudioUnit) {
        self.unit = unit
        super.init(frame: NSRect(origin: .zero, size: VIEW_SIZE))
    }

    required init?(coder: NSCoder) { fatalError("made in code only") }

    override var isFlipped: Bool { true }

    // A plain view isn't in the Accessibility tree. As a group it is, with its frame, as a
    // plug-in framework's editor is.
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .group }
    override func accessibilityLabel() -> String? { "Editor" }

    private var menuHalf: NSRect { NSRect(x: 0, y: 0, width: bounds.width / 2, height: bounds.height) }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.windowBackgroundColor.setFill()
        bounds.fill()
        NSColor.controlAccentColor.withAlphaComponent(0.25).setFill()
        menuHalf.insetBy(dx: 8, dy: 8).fill()
        NSColor.separatorColor.setStroke()
        for half in [menuHalf, menuHalf.offsetBy(dx: menuHalf.width, dy: 0)] { NSBezierPath(rect: half.insetBy(dx: 8, dy: 8)).stroke() }
        let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 13), .foregroundColor: NSColor.labelColor]
        ("Menu" as NSString).draw(at: NSPoint(x: 20, y: 18), withAttributes: attributes)
        ("No menu" as NSString).draw(at: NSPoint(x: menuHalf.width + 20, y: 18), withAttributes: attributes)
    }

    override func rightMouseDown(with event: NSEvent) {
        count(RIGHT_CLICKS)
        guard menuHalf.contains(convert(event.locationInWindow, from: nil)) else { return }
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.allowsContextMenuPlugIns = false
        for (index, title) in ROWS.enumerated() {
            let item = NSMenuItem(title: title, action: #selector(pick(_:)), keyEquivalent: "")
            item.target = self
            item.tag = index + 1
            menu.addItem(item)
        }
        count(MENUS)
        let opened = DispatchTime.now().uptimeNanoseconds
        // Returns once the menu has closed.
        NSMenu.popUpContextMenu(menu, with: event, for: self)
        let ms = Float(DispatchTime.now().uptimeNanoseconds - opened) / 1_000_000
        set(OPEN_MS, min(ms, MAX_OPEN_MS))
    }

    @objc private func pick(_ item: NSMenuItem) { set(PICK, Float(item.tag)) }

    private func count(_ id: AudioUnitParameterID) {
        var value: AudioUnitParameterValue = 0
        AudioUnitGetParameter(unit, id, kAudioUnitScope_Global, 0, &value)
        set(id, min(value + 1, MAX_COUNT))
    }

    // Sets the parameter and tells the unit's listeners, the host among them, as one gesture.
    private func set(_ id: AudioUnitParameterID, _ value: AudioUnitParameterValue) {
        AudioUnitSetParameter(unit, id, kAudioUnitScope_Global, 0, value, 0)
        let parameter = AudioUnitParameter(mAudioUnit: unit, mParameterID: id, mScope: kAudioUnitScope_Global, mElement: 0)
        for type in [AudioUnitEventType.beginParameterChangeGesture, .parameterValueChange, .endParameterChangeGesture] {
            var event = AudioUnitEvent(mEventType: type, mArgument: AudioUnitEvent.__Unnamed_union_mArgument(mParameter: parameter))
            AUEventListenerNotify(nil, nil, &event)
        }
    }
}
