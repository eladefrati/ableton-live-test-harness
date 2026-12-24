// Records a video of one of Live's windows, or of the main display, with ScreenCaptureKit, and
// saves a frame of a video as a PNG (ADR-0016). macOS 15 or later (SCRecordingOutput).
//
//   video record <out.mov> window <id> | screen <seconds> [then <finished.mov>]
//   video frame <in.mov> <seconds> <out.png>
//
// record writes H.264 in a .mov, renamed to <finished.mov> once it is finished if that is given
// (the captures folder writes in a hidden folder until then), at most 30 frames a second, the pointer included. A window is
// recorded alone, behind other windows too; the display with everything on it. It prints
// "recording" once the file has started, and on stopping one JSON line: {"seconds", "bytes"},
// with "early", the reason, when it ended before it was stopped (its window closed, moved or
// changed size).
// It stops after <seconds>, on SIGINT, SIGTERM or SIGHUP, when the process that started it
// ends, or when nothing reads the run's output any more (fd 3, below), and finishes the file
// each time. While it still waits for macOS's list of windows, it ends at once, with no file.
// A file it was writing when it was killed is whole up to then, at <out.mov>, not renamed.
// SCRecordingOutput writes it as it goes (a recorder killed 5 s in left 5 s). While it records
// the display is kept on. A display that sleeps leaves the video on its last picture.
//
// frame saves the frame shown at <seconds> and prints {"at", "w", "h", "seconds"}: the time of
// that frame, its size in pixels, and the video's length. The PNG has the resolution of the
// display recorded, which record writes into the video.
//
// Errors go to stderr, with exit status 1.

import AppKit
import AVFoundation
import IOKit.pwr_mgt
import ScreenCaptureKit

// How long a stopped recording may take to finish its file.
let FINISH_SECONDS = 10.0
// How long the result waits for the reason a stream ended by itself, once its file is finished.
let REASON_SECONDS = 2.0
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

// Writes the number of pixels per point into a finished video, replacing its movie header.
func setScale(_ scale: Double, of video: URL) throws {
    let movie = try AVMutableMovie(url: video, options: nil, error: ())
    let item = AVMutableMetadataItem()
    item.identifier = SCALE_KEY
    item.dataType = kCMMetadataBaseDataType_UTF8 as String
    item.value = String(scale) as NSString
    movie.metadata += [item]
    try movie.writeHeader(to: video, fileType: .mov, options: .addMovieHeaderToDestination)
}

// The number setScale wrote into the video, or 1 if there is none, as in one whose recorder was
// killed.
func scale(of video: AVAsset) async -> Double {
    guard let items = try? await video.load(.metadata),
          let item = AVMetadataItem.metadataItems(from: items, filteredByIdentifier: SCALE_KEY).first,
          let text = try? await item.load(.stringValue), let scale = Double(text), scale > 0 else { return 1 }
    return scale
}

final class Recorder: NSObject, SCStreamDelegate, SCStreamOutput, SCRecordingOutputDelegate {
    let file: URL
    let seconds: Double
    // What the file is renamed to once it is finished, if anything.
    let finished: URL?
    // The display's pixels per point as the recording started.
    let scale: Double
    var stream: SCStream?
    var output: SCRecordingOutput?
    var stopping = false
    // What a stop waits for, on the main queue: the stream saying that it captures, and its
    // first picture. And whether a stop is waiting.
    var capturing = false
    var pictured = false
    var stopWaits = false
    // Whether the first picture has come, on the frames' queue.
    var sawPicture = false
    // Whether stop() was called, and why the stream ended before it was stopped, if it did.
    // ScreenCaptureKit's callbacks come on queues of its own, so both are under a lock.
    private let lock = NSLock()
    private var stopAsked = false
    private var endedEarly: String?
    var stopped: Bool {
        get { lock.withLock { stopAsked } }
        set { lock.withLock { stopAsked = newValue } }
    }
    var early: String? {
        get { lock.withLock { endedEarly } }
        set { lock.withLock { endedEarly = newValue } }
    }

    init(file: URL, seconds: Double, finished: URL?, scale: Double) {
        self.file = file
        self.seconds = seconds
        self.finished = finished
        self.scale = scale
    }

    // The window recorded and the display its place is counted from, or nil for the display.
    var window: (id: CGWindowID, display: CGRect)?
    let config = SCStreamConfiguration()
    var windowWatch: DispatchSourceTimer?

    // Where the window is on its display, in points, that it is gone, not only off screen, or that
    // macOS didn't say.
    enum Look { case at(CGRect), gone, untold }
    func look() -> Look {
        guard let window else { return .untold }
        // The function takes the ids themselves in place of the array's pointers.
        var ids: [UnsafeRawPointer?] = [UnsafeRawPointer(bitPattern: UInt(window.id))]
        guard let found = CGWindowListCreateDescriptionFromArray(CFArrayCreate(nil, &ids, 1, nil)) as? [[String: Any]] else { return .untold }
        guard let first = found.first else { return .gone }
        guard let bounds = first[kCGWindowBounds as String], let rect = CGRect(dictionaryRepresentation: bounds as! CFDictionary) else { return .untold }
        return .at(rect.offsetBy(dx: -window.display.minX, dy: -window.display.minY))
    }

    // Why the window can be recorded no further, or nil while it can. The part of the display that
    // is recorded can't follow it: a change to a stream's configuration ends its recording.
    func whyWindowEnds() -> String? {
        switch look() {
        case .untold: return nil
        case .gone: return "The window closed"
        case .at(let place):
            if place.size != config.sourceRect.size { return "The window changed size" }
            return place == config.sourceRect ? nil : "The window moved"
        }
    }

    // Looks at the window every 100 ms, and stops once two looks running give the same reason why
    // it can be recorded no further, with that reason, so that one odd look ends nothing.
    func watchWindow() {
        var before: String?
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now(), repeating: .milliseconds(100))
        timer.setEventHandler { [self] in
            guard !stopping else { return timer.cancel() }
            let why = whyWindowEnds()
            if let why, why == before {
                timer.cancel()
                stop(because: why)
            }
            before = why
        }
        timer.resume()
        windowWatch = timer
    }

    // Records `part` of what the filter's display shows, in points, or all of it.
    func start(filter: SCContentFilter, part: CGRect?) throws {
        let size = part?.size ?? filter.contentRect.size
        config.width = Int((size.width * scale).rounded())
        config.height = Int((size.height * scale).rounded())
        if let part {
            config.sourceRect = part
            // The window alone, as a stream of the window has it.
            config.ignoreShadowsDisplay = true
        }
        config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        config.showsCursor = true
        config.queueDepth = 6
        let stream = SCStream(filter: filter, configuration: config, delegate: self)
        // The frames go to the file through the recording output; this output only notes that the
        // first has come.
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: DispatchQueue(label: "frames"))
        let recording = SCRecordingOutputConfiguration()
        recording.outputURL = file
        recording.outputFileType = .mov
        recording.videoCodecType = .h264
        let output = SCRecordingOutput(configuration: recording, delegate: self)
        try stream.addRecordingOutput(output)
        self.stream = stream
        self.output = output
        stream.startCapture { error in
            if let error { fail("The recording couldn't start: \(error.localizedDescription)") }
            DispatchQueue.main.async {
                self.capturing = true
                self.stopIfReady()
                if self.window != nil { self.watchWindow() }
            }
        }
    }

    // Stops the stream; the recording output then finishes the file. The recording output says
    // the file has started before the stream says it captures, and may say so before the first
    // picture. A stream told to stop before the one refuses and captures on, and a file stopped
    // before the other can't be finished, so a stop waits for both. `reason` is why it ends early.
    // With none, the window may still have closed or changed just before.
    func stop(because reason: String? = nil) {
        guard !stopping, stream != nil else { return }
        if let why = reason ?? whyWindowEnds() { early = why }
        stopped = true
        awaitFinish()
        stopWaits = true
        stopIfReady()
    }

    func stopIfReady() {
        guard stopWaits, capturing, pictured else { return }
        stopWaits = false
        stream?.stopCapture { _ in }
    }

    func awaitFinish() {
        stopping = true
        DispatchQueue.main.asyncAfter(deadline: .now() + FINISH_SECONDS) {
            // A stop still held, with the stream not ended by itself meanwhile.
            if self.stopWaits, self.early == nil {
                fail("The recording couldn't be stopped within \(Int(FINISH_SECONDS)) s: "
                    + (self.capturing ? "no picture came. The display may be asleep" : "the stream never said that it captures"))
            }
            fail("The recording didn't finish its file within \(Int(FINISH_SECONDS)) s of stopping")
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard !sawPicture, buffer.imageBuffer != nil else { return }
        sawPicture = true
        DispatchQueue.main.async {
            self.pictured = true
            self.stopIfReady()
        }
    }

    // A stream that macOS ends, as when its display goes. The file is finished as on a stop, and
    // the result says why it ended early.
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        complain("The recording stopped: \(error.localizedDescription)")
        early = error.localizedDescription
        DispatchQueue.main.async {
            if !self.stopping { self.awaitFinish() }
        }
    }

    // The length counts from here, where the file starts. On the main queue, so "recording"
    // comes only once the signals that stop the recording are handled (record()).
    func recordingOutputDidStartRecording(_ output: SCRecordingOutput) {
        DispatchQueue.main.async {
            print("recording")
            fflush(stdout)
            DispatchQueue.main.asyncAfter(deadline: .now() + self.seconds) { self.stop() }
        }
    }

    func recordingOutput(_ output: SCRecordingOutput, didFailWithError error: Error) {
        fail("The recording failed: \(error.localizedDescription)")
    }

    // The length is read from the file, since recordedDuration came in whole seconds. A file
    // finished before a stop is a stream that ended early. Nothing orders this and
    // didStopWithError, which has the reason, so the result waits for it.
    func recordingOutputDidFinishRecording(_ output: SCRecordingOutput) {
        let endedItself = !stopped
        let file = self.file
        let finished = self.finished
        Task {
            // A video without it is still whole, and its frames read as 72 dpi.
            do {
                try setScale(self.scale, of: file)
            } catch {
                complain("The video's scale couldn't be written into it: \(error.localizedDescription)")
            }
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
            let deadline = Date(timeIntervalSinceNow: REASON_SECONDS)
            while endedItself, self.early == nil, Date() < deadline {
                try? await Task.sleep(for: .milliseconds(20))
            }
            if let early = self.early ?? (endedItself ? "The stream ended before it was stopped" : nil) {
                result["early"] = early
            }
            printJSON(result)
            exit(0)
        }
    }
}

var recorder: Recorder?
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

// The most copies at once, so the most recorders of one program is one more.
let MOST_COPIES = 20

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
    var buffer = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
    guard proc_pidpath(getpid(), &buffer, UInt32(buffer.count)) > 0 else { fail("The recorder can't find its own program") }
    let program = String(cString: buffer)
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
        guard let recorder else { fail("The recording was stopped before it started") }
        recorder.stop()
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
    let watched: (id: CGWindowID, display: CGRect)?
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
        filter = SCContentFilter(display: display, including: [window])
        watched = (id, display.frame)
    } else {
        guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() })
        else { fail("The main display isn't available to record") }
        filter = SCContentFilter(display: display, excludingWindows: [])
        watched = nil
    }
    let scale = CGFloat(filter.pointPixelScale)
    await MainActor.run {
        let made = Recorder(file: file, seconds: seconds, finished: finished, scale: Double(scale))
        made.window = watched
        // Where it is now, not where the list had it.
        var part: CGRect?
        if watched != nil {
            switch made.look() {
            case .at(let place): part = place
            case .gone: fail("The window closed before the recording started")
            case .untold: fail("macOS didn't say where window \(target[1]) is")
            }
        }
        recorder = made
        do {
            try made.start(filter: filter, part: part)
        } catch {
            fail("The recording couldn't start: \(error.localizedDescription)")
        }
    }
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

let USAGE = "usage: video record <out.mov> window <id> | screen <seconds> [then <finished.mov>]\n       video frame <in.mov> <seconds> <out.png>"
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
    default:
        fail(USAGE)
    }
}
dispatchMain()
