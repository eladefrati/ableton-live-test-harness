// Records a video of one of Live's windows, or of the main display, with ScreenCaptureKit, and
// saves a frame of a video as a PNG (ADR-0016). macOS 15 or later.
//
//   video record <out.mov> window <id> | screen <seconds> [then <finished.mov>]
//   video frame <in.mov> <seconds> <out.png>
//   video show <id>
//
// record writes H.264 in a .mov, renamed to <finished.mov> once it is finished if that is given
// (the captures folder writes in a hidden folder until then), at most 30 frames a second, the
// pointer included. A window is recorded alone, behind other windows too; the display with
// everything on it. It prints "recording" once the video has begun, and on stopping one JSON
// line: {"seconds", "bytes"}, with "early", the reason, when it ended before it was stopped (its
// window closed), and "window", what was done to a window so that its picture stayed right:
//
//   movedOntoDisplay, resizedToFit [w, h]    before it began, since its display didn't show it whole
//   putBack                                  whether it is back where it was before that
//   cut                                      its display didn't show it whole, before or during it
//   followed, resized                        times it moved, or changed size
//   movedBackOntoDisplay                     times it was moved back after it left the display
//   broughtBack, hidden                      times it was told to show again, and seconds it was
//                                            hidden, when the video stays on its last picture
//   notFollowed                              why the video stays on the last picture before a move
//
// It stops after <seconds>, on SIGINT, SIGTERM or SIGHUP, when the process that started it
// ends, or when nothing reads the run's output any more (fd 3, below), and finishes the file
// each time. While it still waits for macOS's list of windows, it ends at once, with no file.
// A file it was writing when it was killed can be read up to its last fragment, at <out.mov>, not
// renamed. While it records the display is kept on. A display that sleeps leaves the video on its
// last picture.
//
// frame saves the frame shown at <seconds> and prints {"at", "w", "h", "seconds"}: the time of
// that frame, its size in pixels, and the video's length. The PNG has the resolution of the
// display recorded, which record writes into the video.
//
// show brings back a window of Live's that is hidden or minimised, and Live to the front.
//
// Errors go to stderr, with exit status 1.

import AppKit
import AVFoundation
import IOKit.pwr_mgt
import ScreenCaptureKit

// How long a stopped recording may take to finish its file.
let FINISH_SECONDS = 10.0
let FRAME_RATE = 30
// How long a fragment of the file is, and how long the picture stands still before it is written
// again. A fragment is finished only by a picture that comes after it, so a killed recorder can lose
// about 3 times this of a picture that stands still. Written much more often, such a picture changes
// a little each time as the encoder refines it, and a video that froze no longer shows it.
let FRAGMENT_SECONDS = 0.5
// The encoder's bits per second for each pixel, and the fewest whatever the size, below which the
// picture of a small window is blurred. And the time between its whole pictures.
let BITS_PER_PIXEL = 0.12
let LEAST_BIT_RATE = 1_000_000
let KEY_FRAME_SECONDS = 10
// How often a recorded window is looked at.
let LOOK_MS = 33
// How long a window is off the screen before it is brought back, and the most times it is.
let HIDDEN_SECONDS = 0.3
let MOST_BROUGHT_BACK = 3
// How long Accessibility is asked for a window before the recording goes on without it.
let FIND_SECONDS = 1.0
// How long a window that shows again may take to fade in.
let FADE_SECONDS = 0.5
let CLOSED = "The window closed"
// The process that started this one, taken first. The recording stops when it ends.
let PARENT = getppid()

// fputs, not FileHandle, because with SIGPIPE ignored, FileHandle's write raises an exception,
// which aborts this, when nothing reads stderr any more.
func complain(_ message: String) {
    fputs(message + "\n", stderr)
}

func fail(_ message: String) -> Never {
    complain(message)
    exit(1)
}

func printJSON(_ value: Any) {
    let data = try! JSONSerialization.data(withJSONObject: value)
    print(String(data: data, encoding: .utf8)!)
    fflush(stdout)
}

// The video's own record of its pixels per point, for the frames saved from it: a QuickTime
// metadata item holding the number as text.
let SCALE_KEY = AVMetadataIdentifier(rawValue: "mdta/com.ableton-live-test-harness.pixels-per-point")

func scaleItem(_ scale: Double) -> AVMetadataItem {
    let item = AVMutableMetadataItem()
    item.identifier = SCALE_KEY
    item.dataType = kCMMetadataBaseDataType_UTF8 as String
    item.value = String(scale) as NSString
    return item
}

// The number of pixels per point in the video, or 1 if there is none, as in one of another
// program's.
func scale(of video: AVAsset) async -> Double {
    guard let items = try? await video.load(.metadata),
          let item = AVMetadataItem.metadataItems(from: items, filteredByIdentifier: SCALE_KEY).first,
          let text = try? await item.load(.stringValue), let scale = Double(text), scale > 0 else { return 1 }
    return scale
}

// The window recorded: where it is, and what the recorder does to it so that its picture stays
// right. What was done goes into the result.
final class RecordedWindow {
    let id: CGWindowID
    let app: pid_t
    // Its display, in points from the main display's top left, as every place here.
    let display: CGRect
    // The part of it that a window may take: all but the menu bar, which macOS keeps windows below.
    let room: CGRect
    // Where the recorders of this window have it from, shared between them.
    private let origin: SharedOrigin?
    // The window for Accessibility, once found.
    private let finding = NSLock()
    private var found: AXUIElement?
    // What was done to it, from more than one queue.
    private let lock = NSLock()
    private var done: [String: Any] = [:]
    var did: [String: Any] { lock.withLock { done } }
    // The recording is stopping, so nothing more is done to show the window.
    private var over = false
    var ending: Bool {
        get { lock.withLock { over } }
        set { lock.withLock { over = newValue } }
    }

    enum Look: Equatable { case at(CGRect, shown: Bool), gone, untold }

    init(id: CGWindowID, app: pid_t, display: CGRect, room: CGRect) {
        self.id = id
        self.app = app
        self.display = display
        self.room = room
        origin = SharedOrigin(of: id)
        // One just shown again is at its place only a moment later.
        let until = Date(timeIntervalSinceNow: FIND_SECONDS)
        while AXIsProcessTrusted(), element() == nil, Date() < until { usleep(50_000) }
    }

    // The window for Accessibility: its app's only one at the same place, or the only one there
    // with the same title. nil without the permission, or if it can't be told.
    private func element() -> AXUIElement? {
        finding.withLock {
            if found == nil { found = Self.find(id, of: app) }
            return found
        }
    }

    static func find(_ id: CGWindowID, of app: pid_t) -> AXUIElement? {
        guard AXIsProcessTrusted(), let window = list(id)?.first, let place = place(in: window) else { return nil }
        let owner = AXUIElementCreateApplication(app)
        // An app that is busy answers late. It isn't waited for longer than this.
        AXUIElementSetMessagingTimeout(owner, Float(FIND_SECONDS))
        let until = Date(timeIntervalSinceNow: FIND_SECONDS)
        var there: [AXUIElement] = []
        for one in windows(of: owner) {
            guard Date() < until else { return nil }
            AXUIElementSetMessagingTimeout(one, Float(FIND_SECONDS))
            if Self.place(of: one) == place { there.append(one) }
        }
        if there.count > 1, let title = window[kCGWindowName as String] as? String {
            there = there.filter {
                var value: CFTypeRef?
                return AXUIElementCopyAttributeValue($0, kAXTitleAttribute as CFString, &value) == .success && value as? String == title
            }
        }
        return there.count == 1 ? there[0] : nil
    }

    static func windows(of owner: AXUIElement) -> [AXUIElement] {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(owner, kAXWindowsAttribute as CFString, &value) == .success else { return [] }
        return value as? [AXUIElement] ?? []
    }

    static func place(of element: AXUIElement) -> CGRect? {
        var (position, size): (CFTypeRef?, CFTypeRef?)
        var place = CGRect.zero
        guard AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &position) == .success,
              AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &size) == .success,
              AXValueGetValue(position as! AXValue, .cgPoint, &place.origin),
              AXValueGetValue(size as! AXValue, .cgSize, &place.size) else { return nil }
        return place
    }

    // What macOS's list of windows says of the window, nothing if it is gone, or nil.
    static func list(_ id: CGWindowID) -> [[String: Any]]? {
        // The function takes the ids themselves in place of the array's pointers.
        var ids: [UnsafeRawPointer?] = [UnsafeRawPointer(bitPattern: UInt(id))]
        return CGWindowListCreateDescriptionFromArray(CFArrayCreate(nil, &ids, 1, nil)) as? [[String: Any]]
    }

    static func place(in window: [String: Any]) -> CGRect? {
        window[kCGWindowBounds as String].flatMap { CGRect(dictionaryRepresentation: $0 as! CFDictionary) }
    }

    // Where it is and whether it shows, that it is gone, or that macOS didn't say.
    func look() -> Look {
        guard let found = Self.list(id) else { return .untold }
        guard let window = found.first else { return .gone }
        guard let place = Self.place(in: window) else { return .untold }
        return .at(place, shown: window[kCGWindowIsOnscreen as String] as? Bool ?? false)
    }

    // The part of `place` that its display shows, in points from the display's top left, or nil if
    // that is less than a pixel or two, which can't be recorded.
    func part(_ place: CGRect) -> CGRect? {
        let shown = place.intersection(display)
        guard !shown.isNull, shown.width >= 2, shown.height >= 2 else { return nil }
        return shown.offsetBy(dx: -display.minX, dy: -display.minY)
    }

    // Moves it, and makes it smaller if it must be, so that its display shows all of `place`, and
    // waits up to 1 s for it to be there. Returns where it then is, or nil if it can't be moved.
    private func fit(_ place: CGRect) -> CGRect? {
        let size = CGSize(width: min(place.width, room.width), height: min(place.height, room.height))
        let origin = CGPoint(x: min(max(place.minX, room.minX), room.maxX - size.width),
                             y: min(max(place.minY, room.minY), room.maxY - size.height))
        return set(CGRect(origin: origin, size: size), from: place)
    }

    private func set(_ place: CGRect, from old: CGRect) -> CGRect? {
        guard let element = element() else { return nil }
        var (origin, size) = (place.origin, place.size)
        let position = { AXUIElementSetAttributeValue(element, kAXPositionAttribute as CFString, AXValueCreate(.cgPoint, &origin)!) == .success }
        guard position() else { return nil }
        if size != old.size {
            _ = AXUIElementSetAttributeValue(element, kAXSizeAttribute as CFString, AXValueCreate(.cgSize, &size)!)
            // One that won't take the size stays larger, and is moved with its top left in view.
            _ = position()
        }
        var last = old
        for _ in 0..<50 {
            if case .at(let now, _) = look() {
                if now == place { return now }
                last = now
            }
            usleep(20_000)
        }
        return last
    }

    // Before the recording: puts a window that its display doesn't show whole fully onto it.
    // Returns where it is.
    func bringOntoDisplay(_ place: CGRect) -> CGRect {
        guard !display.contains(place) else { return place }
        let now = fit(place) ?? place
        if now != place {
            origin?.moved(from: place, to: now)
            note("movedOntoDisplay", true)
            if now.size != place.size { note("resizedToFit", [now.width, now.height]) }
        }
        return now
    }

    // Whether it is where the list of windows has it. While macOS slides from one Space to another,
    // or brings back a minimised window, the list gives places and sizes that the window itself
    // never has. Without Accessibility, the list is all there is.
    func isReally(at place: CGRect) -> Bool {
        guard let element = element() else { return true }
        return Self.place(of: element) == place
    }

    // During it: the same for a window that has left the display. One made smaller to fit is put
    // back afterwards too.
    func bringBackOntoDisplay(_ place: CGRect) {
        guard let now = fit(place), now != place else { return }
        count("movedBackOntoDisplay")
        guard now.size != place.size else { return }
        note("resizedToFit", [now.width, now.height])
        origin?.moved(from: place, to: now)
    }

    // After it: puts a window that a recorder moved back where it was, unless it has been moved
    // since, or is gone. With other recorders still on it, that is left to the last of them.
    func putBack() {
        let mine = did["movedOntoDisplay"] != nil || did["resizedToFit"] != nil
        guard let (last, places) = origin?.leave() else { return }
        guard last, let (before, put) = places else {
            if mine { note("putBack", false) }
            return
        }
        guard case .at(let now, _) = look() else { return }
        note("putBack", now == put && set(before, from: put) == before)
    }

    func note(_ what: String, _ value: Any?) { lock.withLock { done[what] = value } }
    func count(_ what: String) { lock.withLock { done[what] = (done[what] as? Int ?? 0) + 1 } }
    func add(_ seconds: Double, to what: String) { lock.withLock { done[what] = (done[what] as? Double ?? 0) + seconds } }

    // Whether its app could show it again: it is minimised, or its app is hidden or not in front.
    // Live shows a plug-in's window only while it is in front.
    func canBeBroughtBack() -> Bool {
        guard let owner = NSRunningApplication(processIdentifier: app) else { return false }
        return isMinimised() || owner.isHidden || !isInFront()
    }

    private func isMinimised() -> Bool {
        guard let element = element() else { return false }
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, kAXMinimizedAttribute as CFString, &value) == .success && value as? Bool == true
    }

    // Asked anew each time: NSRunningApplication's own answer changes only with a run loop.
    private func isInFront() -> Bool {
        var value: CFTypeRef?
        let owner = AXUIElementCreateApplication(app)
        AXUIElementSetMessagingTimeout(owner, 1)
        return AXUIElementCopyAttributeValue(owner, kAXFrontmostAttribute as CFString, &value) == .success && value as? Bool == true
    }

    // Shows it again, bringing its app to the front.
    func bringBack() {
        if isMinimised(), let element = element() { AXUIElementSetAttributeValue(element, kAXMinimizedAttribute as CFString, kCFBooleanFalse) }
        if !ending { Self.bringForward(app) }
    }

    static func bringForward(_ app: pid_t) {
        let owner = NSRunningApplication(processIdentifier: app)
        if let id = owner?.bundleIdentifier {
            // As macos.js activates Live. An app activated from here directly may be left behind.
            let script = Process()
            script.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
            script.arguments = ["-e", "with timeout of 5 seconds", "-e", "tell application id \"\(id)\" to activate", "-e", "end timeout"]
            (script.standardInput, script.standardOutput, script.standardError) = (FileHandle.nullDevice, FileHandle.nullDevice, FileHandle.nullDevice)
            if (try? script.run()) != nil { script.waitUntilExit() }
        } else {
            AXUIElementSetAttributeValue(AXUIElementCreateApplication(app), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        }
    }
}

// Where a window was before a recorder moved it, and where it was put, in a file that every
// recorder of the window holds a lock on (flock). With several at once, only the last to end can
// put the window back without taking it from under another. The file is beside the program, named
// as partial builds are (helperBinary in tools.js), so that one a killed recorder left is pruned
// with the builds. A later recorder of the same window finds that one, and puts the window back.
final class SharedOrigin {
    private let path: String
    private let file: Int32

    init?(of id: CGWindowID) {
        guard let program = programPath() else { return nil }
        path = "\(program).\(id).2"
        while true {
            let file = open(path, O_RDWR | O_CREAT, 0o600)
            guard file >= 0 else { return nil }
            flock(file, LOCK_SH)
            // The last recorder before can have deleted it since.
            var (held, there) = (stat(), stat())
            if fstat(file, &held) == 0, stat(path, &there) == 0, held.st_ino == there.st_ino {
                self.file = file
                return
            }
            close(file)
        }
    }

    // The first place stays while a recorder moves the window on from where one had put it.
    func moved(from before: CGRect, to put: CGRect) {
        let first = places().flatMap { $0.put == before ? $0.before : nil } ?? before
        let text = [first, put].flatMap { [$0.minX, $0.minY, $0.width, $0.height] }.map { "\($0)" }.joined(separator: " ")
        ftruncate(file, 0)
        _ = pwrite(file, text, text.utf8.count, 0)
    }

    private func places() -> (before: CGRect, put: CGRect)? {
        var buffer = [UInt8](repeating: 0, count: 1024)
        let count = pread(file, &buffer, buffer.count, 0)
        let numbers = String(decoding: buffer.prefix(max(0, count)), as: UTF8.self).split(separator: " ").compactMap { Double($0) }
        guard numbers.count == 8 else { return nil }
        return (CGRect(x: numbers[0], y: numbers[1], width: numbers[2], height: numbers[3]),
                CGRect(x: numbers[4], y: numbers[5], width: numbers[6], height: numbers[7]))
    }

    // Whether no other recorder has the window, and then the places, once: the file goes.
    // The lock stays until this process ends, so that a new recorder waits for the window.
    private var left = false
    func leave() -> (last: Bool, places: (before: CGRect, put: CGRect)?)? {
        guard !left else { return nil }
        left = true
        if flock(file, LOCK_EX | LOCK_NB) != 0 {
            // The first try leaves its own lock in place, so of two that end at once neither would be
            // the last. The second, without it, finds the other's gone.
            flock(file, LOCK_UN)
            guard flock(file, LOCK_EX | LOCK_NB) == 0 else { return (false, nil) }
        }
        let places = places()
        unlink(path)
        return (true, places)
    }
}

final class Recorder: NSObject, SCStreamDelegate, SCStreamOutput {
    let file: URL
    let seconds: Double
    // What the file is renamed to once it is finished, if anything.
    let finished: URL?
    // The display's pixels per point as the recording started.
    let scale: Double
    // The window recorded, or nil for the display.
    let window: RecordedWindow?
    let config = SCStreamConfiguration()
    var stream: SCStream!
    var writer: AVAssetWriter!
    var input: AVAssetWriterInput!

    // On the main queue: the stream says that it captures, the first picture has come, the
    // recording has begun, with both, and it is stopping.
    var (capturing, pictured, begun, stopping) = (false, false, false, false)
    var early: String?
    // Pictures come here, and the file is written here.
    let pictures = DispatchQueue(label: "pictures")
    // Accessibility and osascript, which can take seconds, are called here: to act on the window,
    // and to ask where it is.
    let hands = DispatchQueue(label: "hands")
    let eyes = DispatchQueue(label: "eyes")

    // On the pictures' queue: when the first and the last picture written were, that one, whether the
    // file is being finished, where the window is recorded, and from when on a picture of it is
    // good. The last that comes before is kept, since a window that stands still gives no other,
    // and written once it is time if it isn't from before `keepFrom`.
    var (first, last): (CMTime?, CMTime?)
    var latest: CMSampleBuffer?
    var finishing = false
    var place = CGRect.null
    var (keepFrom, goodFrom) = (CMTime.zero, CMTime.zero)
    var kept: CMSampleBuffer?
    var ticking: DispatchSourceTimer?
    // On the main queue: where the window was last recorded, whether the stream is being changed to
    // that and whether it was refused, when it last was changed, since when the window is hidden,
    // from when on it showed again, and until when it may be fading in.
    var followedTo = CGRect.null
    var (changing, refused) = (false, false)
    var changedAt = CMTime.zero
    var hiddenSince: Date?
    var (shownFrom, fadedIn) = (CMTime.zero, CMTime.zero)
    // The file is finished.
    var written = false

    init(file: URL, seconds: Double, finished: URL?, scale: Double, window: RecordedWindow?) {
        self.file = file
        self.seconds = seconds
        self.finished = finished
        self.scale = scale
        self.window = window
    }

    static var now: CMTime { CMClockGetTime(CMClockGetHostTimeClock()) }

    // Records what the filter's display shows, or with a window the part where that is, `place`.
    func start(filter: SCContentFilter, place: CGRect?) throws {
        var size = filter.contentRect.size
        if let window, let place, let part = window.part(place) {
            (self.place, followedTo) = (place, place)
            config.sourceRect = part
            config.ignoreShadowsDisplay = true
            size = part.size
        }
        // H.264 has even sizes only.
        config.width = Int((size.width * scale).rounded()) & ~1
        config.height = Int((size.height * scale).rounded()) & ~1
        config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(FRAME_RATE))
        config.showsCursor = true
        // The most there can be, since two pictures are held on to.
        config.queueDepth = 8

        writer = try AVAssetWriter(outputURL: file, fileType: .mov)
        writer.metadata = [scaleItem(scale)]
        writer.movieFragmentInterval = CMTime(seconds: FRAGMENT_SECONDS, preferredTimescale: 600)
        let bitRate = max(LEAST_BIT_RATE, Int(Double(config.width * config.height) * BITS_PER_PIXEL))
        input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: config.width, AVVideoHeightKey: config.height,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: bitRate,
                AVVideoExpectedSourceFrameRateKey: FRAME_RATE,
                AVVideoMaxKeyFrameIntervalDurationKey: KEY_FRAME_SECONDS,
            ],
        ])
        input.expectsMediaDataInRealTime = true
        writer.add(input)
        guard writer.startWriting() else { throw writer.error ?? CocoaError(.fileWriteUnknown) }

        stream = SCStream(filter: filter, configuration: config, delegate: self)
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: pictures)
        stream.startCapture { error in
            DispatchQueue.main.async {
                if let error { self.giveUp("The recording couldn't start: \(error.localizedDescription)") }
                self.capturing = true
                self.beginIfReady()
            }
        }
        if window != nil { watchWindow() }
        let timer = DispatchSource.makeTimerSource(queue: pictures)
        timer.schedule(deadline: .now(), repeating: .milliseconds(LOOK_MS))
        timer.setEventHandler { [self] in
            writeKept()
            writeAgain()
        }
        timer.resume()
        ticking = timer
    }

    // The video starts with its first picture, and is as long from there as asked.
    func beginIfReady() {
        guard capturing, pictured, !begun, !stopping else { return }
        begun = true
        print("recording")
        fflush(stdout)
        let sofar = pictures.sync { first.map { (Recorder.now - $0).seconds } ?? 0 }
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, seconds - sofar)) { self.stop() }
    }

    // Ends with an error. macOS is told that the capture has stopped as this process goes.
    func failed(_ reason: String) -> Never {
        window?.putBack()
        fail(reason)
    }

    // The same before the recording has begun, with no file left.
    func giveUp(_ reason: String) -> Never {
        try? FileManager.default.removeItem(at: file)
        failed(reason)
    }

    // Stops the stream and finishes the file, whose last picture lasts until now. `reason` is why
    // it ends early. With none, the window may still have closed just before.
    func stop(because reason: String? = nil) {
        guard !stopping else { return }
        guard begun else {
            giveUp("The recording was stopped before it started: "
                + (capturing ? "no picture came. The display may be asleep" : "the stream never said that it captures"))
        }
        stopping = true
        window?.ending = true
        early = reason ?? (window?.look() == .gone ? CLOSED : nil)
        endHidden()
        let end = Recorder.now
        DispatchQueue.main.asyncAfter(deadline: .now() + FINISH_SECONDS) {
            guard !self.written else { return }
            self.failed("The recording didn't finish its file within \(Int(FINISH_SECONDS)) s of stopping")
        }
        // A stream that has ended by itself refuses, and its file is finished all the same.
        stream.stopCapture { _ in self.pictures.async { self.finish(at: end) } }
    }

    func finish(at end: CMTime) {
        finishing = true
        ticking?.cancel()
        writer.endSession(atSourceTime: end)
        input.markAsFinished()
        writer.finishWriting {
            guard self.writer.status == .completed else { self.failWriting() }
            DispatchQueue.main.async {
                self.written = true
                // After what is still being done to the window.
                self.hands.async { self.report() }
            }
        }
    }

    func failWriting() -> Never {
        failed("The recording failed: \(writer.error?.localizedDescription ?? "its file couldn't be written")")
    }

    func report() {
        window?.putBack()
        Task {
            let bytes = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int) ?? 0
            guard let duration = try? await AVURLAsset(url: file).load(.duration) else {
                fail("The recording finished, but \(file.path) can't be read as a video")
            }
            if let finished {
                do {
                    try FileManager.default.moveItem(at: file, to: finished)
                } catch {
                    fail("The recording finished, but \(file.path) couldn't be renamed \(finished.path): \(error.localizedDescription)")
                }
            }
            var result: [String: Any] = ["seconds": duration.seconds, "bytes": bytes]
            if let early { result["early"] = early }
            if let did = window?.did, !did.isEmpty { result["window"] = did }
            printJSON(result)
            exit(0)
        }
    }

    // A picture is good if the window shows, where the recorder has it, now and since the last
    // change. Others are left out, and the video stays on the last good one.
    func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard !finishing, type == .screen, buffer.imageBuffer != nil,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              attachments.first?[.status] as? Int == SCFrameStatus.complete.rawValue else { return }
        if let window {
            guard window.look() == .at(place, shown: true) else { return }
            if buffer.presentationTimeStamp < goodFrom {
                kept = buffer
                return
            }
        }
        write(buffer)
    }

    // Writes the picture kept, at the time it is now, once it is good and if no other came.
    func writeKept() {
        guard !finishing, let picture = kept, Recorder.now >= goodFrom else { return }
        kept = nil
        guard picture.presentationTimeStamp >= keepFrom else { return }
        if let window, window.look() != .at(place, shown: true) { return }
        writeNow(picture)
    }

    // Writes the last picture again when no other comes for a while. The writer finishes a
    // fragment only as pictures come, so a killed recorder would lose all the time since.
    func writeAgain() {
        guard !finishing, kept == nil, let latest, let last, (Recorder.now - last).seconds >= FRAGMENT_SECONDS else { return }
        writeNow(latest)
    }

    func writeNow(_ picture: CMSampleBuffer) {
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: Recorder.now, decodeTimeStamp: .invalid)
        var copy: CMSampleBuffer?
        CMSampleBufferCreateCopyWithNewTiming(allocator: nil, sampleBuffer: picture, sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleBufferOut: &copy)
        if let copy { write(copy) }
    }

    func write(_ picture: CMSampleBuffer) {
        guard writer.status == .writing else { failWriting() }
        // One stamped before the last, which can have been written again since, or that comes while
        // the encoder is behind, is kept for the next tick, since it can be the last to come.
        let time = picture.presentationTimeStamp
        guard last.map({ time > $0 }) ?? true, input.isReadyForMoreMediaData else {
            kept = picture
            return
        }
        kept = nil
        let isFirst = first == nil
        if isFirst {
            first = time
            writer.startSession(atSourceTime: time)
        }
        guard input.append(picture) else { failWriting() }
        (last, latest) = (time, picture)
        if isFirst {
            DispatchQueue.main.async {
                self.pictured = true
                self.beginIfReady()
            }
        }
    }

    // A stream that macOS ends, as when its display goes. The file is finished as on a stop.
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        DispatchQueue.main.async {
            guard !self.stopping else { return }
            complain("The recording stopped: \(error.localizedDescription)")
            if !self.begun { self.giveUp("The recording couldn't start: \(error.localizedDescription)") }
            self.stop(because: error.localizedDescription)
        }
    }

    // Looks at the window many times a second and keeps its picture right. What it sees counts once
    // two looks running agree, so that one odd look, or a window still moving, does nothing.
    var windowWatch: DispatchSourceTimer?
    func watchWindow() {
        guard let window else { return }
        var before: RecordedWindow.Look?
        // When it was last seen not to show, and the place off its display that it was last moved from.
        var unseen = CMTime.zero
        var tried: CGRect?
        var (tries, busy, asking) = (window.did["broughtBack"] as? Int ?? 0, false, false)
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now(), repeating: .milliseconds(LOOK_MS))
        timer.setEventHandler { [self] in
            guard !stopping else { return timer.cancel() }
            let asked = Recorder.now
            let look = window.look()
            if case .at(_, shown: true) = look {} else { unseen = asked }
            defer { before = look }
            guard look == before else { return }
            switch look {
            case .untold: return
            case .gone: if begun { stop(because: CLOSED) } else { giveUp("The window closed before the recording started") }
            case .at(_, shown: false):
                let since = hiddenSince ?? Date()
                if hiddenSince == nil {
                    hiddenSince = since
                    sayWhatIsGood()
                }
                guard !busy, tries < MOST_BROUGHT_BACK, Date().timeIntervalSince(since) > HIDDEN_SECONDS else { return }
                busy = true
                hands.async {
                    let can = window.canBeBroughtBack()
                    if can {
                        // Counted whether it then shows or not, since its app comes to the front.
                        window.count("broughtBack")
                        window.bringBack()
                    }
                    // Its app takes a moment to show it.
                    let until = Date(timeIntervalSinceNow: can ? 3 : 1)
                    var shown = false
                    while !shown, !window.ending, Date() < until {
                        if case .at(_, shown: true) = window.look() { shown = true } else { usleep(50_000) }
                    }
                    DispatchQueue.main.async {
                        if can { tries += 1 }
                        busy = false
                    }
                }
            case .at(let now, shown: true):
                if hiddenSince != nil {
                    endHidden()
                    shownFrom = unseen
                    fadedIn = Recorder.now + CMTime(seconds: FADE_SECONDS, preferredTimescale: 600)
                    sayWhatIsGood()
                }
                guard now == followedTo, !refused else {
                    guard !asking, !changing else { return }
                    asking = true
                    eyes.async {
                        let really = window.isReally(at: now)
                        DispatchQueue.main.async { [self] in
                            asking = false
                            guard really, !stopping else { return }
                            if now != followedTo { window.count(now.size == followedTo.size ? "followed" : "resized") }
                            follow(now)
                        }
                    }
                    return
                }
                guard !window.display.contains(now) else {
                    tried = nil
                    return
                }
                guard !busy else { return }
                // Once from each place. One that stays off the display is recorded as far as it shows.
                guard tried != now else { return window.note("cut", true) }
                (tried, busy) = (now, true)
                hands.async {
                    window.bringBackOntoDisplay(now)
                    DispatchQueue.main.async { busy = false }
                }
            }
        }
        timer.resume()
        windowWatch = timer
    }

    // Adds the time that the window was hidden to the result, in seconds.
    func endHidden() {
        guard let since = hiddenSince else { return }
        hiddenSince = nil
        window?.add(Date().timeIntervalSince(since), to: "hidden")
    }

    // Records the window where it now is. Its pictures are good again once the stream has changed.
    // Where its display shows none of it there are none, and the stream stays as it is.
    func follow(_ now: CGRect) {
        guard let window else { return }
        (followedTo, refused) = (now, false)
        guard let part = window.part(now) else { return sayWhatIsGood() }
        changing = true
        sayWhatIsGood()
        config.sourceRect = part
        stream.updateConfiguration(config) { error in
            let changed = Recorder.now
            DispatchQueue.main.async { [self] in
                // A refused change is asked for again at the next look.
                (changing, refused, changedAt) = (false, error != nil, changed)
                window.note("notFollowed", error?.localizedDescription)
                sayWhatIsGood()
            }
        }
    }

    // Tells the pictures' queue where the window is recorded and from when on its pictures are
    // good: none while it is hidden, while the stream is being changed, or if that was refused.
    func sayWhatIsGood() {
        guard let window else { return }
        let good = hiddenSince == nil && !changing && !refused && window.part(followedTo) != nil
        let from = good ? max(changedAt, shownFrom) : .positiveInfinity
        let until = good ? max(changedAt + CMTime(value: 1, timescale: CMTimeScale(FRAME_RATE)), fadedIn) : .positiveInfinity
        let now = followedTo
        pictures.async {
            if self.place != now { self.kept = nil }
            (self.place, self.keepFrom, self.goodFrom) = (now, from, until)
        }
    }
}

// On the main queue: the recorder once it starts, the window from when it is first moved, and
// whether the recording was stopped between the two.
var recorder: Recorder?
var recordedWindow: RecordedWindow?
var stoppedBefore = false
var keep: [AnyObject] = []

// Calls `stop` on the main queue when any of these signals comes, and when the process that
// started this one ends.
func stopOnSignalsAndParent(_ stop: @escaping () -> Void) {
    for signal in [SIGINT, SIGTERM, SIGHUP] {
        Darwin.signal(signal, SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal: signal, queue: .main)
        source.setEventHandler(handler: stop)
        source.resume()
        keep.append(source)
    }
    let source = DispatchSource.makeProcessSource(identifier: PARENT, eventMask: .exit, queue: .main)
    source.setEventHandler(handler: stop)
    source.resume()
    keep.append(source)
    // It may have ended before the source was made.
    if getppid() != PARENT { DispatchQueue.main.async(execute: stop) }
    stopWhenRunOutputCloses(stop)
}

// fd 3, when given, is the run's own stderr. Over ssh it is a pipe or socket to sshd, and an ssh
// session that ends (Ctrl-C on remote.sh) closes its other end and sends no signal. The run
// goes on, so its recording stops here. A terminal or a file is left alone.
func stopWhenRunOutputCloses(_ stop: @escaping () -> Void) {
    var info = stat()
    guard fstat(3, &info) == 0, (info.st_mode & S_IFMT) == S_IFIFO || (info.st_mode & S_IFMT) == S_IFSOCK else { return }
    let queue = kqueue()
    // Edge-triggered: it reports once that it can be written, then only on a change, such as
    // its reader going (EV_EOF).
    var watch = kevent(ident: 3, filter: Int16(EVFILT_WRITE), flags: UInt16(EV_ADD | EV_CLEAR), fflags: 0, data: 0, udata: nil)
    guard queue >= 0, kevent(queue, &watch, 1, nil, 0, nil) == 0 else { return }
    Thread.detachNewThread {
        var event = kevent()
        while kevent(queue, nil, 0, &event, 1, nil) >= 0 {
            if event.flags & UInt16(EV_EOF) != 0 {
                DispatchQueue.main.async(execute: stop)
                return
            }
        }
    }
}

// The variable that gives a recorder that goes on as a copy (takeOwnPath) the copy's path.
let OWN_COPY = "VIDEO_RECORDER_COPY"

// The variable that says that the run has brought the window back before this started.
let SHOWN_FIRST = "VIDEO_RECORDER_SHOWN_FIRST"

// The most copies at once, so the most recorders of one program is one more.
let MOST_COPIES = 20

// The path this runs from.
func ownPath() -> String? {
    var buffer = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
    return proc_pidpath(getpid(), &buffer, UInt32(buffer.count)) > 0 ? String(cString: buffer) : nil
}

// The path of the program itself, for a copy too: "<program>.<n>.0" (takeOwnPath).
func programPath() -> String? {
    guard let own = ownPath() else { return nil }
    guard getenv(OWN_COPY).map({ String(cString: $0) }) == own else { return own }
    return own.split(separator: ".", omittingEmptySubsequences: false).dropLast(2).joined(separator: ".")
}

// Makes this the only recorder run from its path. macOS's recording service tells recorders
// apart by their program's path. Of two at once from one path, each drops the other's
// connection, for good while they start, and the first to finish ends the other's recording
// (live-notes.md). So each path a recorder can run from has a lock, a file beside the program
// and not the program itself, since a build of the same source can replace that under a
// recorder. A recorder that finds the program's path taken goes on, the same process, as a copy
// at the first path that is free, which it deletes as it ends. The copies and the locks are
// named as partial builds are (helperBinary in tools.js), so that those left are pruned with the
// builds.
func takeOwnPath() {
    guard let program = ownPath() else { fail("The recorder can't find its own program") }
    if getenv(OWN_COPY).map({ String(cString: $0) }) == program {
        atexit { _ = unlink(getenv(OWN_COPY)) }
        return
    }
    for n in 0...MOST_COPIES {
        // Left open here and across execv, since the lock goes with it.
        let lock = open("\(program).\(n).1", O_RDWR | O_CREAT, 0o600)
        guard lock >= 0 else { fail("The recorder can't lock its path: \(String(cString: strerror(errno)))") }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0 else {
            close(lock)
            continue
        }
        // Used now, for the prune.
        futimes(lock, nil)
        if n == 0 { return }
        let copy = "\(program).\(n).0"
        // One that a killed recorder left.
        unlink(copy)
        do {
            try FileManager.default.copyItem(atPath: program, toPath: copy)
        } catch {
            fail("Another recording is under way, and the recorder couldn't be copied for this one: \(error.localizedDescription)")
        }
        setenv(OWN_COPY, copy, 1)
        execv(copy, CommandLine.arguments.map { strdup($0) } + [nil])
        let why = String(cString: strerror(errno))
        unlink(copy)
        fail("Another recording is under way, and the recorder's copy for this one couldn't run: \(why)")
    }
    fail("\(MOST_COPIES + 1) recordings are under way already")
}

func record(_ file: URL, target: [String], seconds: Double, then finished: URL?) async {
    // Process 1 from the start: the run ended before this got going, and nothing would stop
    // the recording before its length.
    if PARENT == 1 { fail("The run that started the recording had already ended") }
    // From here on, since what comes before the stream, the list of windows above all, can take
    // any time, or never come.
    stopOnSignalsAndParent {
        if let recorder { return recorder.stop() }
        // Moved by now, or being moved, so it is put back first (below).
        guard recordedWindow == nil else { return stoppedBefore = true }
        fail("The recording was stopped before it started")
    }
    var assertion = IOPMAssertionID(0)
    IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleDisplaySleep as CFString,
                                IOPMAssertionLevel(kIOPMAssertionLevelOn), "Recording a video of Live" as CFString, &assertion)
    let content: SCShareableContent
    do {
        content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    } catch {
        // macOS says that the user declined also when its recording service was too slow to
        // answer (live-notes.md), so what it says doesn't tell whether the permission is missing.
        fail(CGPreflightScreenCaptureAccess()
            ? "macOS didn't list the windows to record, though the terminal app has Screen Recording: \(error.localizedDescription). Its recording service may be busy. Try again in a minute"
            : "Recording the screen needs Screen Recording for the terminal app: \(error.localizedDescription)")
    }
    let filter: SCContentFilter
    var recorded: RecordedWindow?
    var place: CGRect?
    if target[0] == "window" {
        guard let id = UInt32(target[1]), let window = content.windows.first(where: { $0.windowID == id })
        else { fail("No window \(target[1]) is on screen") }
        // The display that shows the most of it, with that window alone. A stream of the window
        // itself ends with it, and macOS is then never told that the capture has stopped, which
        // makes every later one slower (live-notes.md).
        let area = { (display: SCDisplay) in
            let shown = display.frame.intersection(window.frame)
            return shown.isNull ? 0 : shown.width * shown.height
        }
        guard let display = content.displays.max(by: { area($0) < area($1) })
        else { fail("No display is available to record window \(target[1]) on") }
        guard let owner = window.owningApplication else { fail("macOS didn't say whose window \(target[1]) is") }
        let screen = NSScreen.screens.first { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID) == display.displayID }
        let menuBar = screen.map { $0.frame.maxY - $0.visibleFrame.maxY } ?? 0
        let room = CGRect(x: display.frame.minX, y: display.frame.minY + menuBar, width: display.frame.width, height: display.frame.height - menuBar)
        let made = RecordedWindow(id: id, app: owner.processID, display: display.frame, room: room)
        await MainActor.run { recordedWindow = made }
        let end = { (reason: String) -> Never in
            made.putBack()
            fail(reason)
        }
        // Already brought back once by the run, which found it hidden (video.js).
        if getenv(SHOWN_FIRST) != nil { made.count("broughtBack") }
        // Where it is now, not where the list had it.
        switch made.look() {
        case .at(let now, _): place = made.bringOntoDisplay(now)
        case .gone: end("The window closed before the recording started")
        case .untold: end("macOS didn't say where window \(target[1]) is")
        }
        if let place, !display.frame.contains(place) { made.note("cut", true) }
        if let place, made.part(place) == nil {
            end("No display shows window \(target[1]), and it couldn't be moved onto one"
                + (AXIsProcessTrusted() ? "" : ", which needs Accessibility for the terminal app"))
        }
        recorded = made
        filter = SCContentFilter(display: display, including: [window])
    } else {
        guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() })
        else { fail("The main display isn't available to record") }
        filter = SCContentFilter(display: display, excludingWindows: [])
    }
    let made = Recorder(file: file, seconds: seconds, finished: finished, scale: Double(filter.pointPixelScale), window: recorded)
    let start = place
    await MainActor.run {
        recorder = made
        if stoppedBefore { made.failed("The recording was stopped before it started") }
        do {
            try made.start(filter: filter, place: start)
        } catch {
            made.giveUp("The recording couldn't start: \(error.localizedDescription)")
        }
    }
}

// Live shows a plug-in's window only while it is in front.
func show(_ id: CGWindowID) {
    guard let window = RecordedWindow.list(id)?.first, window[kCGWindowOwnerName as String] as? String == "Live",
          let app = window[kCGWindowOwnerPID as String] as? pid_t else { fail("Live has no window \(id)") }
    if let element = RecordedWindow.find(id, of: app) { AXUIElementSetAttributeValue(element, kAXMinimizedAttribute as CFString, kCFBooleanFalse) }
    RecordedWindow.bringForward(app)
    exit(0)
}

func frame(_ video: URL, at seconds: Double, to png: URL) async {
    let asset = AVURLAsset(url: video)
    let duration: CMTime
    do {
        duration = try await asset.load(.duration)
    } catch {
        fail("Can't read \(video.path) as a video: \(error.localizedDescription)")
    }
    guard seconds <= duration.seconds else {
        fail(String(format: "%@ is %.2f s long, so it has no frame at %g s", video.path, duration.seconds, seconds))
    }
    let generator = AVAssetImageGenerator(asset: asset)
    generator.requestedTimeToleranceBefore = .zero
    generator.requestedTimeToleranceAfter = .zero
    do {
        let (image, actual) = try await generator.image(at: CMTime(seconds: seconds, preferredTimescale: 600))
        // At its resolution, as a still has: 144 dpi for a display of 2 pixels per point.
        let bitmap = NSBitmapImageRep(cgImage: image)
        let scale = await scale(of: asset)
        bitmap.size = NSSize(width: Double(image.width) / scale, height: Double(image.height) / scale)
        guard let data = bitmap.representation(using: .png, properties: [:])
        else { fail("Couldn't encode the frame at \(seconds) s as a PNG") }
        try data.write(to: png)
        printJSON(["at": actual.seconds, "w": image.width, "h": image.height, "seconds": duration.seconds])
        exit(0)
    } catch {
        fail("Couldn't save the frame at \(seconds) s: \(error.localizedDescription)")
    }
}

let USAGE = "usage: video record <out.mov> window <id> | screen <seconds> [then <finished.mov>]\n       video frame <in.mov> <seconds> <out.png>\n       video show <id>"
let arguments = CommandLine.arguments
// Before anything else, since it may start the program again as a copy.
if arguments.count > 1, arguments[1] == "record" { takeOwnPath() }
// ScreenCaptureKit needs a connection to the window server, which this makes.
_ = NSApplication.shared
// The run may be gone, with its end of the pipes, so a write to them must not end this before
// the file is finished.
signal(SIGPIPE, SIG_IGN)

Task {
    switch arguments.count > 1 ? arguments[1] : "" {
    case "record":
        // <out.mov>, the target, <seconds>, and then <finished.mov> if given.
        var words = Array(arguments.dropFirst(2))
        var finished: URL?
        if words.count >= 2, words[words.count - 2] == "then" {
            finished = URL(fileURLWithPath: words[words.count - 1])
            words.removeLast(2)
        }
        let target = Array(words.dropFirst().dropLast())
        guard words.count >= 3, let seconds = Double(words.last!), seconds > 0, seconds.isFinite,
              target == ["screen"] || (target.count == 2 && target[0] == "window" && UInt32(target[1]) != nil)
        else { fail(USAGE) }
        await record(URL(fileURLWithPath: words[0]), target: target, seconds: seconds, then: finished)
    case "frame":
        guard arguments.count == 5, let seconds = Double(arguments[3]), seconds >= 0 else { fail(USAGE) }
        await frame(URL(fileURLWithPath: arguments[2]), at: seconds, to: URL(fileURLWithPath: arguments[4]))
    case "show":
        guard arguments.count == 3, let id = UInt32(arguments[2]) else { fail(USAGE) }
        show(id)
    default:
        fail(USAGE)
    }
}
dispatchMain()
