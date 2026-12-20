import AudioToolbox
import CoreAudio
import Foundation
import LimaProtocol

/// What the music player's notes hear: how loud the sound your Mac is
/// playing is, in three bands, 40 times a second, with its spectrum's
/// onsets, six band energies, brightness and melody, the kind of sound
/// (talking, singing, music, an instrument) and the output's latency
/// (MusicAnalysis.swift), from any app (Spotify,
/// Music, a browser tab, a DRM stream). Lima's notes then land on the beats
/// you actually hear and change with each part of the song.
///
/// It's a Core Audio process tap (macOS 14.2+) of the system's output mix,
/// read through a private aggregate device. The tap only runs while the
/// browser holds a lease (`media.pulse.start`, renewed every few seconds
/// while the player is visible and playing) and stops by itself when the
/// lease runs out. Nothing is recorded: each 25 ms of sound becomes a few
/// numbers on the audio thread (the last 2,048 samples are held for the
/// spectrum, and about 0.2 s at a time goes to Apple's classifier on the
/// Mac) and is dropped; the numbers go only to the
/// browser's own connection and aren't stored.
///
/// It runs in the browser's relay (`lima-host --stdio`, see `PulseRelay`),
/// never in the shared runtime: the relay is always the Lima app's own
/// child, so macOS's System Audio Recording prompt and its switch in
/// Privacy & Security name Lima. The runtime may have been started by a
/// connected app or the Shortcuts helper, and macOS would ask for them.
///
/// The tap follows the Mac's sound: when the output changes (AirPods,
/// HDMI), after sleep, or when the audio stops arriving for any other
/// reason, it opens again on the current output.
///
/// macOS asks once ("System Audio Recording Only", in Privacy & Security);
/// until it's allowed the tap hears silence, which the browser takes as
/// "no access" and follows the tempo instead.
final class AudioPulse: @unchecked Sendable {
    static let shared = AudioPulse()

    /// One reading every this many milliseconds of sound.
    static let hopMilliseconds = 25.0
    static let leaseSeconds = 8.0
    /// No audio from the device for this long while listening: open again.
    static let stallSeconds = 2.0

    private let lock = NSLock()
    private var tapID = AudioObjectID(kAudioObjectUnknown)
    private var aggregateID = AudioObjectID(kAudioObjectUnknown)
    private var procID: AudioDeviceIOProcID?
    private var leaseUntil = Date.distantPast
    private var leaseTimer: DispatchSourceTimer?
    private var lastAudio = Date.distantPast
    private var lastSound = Date.distantPast
    private var openedAt = Date.distantPast
    /// Stalls in a row (no audio at all since opening): each waits longer.
    private var stalls = 0
    private var outputListener: AudioObjectPropertyListenerBlock?
    /// Output changes seen (on the control queue), to wait for the last one.
    private var outputChanges = 0
    /// How many times the tap opened again (a new output, a wake, a stall).
    private(set) var reopenCount = 0
    /// Starting, stopping and the lease; never the audio thread.
    private let control = DispatchQueue(label: "dev.lima.audio-pulse.control", qos: .userInitiated)
    /// The device's audio arrives here.
    private let audio = DispatchQueue(label: "dev.lima.audio-pulse", qos: .userInteractive)
    private var analyzer = PulseAnalyzer(sampleRate: 48_000)
    /// Onsets, bands, brightness and the melody (MusicAnalysis.swift).
    private var spectral: SpectralAnalyzer?
    /// Talking, singing, music or an instrument (Apple's on-device classifier).
    private var classifier: SoundClassifier?
    /// How late (ms) what the tap hears reaches your ears on this output.
    private var latency = 0.0
    var emit: (@Sendable (JSONValue) -> Void)?

    var running: Bool { lock.lock(); defer { lock.unlock() }; return procID != nil }

    /// Whether something louder than silence came through lately (no access
    /// reads as silence).
    var hearing: Bool { lock.lock(); defer { lock.unlock() }; return Date().timeIntervalSince(lastSound) < 3 }

    /// Starts listening (or renews the lease). Throws when macOS has no tap
    /// (before 14.2) or the device can't be made.
    func start() throws {
        try control.sync {
            lock.lock()
            leaseUntil = Date().addingTimeInterval(Self.leaseSeconds)
            let open = procID != nil
            lock.unlock()
            if open { return }
            guard #available(macOS 14.2, *) else { throw BridgeError(.badRequest, "Listening to the music needs macOS 14.2 or later.") }
            try self.open()
            watchOutput()
            if leaseTimer == nil {
                let timer = DispatchSource.makeTimerSource(queue: control)
                timer.schedule(deadline: .now() + 1, repeating: 1)
                timer.setEventHandler { [weak self] in self?.checkLease() }
                timer.resume()
                leaseTimer = timer
            }
        }
    }

    func stop() {
        control.sync { shutDown() }
    }

    private func shutDown() {
        leaseTimer?.cancel()
        leaseTimer = nil
        unwatchOutput()
        close()
    }

    /// Every second: the lease, and whether the audio still arrives.
    private func checkLease() {
        lock.lock()
        let expired = Date() > leaseUntil
        if lastAudio > openedAt { stalls = 0 }
        let patience = Self.stallSeconds * pow(2, Double(min(stalls, 4)))
        let stalled = procID != nil && Date().timeIntervalSince(max(lastAudio, openedAt)) > patience
        if stalled { stalls += 1 }
        let closed = procID == nil
        lock.unlock()
        if expired { shutDown(); return }
        if stalled || closed { reopen() }
    }

    /// Opens the tap again on the current output (after a device change,
    /// sleep, or a stall). Quietly waits for the next second if it fails.
    private func reopen() {
        close()
        guard #available(macOS 14.2, *) else { return }
        do {
            try open()
            lock.lock(); reopenCount += 1; let count = reopenCount; lock.unlock()
            FileHandle.standardError.write(Data("lima-host: music notes listen on the current output again (\(count))\n".utf8))
        } catch {
            FileHandle.standardError.write(Data("lima-host: music notes can't listen yet: \(error)\n".utf8))
        }
    }

    /// The Mac's output changing (AirPods connecting, a display's speakers)
    /// moves the tap to it.
    private func watchOutput() {
        guard outputListener == nil else { return }
        // Both defaults change together: one reopen, once the change settles.
        let listener: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
            guard let self else { return }
            self.outputChanges += 1
            let change = self.outputChanges
            self.control.asyncAfter(deadline: .now() + 0.25) { [weak self] in
                guard let self, change == self.outputChanges else { return }
                self.lock.lock(); let open = self.procID != nil; self.lock.unlock()
                if open { self.reopen() }
            }
        }
        for selector in [kAudioHardwarePropertyDefaultOutputDevice, kAudioHardwarePropertyDefaultSystemOutputDevice] {
            var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
            AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &address, control, listener)
        }
        outputListener = listener
    }

    private func unwatchOutput() {
        guard let listener = outputListener else { return }
        for selector in [kAudioHardwarePropertyDefaultOutputDevice, kAudioHardwarePropertyDefaultSystemOutputDevice] {
            var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
            AudioObjectRemovePropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &address, control, listener)
        }
        outputListener = nil
    }

    @available(macOS 14.2, *)
    private func open() throws {
        let description = CATapDescription(stereoGlobalTapButExcludeProcesses: [])
        description.uuid = UUID()
        description.isPrivate = true
        description.muteBehavior = .unmuted
        var tap = AudioObjectID(kAudioObjectUnknown)
        var status = AudioHardwareCreateProcessTap(description, &tap)
        guard status == noErr else { throw BridgeError(.badRequest, "macOS didn't let Lima listen (\(status)).") }
        var format = AudioStreamBasicDescription()
        _ = Self.read(tap, kAudioTapPropertyFormat, &format)
        // The output device is the clock; the tap is the only input.
        var output = AudioObjectID(kAudioObjectUnknown)
        _ = Self.read(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultSystemOutputDevice, &output)
        var outputUID: CFString = "" as CFString
        _ = Self.read(output, kAudioDevicePropertyDeviceUID, &outputUID)
        var settings: [String: Any] = [
            kAudioAggregateDeviceNameKey: "Lima Music Notes",
            kAudioAggregateDeviceUIDKey: "dev.lima.pulse.\(UUID().uuidString)",
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceTapListKey: [[kAudioSubTapDriftCompensationKey: true, kAudioSubTapUIDKey: description.uuid.uuidString]],
        ]
        if !(outputUID as String).isEmpty {
            settings[kAudioAggregateDeviceMainSubDeviceKey] = outputUID as String
            settings[kAudioAggregateDeviceSubDeviceListKey] = [[kAudioSubDeviceUIDKey: outputUID as String]]
        }
        var aggregate = AudioObjectID(kAudioObjectUnknown)
        status = AudioHardwareCreateAggregateDevice(settings as CFDictionary, &aggregate)
        guard status == noErr else {
            AudioHardwareDestroyProcessTap(tap)
            throw BridgeError(.badRequest, "Lima couldn't listen to the music (\(status)).")
        }
        let rate = format.mSampleRate > 0 ? format.mSampleRate : 48_000
        let analyzer = PulseAnalyzer(sampleRate: rate)
        let spectral = SpectralAnalyzer(sampleRate: rate)
        let classifier = SoundClassifier(sampleRate: rate)
        let latency = OutputLatency.milliseconds(device: output)
        audio.sync {
            self.classifier?.stop()
            self.analyzer = analyzer
            self.spectral = spectral
            self.classifier = classifier
            self.latency = latency
        }
        let channels = max(1, Int(format.mChannelsPerFrame))
        let interleaved = format.mFormatFlags & kAudioFormatFlagIsNonInterleaved == 0
        var proc: AudioDeviceIOProcID?
        status = AudioDeviceCreateIOProcIDWithBlock(&proc, aggregate, audio) { [weak self] _, input, _, _, _ in
            self?.take(input, channels: channels, interleaved: interleaved)
        }
        guard status == noErr, let proc else {
            AudioHardwareDestroyAggregateDevice(aggregate)
            AudioHardwareDestroyProcessTap(tap)
            throw BridgeError(.badRequest, "Lima couldn't listen to the music (\(status)).")
        }
        status = AudioDeviceStart(aggregate, proc)
        guard status == noErr else {
            AudioDeviceDestroyIOProcID(aggregate, proc)
            AudioHardwareDestroyAggregateDevice(aggregate)
            AudioHardwareDestroyProcessTap(tap)
            throw BridgeError(.badRequest, "Lima couldn't listen to the music (\(status)).")
        }
        lock.lock()
        tapID = tap
        aggregateID = aggregate
        procID = proc
        openedAt = Date()
        lock.unlock()
    }

    private func close() {
        lock.lock()
        let proc = procID, aggregate = aggregateID, tap = tapID
        procID = nil
        tapID = AudioObjectID(kAudioObjectUnknown)
        aggregateID = AudioObjectID(kAudioObjectUnknown)
        lock.unlock()
        guard let proc else { return }
        AudioDeviceStop(aggregate, proc)
        AudioDeviceDestroyIOProcID(aggregate, proc)
        AudioHardwareDestroyAggregateDevice(aggregate)
        if #available(macOS 14.2, *) { AudioHardwareDestroyProcessTap(tap) }
        audio.async { [weak self] in
            self?.classifier?.stop()
            self?.classifier = nil
        }
    }

    /// On the audio thread: the sound becomes readings, and is dropped.
    private func take(_ input: UnsafePointer<AudioBufferList>, channels: Int, interleaved: Bool) {
        let buffers = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input))
        lock.lock(); lastAudio = Date(); lock.unlock()
        guard let first = buffers.first, let data = first.mData else { return }
        let floats = data.assumingMemoryBound(to: Float.self)
        if interleaved || buffers.count == 1 {
            let perFrame = interleaved ? channels : 1
            let frames = Int(first.mDataByteSize) / (4 * perFrame)
            for frame in 0..<frames {
                var sum: Float = 0
                for channel in 0..<perFrame { sum += floats[frame * perFrame + channel] }
                feed(sum / Float(perFrame))
            }
        } else {
            let frames = Int(first.mDataByteSize) / 4
            for frame in 0..<frames {
                var sum: Float = 0
                for buffer in buffers { if let mono = buffer.mData?.assumingMemoryBound(to: Float.self) { sum += mono[frame] } }
                feed(sum / Float(buffers.count))
            }
        }
    }

    private func feed(_ sample: Float) {
        spectral?.push(sample)
        classifier?.push(sample)
        guard let reading = analyzer.feed(sample) else { return }
        if reading.rms > 0.00002 { lock.lock(); lastSound = Date(); lock.unlock() }
        var message: [String: JSONValue] = [
            "rms": .number(reading.rms), "low": .number(reading.low), "high": .number(reading.high),
            "at": .number(Date().timeIntervalSince1970 * 1000), "latency": .number(latency),
        ]
        if let features = spectral?.features() {
            message["flux"] = .number(features.flux)
            message["bands"] = .array(features.bands.map { .number($0) })
            message["centroid"] = .number(features.centroid)
            message["clarity"] = .number(features.clarity)
            if let pitch = features.pitch { message["pitch"] = .number(pitch) }
        }
        if let kind = classifier?.take() {
            message["sound"] = .object([
                "kind": .string(kind.kind), "label": kind.label.map { .string($0) } ?? .null,
                "confidence": .number((kind.confidence * 100).rounded() / 100),
            ])
        }
        emit?(.object(message))
    }

    private static func read<T>(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector, _ value: inout T) -> OSStatus {
        var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size = UInt32(MemoryLayout<T>.size)
        return withUnsafeMutablePointer(to: &value) { AudioObjectGetPropertyData(id, &address, 0, nil, &size, $0) }
    }

    /// Tests stand in for macOS's answers (TCC only; the tap is real):
    /// `LIMA_AUDIO_ACCESS` is "granted", "denied" or "unknown", or
    /// "prompt-allows" / "prompt-denies": unknown until the prompt, then that.
    static let standIn = ProcessInfo.processInfo.environment["LIMA_AUDIO_ACCESS"]
    private static let standInLock = NSLock()
    nonisolated(unsafe) private static var standInAnswered: String?

    /// Whether macOS lets Lima hear what's playing: "granted", "denied" or
    /// "unknown" (it hasn't asked yet). TCC's preflight, which never prompts.
    static func access() -> String {
        if let stand = standIn {
            if ["granted", "denied", "unknown"].contains(stand) { return stand }
            return standInLock.withLock { standInAnswered } ?? "unknown"
        }
        typealias Preflight = @convention(c) (CFString, CFDictionary?) -> Int
        guard let handle = dlopen("/System/Library/PrivateFrameworks/TCC.framework/Versions/A/TCC", RTLD_NOW),
              let symbol = dlsym(handle, "TCCAccessPreflight") else { return "unknown" }
        return describe(preflight: unsafeBitCast(symbol, to: Preflight.self)("kTCCServiceAudioCapture" as CFString, nil))
    }

    /// TCC's preflight answer in words.
    static func describe(preflight: Int) -> String {
        switch preflight {
        case 0: return "granted"
        case 1: return "denied"
        default: return "unknown"
        }
    }

    /// Shows macOS's prompt (once; after that only System Settings changes it).
    static func requestAccess() async -> Bool {
        if let stand = standIn {
            if stand.hasPrefix("prompt-") { standInLock.withLock { standInAnswered = stand == "prompt-allows" ? "granted" : "denied" } }
            return access() == "granted"
        }
        typealias Request = @convention(c) (CFString, CFDictionary?, @escaping (Bool) -> Void) -> Void
        guard let handle = dlopen("/System/Library/PrivateFrameworks/TCC.framework/Versions/A/TCC", RTLD_NOW),
              let symbol = dlsym(handle, "TCCAccessRequest") else { return false }
        let request = unsafeBitCast(symbol, to: Request.self)
        return await withCheckedContinuation { continuation in
            request("kTCCServiceAudioCapture" as CFString, nil) { granted in continuation.resume(returning: granted) }
        }
    }

    /// The browser's `media.pulse.*` requests (see `PulseRelay`).
    static func handle(_ method: String) async throws -> JSONValue {
        switch method {
        case "media.pulse.start":
            try shared.start()
            return .object(["access": .string(access()), "listening": .bool(true), "hearing": .bool(shared.hearing)])
        case "media.pulse.stop":
            shared.stop()
            return .null
        case "media.pulse.access":
            return .object(["access": .string(access())])
        case "media.pulse.requestAccess":
            if access() == "unknown" { _ = await requestAccess() }
            return .object(["access": .string(access())])
        default:
            throw BridgeError(.badRequest, "unknown method \(method)")
        }
    }
}

/// Sound in, a reading every 25 ms out: the RMS of the whole sound, of the
/// bass (below about 150 Hz: kicks) and of the treble (above about 3 kHz:
/// hats, claps). One-pole filters, so it's cheap on the audio thread.
struct PulseAnalyzer {
    struct Reading: Equatable { var rms: Double; var low: Double; var high: Double }

    let hop: Int
    private let lowAlpha: Float
    private let highAlpha: Float
    private var lowState: Float = 0
    private var highState: Float = 0
    private var lastSample: Float = 0
    private var count = 0
    private var sum: Float = 0
    private var lowSum: Float = 0
    private var highSum: Float = 0

    init(sampleRate: Double, hopMilliseconds: Double = AudioPulse.hopMilliseconds) {
        hop = max(1, Int(sampleRate * hopMilliseconds / 1000))
        let dt = Float(1 / sampleRate)
        let lowRC = Float(1 / (2 * Double.pi * 150))
        let highRC = Float(1 / (2 * Double.pi * 3000))
        lowAlpha = dt / (lowRC + dt)
        highAlpha = highRC / (highRC + dt)
    }

    mutating func feed(_ sample: Float) -> Reading? {
        lowState += lowAlpha * (sample - lowState)
        highState = highAlpha * (highState + sample - lastSample)
        lastSample = sample
        sum += sample * sample
        lowSum += lowState * lowState
        highSum += highState * highState
        count += 1
        guard count >= hop else { return nil }
        let n = Float(count)
        let reading = Reading(rms: Self.round(sqrt(sum / n)), low: Self.round(sqrt(lowSum / n)), high: Self.round(sqrt(highSum / n)))
        count = 0; sum = 0; lowSum = 0; highSum = 0
        return reading
    }

    private static func round(_ value: Float) -> Double { (Double(value) * 1_000_000).rounded() / 1_000_000 }
}

/// The relay's side of the music notes: it answers the browser's
/// `media.pulse.*` requests itself and sends the readings straight to the
/// browser, and passes every other frame on to the runtime. Frames are
/// written whole, from any thread, so the runtime's replies and the
/// readings never interleave.
final class PulseRelay: @unchecked Sendable {
    private let lock = NSLock()
    private let output: Int32

    init(output: Int32) { self.output = output }

    /// Whether a browser frame is the relay's to answer: its method, if so.
    static func pulseMethod(_ payload: Data) -> BridgeRequest? {
        // Cheap test first: most frames aren't.
        guard payload.range(of: Data("media.pulse.".utf8)) != nil,
              let request = try? JSONDecoder().decode(BridgeRequest.self, from: payload),
              request.method.hasPrefix("media.pulse.") else { return nil }
        return request
    }

    func write(payload: Data) {
        let frame = BridgeFrame.encode(payload)
        lock.lock(); defer { lock.unlock() }
        frame.withUnsafeBytes { raw in
            var offset = 0
            while offset < raw.count {
                let written = Darwin.write(output, raw.baseAddress!.advanced(by: offset), raw.count - offset)
                if written < 0 { if errno == EINTR { continue }; return }
                offset += written
            }
        }
    }

    func send<T: Encodable>(_ value: T) {
        if let data = try? JSONEncoder().encode(value) { write(payload: data) }
    }

    /// Answers one `media.pulse.*` request.
    func answer(_ request: BridgeRequest) {
        Task {
            do {
                send(BridgeResponse.success(id: request.id, try await AudioPulse.handle(request.method)))
            } catch {
                send(BridgeResponse.failure(id: request.id, error as? BridgeError ?? BridgeError(.internalError, "\(error)")))
            }
        }
    }
}
