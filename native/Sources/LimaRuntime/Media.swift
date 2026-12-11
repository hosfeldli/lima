import AppKit
import ApplicationServices
import CoreAudio
import Foundation
import LimaContext
import LimaProtocol
import Vision

// MARK: Audio devices (spec v2 §10)

struct AudioOutput: Codable, Sendable {
    var id: UInt32
    var name: String
    var isDefault: Bool
    var transport: String
}

enum AudioDevices {
    static func outputs() -> [AudioOutput] {
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr else { return [] }
        var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &ids) == noErr else { return [] }
        let current = defaultOutput()
        return ids.compactMap { id in
            guard outputChannels(id) > 0, let name = string(id, kAudioObjectPropertyName) else { return nil }
            return AudioOutput(id: id, name: name, isDefault: id == current, transport: transport(id))
        }
    }

    static func defaultOutput() -> AudioDeviceID {
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultOutputDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var id = AudioDeviceID(0)
        var size = UInt32(MemoryLayout<AudioDeviceID>.size)
        AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &id)
        return id
    }

    static func setDefaultOutput(_ id: UInt32) throws {
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultOutputDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var device = AudioDeviceID(id)
        let status = AudioObjectSetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, UInt32(MemoryLayout<AudioDeviceID>.size), &device)
        guard status == noErr else { throw BridgeError(.internalError, "could not switch output (\(status))") }
        var system = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultSystemOutputDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        AudioObjectSetPropertyData(AudioObjectID(kAudioObjectSystemObject), &system, 0, nil, UInt32(MemoryLayout<AudioDeviceID>.size), &device)
    }

    static func volume() -> Float? {
        let device = defaultOutput()
        for element in [kAudioObjectPropertyElementMain, 1] {
            var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyVolumeScalar, mScope: kAudioDevicePropertyScopeOutput, mElement: element)
            var value: Float32 = 0
            var size = UInt32(MemoryLayout<Float32>.size)
            if AudioObjectGetPropertyData(device, &address, 0, nil, &size, &value) == noErr { return value }
        }
        return nil
    }

    static func setVolume(_ value: Float) throws {
        let device = defaultOutput()
        var applied = false
        for element in [kAudioObjectPropertyElementMain, 1, 2] {
            var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyVolumeScalar, mScope: kAudioDevicePropertyScopeOutput, mElement: element)
            var settable: DarwinBoolean = false
            guard AudioObjectIsPropertySettable(device, &address, &settable) == noErr, settable.boolValue else { continue }
            var v = Float32(value)
            if AudioObjectSetPropertyData(device, &address, 0, nil, UInt32(MemoryLayout<Float32>.size), &v) == noErr { applied = true }
            if element == kAudioObjectPropertyElementMain && applied { break }
        }
        guard applied else { throw BridgeError(.internalError, "this output device has no software volume") }
    }

    private static func outputChannels(_ id: AudioDeviceID) -> Int {
        var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreamConfiguration, mScope: kAudioDevicePropertyScopeOutput, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(id, &address, 0, nil, &size) == noErr, size > 0 else { return 0 }
        let list = UnsafeMutableRawPointer.allocate(byteCount: Int(size), alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { list.deallocate() }
        guard AudioObjectGetPropertyData(id, &address, 0, nil, &size, list) == noErr else { return 0 }
        let buffers = UnsafeMutableAudioBufferListPointer(list.assumingMemoryBound(to: AudioBufferList.self))
        return buffers.reduce(0) { $0 + Int($1.mNumberChannels) }
    }

    private static func string(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
        var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var name: Unmanaged<CFString>?
        var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        guard AudioObjectGetPropertyData(id, &address, 0, nil, &size, &name) == noErr else { return nil }
        return name?.takeRetainedValue() as String?
    }

    private static func transport(_ id: AudioObjectID) -> String {
        var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyTransportType, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var value: UInt32 = 0
        var size = UInt32(MemoryLayout<UInt32>.size)
        AudioObjectGetPropertyData(id, &address, 0, nil, &size, &value)
        switch value {
        case kAudioDeviceTransportTypeBuiltIn: return "built-in"
        case kAudioDeviceTransportTypeBluetooth, kAudioDeviceTransportTypeBluetoothLE: return "bluetooth"
        case kAudioDeviceTransportTypeUSB: return "usb"
        case kAudioDeviceTransportTypeHDMI, kAudioDeviceTransportTypeDisplayPort: return "display"
        case kAudioDeviceTransportTypeAirPlay: return "airplay"
        case kAudioDeviceTransportTypeVirtual, kAudioDeviceTransportTypeAggregate: return "virtual"
        default: return "other"
        }
    }
}

// MARK: Now playing & controls

struct NowPlaying: Codable, Sendable {
    var player: String
    var title: String
    var artist: String
    var album: String
    var state: String
    var durationMs: Double?
    var updatedAt: Double
    /// Spotify artwork (https); Music has none to share by URL.
    var artworkURL: String?
    /// Playback position when the notification fired (or when queried).
    var positionMs: Double?
    /// The track's tempo when the player knows it (Music's BPM field; Spotify
    /// shares none). The sidebar's notes keep time with it.
    var bpm: Double? = nil

    /// A tempo worth using: Music reports 0 for tracks without one.
    static func tempo(_ value: Any?) -> Double? {
        let number: Double?
        switch value {
        case let value as NSNumber: number = value.doubleValue
        case let value as String: number = Double(value.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: "."))
        default: number = nil
        }
        guard let number, (40...260).contains(number) else { return nil }
        return number
    }
}

/// Spotify and Music post track metadata as distributed notifications; no
/// audio is captured and nothing beyond metadata is stored (spec v2 §8).
final class NowPlayingMonitor: @unchecked Sendable {
    private let lock = NSLock()
    private var tracks: [String: NowPlaying] = [:]
    private var current: NowPlaying? { lock.withLock { tracks.values.max { $0.updatedAt < $1.updatedAt } } }
    private var lastRecordedKey: String?
    private let onChange: @Sendable (NowPlaying, Bool) -> Void

    init(onChange: @escaping @Sendable (NowPlaying, Bool) -> Void) {
        self.onChange = onChange
        let center = DistributedNotificationCenter.default()
        center.addObserver(forName: Notification.Name("com.spotify.client.PlaybackStateChanged"), object: nil, queue: .main) { [weak self] note in
            self?.update(player: "Spotify", info: note.userInfo ?? [:], durationScale: 1)
        }
        center.addObserver(forName: Notification.Name("com.apple.Music.playerInfo"), object: nil, queue: .main) { [weak self] note in
            self?.update(player: "Music", info: note.userInfo ?? [:], durationScale: 1)
        }
    }

    private func update(player: String, info: [AnyHashable: Any], durationScale: Double) {
        var item = NowPlaying(
            player: player,
            title: info["Name"] as? String ?? "",
            artist: info["Artist"] as? String ?? "",
            album: info["Album"] as? String ?? "",
            state: info["Player State"] as? String ?? "",
            durationMs: ((info["Duration"] as? NSNumber)?.doubleValue ?? (info["Total Time"] as? NSNumber)?.doubleValue).map { $0 * durationScale },
            updatedAt: Date().timeIntervalSince1970 * 1000,
            artworkURL: current?.player == player && current?.title == (info["Name"] as? String ?? "") ? current?.artworkURL : nil,
            positionMs: (info["Playback Position"] as? NSNumber).map { $0.doubleValue * 1000 }
        )
        let title = item.title, artist = item.artist
        item.bpm = NowPlaying.tempo(info["BPM"])
            ?? lock.withLock { tracks[player].flatMap { $0.title == title && $0.artist == artist ? $0.bpm : nil } }
        lock.withLock { tracks[player] = item }
        if player == "Spotify", item.artworkURL == nil, !item.title.isEmpty { fetchArtwork(for: item) }
        let key = "\(player)|\(item.title)|\(item.artist)"
        let isNewTrack = item.state == "Playing" && !item.title.isEmpty && key != lastRecordedKey
        if isNewTrack { lastRecordedKey = key }
        onChange(item, isNewTrack)
    }
}

extension NowPlayingMonitor {
    /// Spotify exposes the cover as a URL through AppleScript (the same
    /// Automation permission its playback controls use).
    func fetchArtwork(for item: NowPlaying) {
        DispatchQueue.global().async { [weak self] in
            guard let url = MediaControl.query("Spotify", "artwork url of current track"), url.hasPrefix("https://") else { return }
            DispatchQueue.main.async {
                guard let self else { return }
                let updated = self.lock.withLock { () -> NowPlaying? in
                    guard var current = self.tracks[item.player], current.title == item.title, current.artist == item.artist else { return nil }
                    current.artworkURL = url
                    self.tracks[item.player] = current
                    return current
                }
                if let updated { self.onChange(updated, false) }
            }
        }
    }

    /// Current state with a fresh playback position. `quietly` reads it only
    /// when macOS already lets Lima ask the player (a window opening while
    /// Spotify plays), so it never brings up the Automation prompt unasked.
    func refreshed(player: String?, refresh: Bool, quietly: Bool = false) -> NowPlaying? {
        let cached = player.flatMap { key in lock.withLock { tracks[key] } } ?? (player == nil ? current : nil)
        guard refresh else { return cached }
        let target = player ?? cached?.player ?? (MediaControl.isRunning("Spotify") ? "Spotify" : "Music")
        if quietly, !MediaControl.mayAutomate(target) { return cached }
        if let playback = target == "Spotify" ? MediaControl.spotifySnapshot() : target == "Music" ? MediaControl.musicSnapshot() : nil {
            // Spotify posts nothing until the song changes or pauses, so a
            // window that opens while it plays learns it here.
            var item = playback
            lock.withLock {
                if item.bpm == nil, let known = tracks[target], known.title == item.title, known.artist == item.artist { item.bpm = known.bpm }
                tracks[target] = item
            }
            return item
        }
        guard var item = cached, MediaControl.isRunning(target) else { return nil }
        if let seconds = MediaControl.query(item.player, "player position").flatMap({ Double($0.replacingOccurrences(of: ",", with: ".")) }) {
            item.positionMs = seconds * 1000
            item.updatedAt = Date().timeIntervalSince1970 * 1000
        }
        return item
    }
}

/// `AEDeterminePermissionToAutomateTarget` can wait on macOS indefinitely
/// (seen from the runtime daemon while Spotify plays). Called on Swift's
/// cooperative pool, each window's quiet now-playing read blocked a thread
/// until none was left, and every bridge call (Censor Mode's unlock card
/// among them) timed out. So the check runs on its own queue, one at a time
/// per app, a caller waits at most `wait`, and answers are kept a while.
final class AutomationPermission: @unchecked Sendable {
    static let shared = AutomationPermission()

    private let lock = NSLock()
    private let queue = DispatchQueue(label: "app.lima.media.automation-permission")
    private let wait: TimeInterval
    private let keep: TimeInterval
    private var answers: [String: (allowed: Bool, at: Date)] = [:]
    private var pending: [String: DispatchGroup] = [:]

    init(wait: TimeInterval = 0.5, keep: TimeInterval = 60) {
        self.wait = wait
        self.keep = keep
    }

    /// The kept answer, or `check()` run off the caller's thread; false when
    /// it doesn't answer in time (a later call picks its answer up).
    func allowed(_ bundle: String, check: @escaping @Sendable () -> Bool) -> Bool {
        let (cached, group, start) = lock.withLock { () -> (Bool?, DispatchGroup?, Bool) in
            if let answer = answers[bundle], Date().timeIntervalSince(answer.at) < keep { return (answer.allowed, nil, false) }
            if let running = pending[bundle] { return (nil, running, false) }
            let group = DispatchGroup()
            group.enter()
            pending[bundle] = group
            return (nil, group, true)
        }
        if let cached { return cached }
        guard let group else { return false }
        if start {
            queue.async { [self] in
                let allowed = check()
                lock.withLock {
                    answers[bundle] = (allowed, Date())
                    pending[bundle] = nil
                }
                group.leave()
            }
        }
        guard group.wait(timeout: .now() + wait) == .success else { return false }
        return lock.withLock { answers[bundle]?.allowed ?? false }
    }
}

enum MediaControl {
    static func isRunning(_ player: String) -> Bool {
        let bundle = player == "Spotify" ? "com.spotify.client" : "com.apple.Music"
        return NSWorkspace.shared.runningApplications.contains { $0.bundleIdentifier == bundle }
    }

    /// Whether macOS already lets Lima send the player Apple events, without
    /// asking (false when it would prompt, was refused, or macOS hasn't
    /// answered within half a second).
    static func mayAutomate(_ player: String) -> Bool {
        guard isRunning(player) else { return false }
        let bundle = player == "Spotify" ? "com.spotify.client" : "com.apple.Music"
        return AutomationPermission.shared.allowed(bundle) { askMacOS(bundle) }
    }

    private static func askMacOS(_ bundle: String) -> Bool {
        var target = AEAddressDesc()
        let status = bundle.withCString { pointer in
            AECreateDesc(typeApplicationBundleID, pointer, strlen(pointer), &target)
        }
        guard status == noErr else { return false }
        defer { AEDisposeDesc(&target) }
        return AEDeterminePermissionToAutomateTarget(&target, typeWildCard, typeWildCard, false) == noErr
    }

    /// One AppleScript property read from a running player (nil if it's not running).
    static func query(_ player: String, _ expression: String) -> String? {
        guard isRunning(player) else { return nil }
        return script("tell application \"\(player)\" to \(expression)")
    }

    private static func script(_ source: String) -> String? {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        process.arguments = ["-e", "with timeout of 5 seconds\n\(source)\nend timeout"]
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = FileHandle.nullDevice
        guard (try? process.run()) != nil else { return nil }
        let output = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { return nil }
        let text = String(decoding: output, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text
    }

    static func spotifySnapshot() -> NowPlaying? {
        guard isRunning("Spotify"), let response = script("""
        tell application "Spotify"
            set t to current track
            set cover to ""
            try
                set cover to artwork url of t as text
            end try
            set fields to {name of t, artist of t, album of t, player state as text, duration of t as text, player position as text, cover}
        end tell
        set AppleScript's text item delimiters to character id 30
        return fields as text
        """) else { return nil }
        let fields = response.components(separatedBy: "\u{1e}")
        guard fields.count == 7 else { return nil }
        let artwork = fields[6].hasPrefix("https://") ? fields[6] : nil
        let position = Double(fields[5].replacingOccurrences(of: ",", with: "."))
        return NowPlaying(player: "Spotify", title: fields[0], artist: fields[1], album: fields[2], state: fields[3].capitalized,
                          durationMs: Double(fields[4]), updatedAt: Date().timeIntervalSince1970 * 1000,
                          artworkURL: artwork, positionMs: position.map { $0 * 1000 })
    }

    /// Apple Music's current track (Music posts no notification until the
    /// track changes, so a fresh pill asks).
    static func musicSnapshot() -> NowPlaying? {
        guard isRunning("Music"), let response = script("""
        tell application "Music"
            if player state is stopped then return ""
            set t to current track
            set fields to {name of t, artist of t, album of t, player state as text, duration of t as text, player position as text}
            set tempo to 0
            try
                set tempo to bpm of t
            end try
            set end of fields to tempo as text
        end tell
        set AppleScript's text item delimiters to character id 30
        return fields as text
        """) else { return nil }
        let fields = response.components(separatedBy: "\u{1e}")
        guard fields.count == 7 else { return nil }
        let number = { (text: String) in Double(text.replacingOccurrences(of: ",", with: ".")) }
        return NowPlaying(player: "Music", title: fields[0], artist: fields[1], album: fields[2], state: fields[3].capitalized,
                          durationMs: number(fields[4]).map { $0 * 1000 }, updatedAt: Date().timeIntervalSince1970 * 1000,
                          artworkURL: nil, positionMs: number(fields[5]).map { $0 * 1000 }, bpm: NowPlaying.tempo(fields[6]))
    }

    static func send(_ command: String, player: String? = nil) throws {
        let target = player == "Spotify" || (player == nil && isRunning("Spotify")) ? "Spotify" : "Music"
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        process.arguments = ["-e", "with timeout of 5 seconds\ntell application \"\(target)\" to \(command)\nend timeout"]
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw BridgeError(.notAuthorized, "Allow Lima to control \(target) in System Settings → Privacy & Security → Automation") }
    }

    /// Starts Spotify DJ without taking you out of what you were doing.
    ///
    /// Spotify brings itself forward when AppleScript starts a playlist, a
    /// moment after the script returns. The DJ button used to minimize
    /// Spotify's windows straight after the script (before Spotify came
    /// forward), so Spotify still ended up the active app, often with nothing
    /// on screen, and your keystrokes went to it instead of the page you were
    /// typing in. Now Lima waits for Spotify to come forward and hides it,
    /// which hands the keyboard back to the app you were in; when Spotify
    /// stays in the background its windows are left alone.
    static func playDJ() async throws {
        guard let spotify = NSRunningApplication.runningApplications(withBundleIdentifier: "com.spotify.client").first else {
            throw BridgeError(.badRequest, "Start Spotify to use DJ.")
        }
        let (wasActive, previous) = await MainActor.run { (spotify.isActive, NSWorkspace.shared.frontmostApplication?.processIdentifier) }
        try send("play track \"spotify:playlist:37i9dQZF1EYkqdzj48dyYq\"", player: "Spotify")
        guard !wasActive else { return }
        await keepFocus(off: spotify, returningTo: previous)
    }

    /// Waits up to 1.5 s for `spotify` to come forward; if it does, hides it
    /// so the app that was in front gets the keyboard back.
    private static func keepFocus(off spotify: NSRunningApplication, returningTo previous: pid_t?) async {
        for _ in 0..<30 {
            let forward = await MainActor.run { spotify.isActive || NSWorkspace.shared.frontmostApplication == spotify }
            if forward {
                await MainActor.run {
                    // Spotify is the active app now, so it can hand activation
                    // straight to the app you were in (macOS 14's cooperative
                    // activation ignores a plain activate() from the runtime,
                    // and hiding alone let macOS pick Finder: the desktop).
                    if let previous, previous != spotify.processIdentifier,
                       let app = NSRunningApplication(processIdentifier: previous) {
                        _ = app.activate(from: spotify, options: [])
                    }
                    _ = spotify.hide()
                }
                return
            }
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
    }

    static func openSpotify() throws {
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.spotify.client"),
              NSWorkspace.shared.open(url) else { throw BridgeError(.badRequest, "Install Spotify to use desktop playback controls.") }
    }
}

// MARK: Screenshot capture & OCR (spec v2 §9)

struct CaptureRecord: Codable, Sendable {
    var id: String
    var createdAt: Double
    var width: Int
    var height: Int
    var pngBase64: String
    /// Where the pointer was when a region capture ended (the corner you
    /// let go at), in screen points from the top-left of the main display,
    /// so Scan Text's card can appear near where you dragged.
    var pointerX: Double? = nil
    var pointerY: Double? = nil
}

/// The pointer, in screen points from the top-left of the main display.
@MainActor func pointerFromTop() -> (x: Double, y: Double) {
    let location = NSEvent.mouseLocation
    let height = NSScreen.screens.first?.frame.height ?? 0
    return (Double(location.x), Double(height - location.y))
}

struct OCRLine: Codable, Sendable {
    var text: String
    var confidence: Float
    /// Pixel rectangle in the captured image's coordinate space (origin top-left).
    var x: Double, y: Double, width: Double, height: Double
}

/// Captures go to an in-memory Studio tray. They are never written to
/// context history; saving to Notes stores them as encrypted attachments.
actor CaptureService {
    static let shared = CaptureService()
    enum Mode { case region, window, display(Int) }

    private var tray: [CaptureRecord] = []

    func capture(_ mode: Mode) async throws -> CaptureRecord {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("lima-capture-\(UUID().uuidString).png")
        defer { try? FileManager.default.removeItem(at: file) }
        // screencapture handles multi-display layouts, Retina scale, Spaces
        // and window picking natively.
        var arguments = ["-x", "-t", "png"]
        switch mode {
        case .region: arguments += ["-i", "-s"]
        case .window: arguments += ["-i", "-w", "-o"]
        case .display(let number): arguments += ["-D", String(max(1, number))]
        }
        arguments.append(file.path)
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        process.arguments = arguments
        try process.run()
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            process.terminationHandler = { _ in continuation.resume() }
        }
        guard let data = try? Data(contentsOf: file), let image = NSImage(data: data),
              let rep = image.representations.first else {
            throw BridgeError(.badRequest, "Capture cancelled. If nothing was captured, allow Screen Recording for Lima in System Settings.")
        }
        var record = CaptureRecord(id: UUID().uuidString, createdAt: Date().timeIntervalSince1970 * 1000,
                                   width: rep.pixelsWide, height: rep.pixelsHigh, pngBase64: data.base64EncodedString())
        if case .region = mode {
            let pointer = await MainActor.run { pointerFromTop() }
            record.pointerX = pointer.x
            record.pointerY = pointer.y
        }
        tray.insert(record, at: 0)
        if tray.count > 20 { tray.removeLast() }
        return record
    }

    func list() -> [CaptureRecord] { tray }

    func put(_ png: Data, width: Int, height: Int) -> CaptureRecord {
        let record = CaptureRecord(id: UUID().uuidString, createdAt: Date().timeIntervalSince1970 * 1000, width: width, height: height,
                                   pngBase64: png.base64EncodedString())
        tray.insert(record, at: 0)
        if tray.count > 20 { tray.removeLast() }
        return record
    }

    func get(_ id: String) -> CaptureRecord? { tray.first { $0.id == id } }

    func discard(_ id: String) { tray.removeAll { $0.id == id } }

    /// Vision OCR; boxes converted from Vision's normalized bottom-left
    /// space to image pixels with a top-left origin. Runs in the isolated
    /// helper (`IsolatedJobs` "image.ocr"); the runtime calls `Isolated.ocr`.
    static func recognizeInProcess(png: Data, cpuOnly: Bool = false) throws -> [OCRLine] {
        guard let source = CGImageSourceCreateWithData(png as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { throw BridgeError(.badRequest, "invalid image") }
        let width = Double(image.width), height = Double(image.height)
        func recognize(onCPU: Bool) throws -> VNRecognizeTextRequest {
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.usesLanguageCorrection = true
            if onCPU, let devices = try? request.supportedComputeStageDevices {
                for (stage, list) in devices {
                    if let cpu = list.first(where: { if case .cpu = $0 { return true } else { return false } }) { request.setComputeDevice(cpu, for: stage) }
                }
            }
            try VNImageRequestHandler(cgImage: image).perform([request])
            return request
        }
        // A Mac whose GPU or Neural Engine Vision can't use (an Intel Mac, a
        // virtual machine, the isolated helper) still reads on the CPU.
        let request: VNRecognizeTextRequest
        if cpuOnly { request = try recognize(onCPU: true) } else {
            do { request = try recognize(onCPU: false) } catch { request = try recognize(onCPU: true) }
        }
        return (request.results ?? []).compactMap { observation in
            guard let candidate = observation.topCandidates(1).first else { return nil }
            let box = observation.boundingBox
            return OCRLine(text: candidate.string, confidence: candidate.confidence,
                           x: box.minX * width, y: (1 - box.maxY) * height, width: box.width * width, height: box.height * height)
        }
    }
}

extension Runtime {
    func registerMedia() {
        register("audio.outputs") { _, _ in try JSONValue.from(AudioDevices.outputs()) }
        register("audio.setOutput") { params, _ in
            guard let id = UInt32(exactly: params.int("id", default: 0)) else {
                throw BridgeError(.badRequest, "Choose an available audio output.")
            }
            try AudioDevices.setDefaultOutput(id)
            return try JSONValue.from(AudioDevices.outputs())
        }
        register("audio.volume") { params, _ in
            if let value = params?["value"]?.doubleValue { try AudioDevices.setVolume(Float(min(max(value, 0), 1))) }
            return .number(Double(AudioDevices.volume() ?? 0))
        }
        register("media.nowPlaying") { [unowned self] params, _ in
            (try? JSONValue.from(self.nowPlaying?.refreshed(player: params.optionalString("player"),
                refresh: params?["refresh"]?.boolValue == true, quietly: params?["quietly"]?.boolValue == true))) ?? .null
        }
        register("media.control") { params, context in
            let action = try params.string("action")
            // Opening the player brings it forward, so only you can ask for that.
            if action == "open", context.origin != .browser { throw BridgeError(.notAuthorized, "The player opens from Lima's own windows.") }
            let player = params.optionalString("player")
            switch action {
            case "playpause": try MediaControl.send("playpause", player: player)
            case "next": try MediaControl.send("next track", player: player)
            case "previous": try MediaControl.send("previous track", player: player)
            case "dj": try await MediaControl.playDJ()
            case "seek":
                let target = player == "Music" ? "Music" : "Spotify"
                guard let seconds = params?["seconds"]?.doubleValue, seconds.isFinite, (0...86400).contains(seconds),
                      MediaControl.isRunning(target) else {
                    throw BridgeError(.badRequest, "Choose a position in the current \(target) track.")
                }
                try MediaControl.send("set player position to \(seconds)", player: target)
            case "open":
                if player == "Music" { NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/Music.app")) }
                else { try MediaControl.openSpotify() }
            default: throw BridgeError(.badRequest, "unknown media action")
            }
            return .null
        }
        register("capture.take") { params, _ in
            let mode: CaptureService.Mode
            switch params.optionalString("mode") ?? "region" {
            case "window": mode = .window
            case "display": mode = .display(params.int("display", default: 1))
            default: mode = .region
            }
            return try JSONValue.from(try await CaptureService.shared.capture(mode))
        }
        // Screen Recording: whether macOS lets Lima see other apps' windows.
        // Without it a capture shows only the desktop, so Scan Text asks first.
        register("capture.permission") { _, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you can check Lima's permissions") }
            return .object(["screen": .bool(CGPreflightScreenCaptureAccess())])
        }
        // Asks macOS once (it shows its own prompt the first time); after
        // that, System Settings is the only way to change it.
        register("capture.requestPermission") { _, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you can change Lima's permissions") }
            return .object(["screen": .bool(await MainActor.run { CGRequestScreenCaptureAccess() })])
        }
        register("capture.list") { _, _ in try JSONValue.from(await CaptureService.shared.list()) }
        // A page captured in the browser (Capture Full Page), kept in the
        // same in-memory tray as screen captures until you save it.
        register("capture.put") { params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only Lima adds captures") }
            let png = try params.string("png")
            guard png.utf8.count <= 80_000_000, let data = Data(base64Encoded: png), let image = NSImage(data: data),
                  let rep = image.representations.first else { throw BridgeError(.badRequest, "That isn't a PNG.") }
            return try JSONValue.from(await CaptureService.shared.put(data, width: rep.pixelsWide, height: rep.pixelsHigh))
        }
        register("capture.get") { params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only Lima reads captures") }
            guard let record = await CaptureService.shared.get(try params.string("id")) else { throw BridgeError(.badRequest, "That capture is gone. Take it again.") }
            return try JSONValue.from(record)
        }
        register("capture.discard") { params, _ in await CaptureService.shared.discard(try params.string("id")); return .null }
        register("capture.ocr") { params, _ in
            let png: Data
            if let id = params.optionalString("id") {
                guard let record = await CaptureService.shared.get(id), let data = Data(base64Encoded: record.pngBase64) else { throw BridgeError(.badRequest, "capture not found") }
                png = data
            } else {
                guard let data = Data(base64Encoded: try params.string("png")) else { throw BridgeError(.badRequest, "png must be base64") }
                png = data
            }
            do { return try JSONValue.from(try await Isolated.ocr(png)) } catch let failure as Isolated.Failure { throw failure.bridge }
        }
    }
}

