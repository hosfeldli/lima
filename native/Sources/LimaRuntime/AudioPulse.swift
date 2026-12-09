import AudioToolbox
import CoreAudio
import Foundation
import LimaProtocol

/// What the music player's notes hear: how loud the sound your Mac is
/// playing is, in three bands, 40 times a second, from any app (Spotify,
/// Music, a browser tab, a DRM stream). Lima's notes then land on the beats
/// you actually hear and change with each part of the song.
///
/// It's a Core Audio process tap (macOS 14.2+) of the system's output mix,
/// read through a private aggregate device. The tap only runs while the
/// browser holds a lease (`media.pulse.start`, renewed every few seconds
/// while the player is visible and playing) and stops by itself when the
/// lease runs out. Nothing is recorded: each 25 ms of sound becomes three
/// numbers on the audio thread and is dropped; the numbers go only to the
/// browser's own connection and aren't stored.
///
/// macOS asks once ("System Audio Recording Only", in Privacy & Security);
/// until it's allowed the tap hears silence, which the browser takes as
/// "no access" and follows the tempo instead.
final class AudioPulse: @unchecked Sendable {
    static let shared = AudioPulse()

    /// One reading every this many milliseconds of sound.
    static let hopMilliseconds = 25.0
    static let leaseSeconds = 8.0

    private let lock = NSLock()
    private var tapID = AudioObjectID(kAudioObjectUnknown)
    private var aggregateID = AudioObjectID(kAudioObjectUnknown)
    private var procID: AudioDeviceIOProcID?
    private var leaseUntil = Date.distantPast
    private var leaseTimer: DispatchSourceTimer?
    private let queue = DispatchQueue(label: "dev.lima.audio-pulse", qos: .userInteractive)
    private var analyzer = PulseAnalyzer(sampleRate: 48_000)
    var emit: (@Sendable (JSONValue) -> Void)?

    var running: Bool { lock.lock(); defer { lock.unlock() }; return procID != nil }

    /// Starts listening (or renews the lease). Throws when macOS has no tap
    /// (before 14.2) or the device can't be made.
    func start() throws {
        lock.lock(); defer { lock.unlock() }
        leaseUntil = Date().addingTimeInterval(Self.leaseSeconds)
        if procID != nil { return }
        guard #available(macOS 14.2, *) else { throw BridgeError(.badRequest, "Listening to the music needs macOS 14.2 or later.") }
        try open()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 1, repeating: 1)
        timer.setEventHandler { [weak self] in self?.checkLease() }
        timer.resume()
        leaseTimer = timer
    }

    func stop() {
        lock.lock(); defer { lock.unlock() }
        close()
    }

    private func checkLease() {
        lock.lock(); defer { lock.unlock() }
        if Date() > leaseUntil { close() }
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
        analyzer = PulseAnalyzer(sampleRate: format.mSampleRate > 0 ? format.mSampleRate : 48_000)
        let channels = max(1, Int(format.mChannelsPerFrame))
        let interleaved = format.mFormatFlags & kAudioFormatFlagIsNonInterleaved == 0
        var proc: AudioDeviceIOProcID?
        status = AudioDeviceCreateIOProcIDWithBlock(&proc, aggregate, queue) { [weak self] _, input, _, _, _ in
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
        tapID = tap
        aggregateID = aggregate
        procID = proc
    }

    private func close() {
        leaseTimer?.cancel()
        leaseTimer = nil
        guard let proc = procID else { return }
        AudioDeviceStop(aggregateID, proc)
        AudioDeviceDestroyIOProcID(aggregateID, proc)
        AudioHardwareDestroyAggregateDevice(aggregateID)
        if #available(macOS 14.2, *) { AudioHardwareDestroyProcessTap(tapID) }
        procID = nil
        tapID = AudioObjectID(kAudioObjectUnknown)
        aggregateID = AudioObjectID(kAudioObjectUnknown)
    }

    /// On the audio thread: the sound becomes readings, and is dropped.
    private func take(_ input: UnsafePointer<AudioBufferList>, channels: Int, interleaved: Bool) {
        let buffers = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input))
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
        guard let reading = analyzer.feed(sample) else { return }
        emit?(.object([
            "rms": .number(reading.rms), "low": .number(reading.low), "high": .number(reading.high),
            "at": .number(Date().timeIntervalSince1970 * 1000),
        ]))
    }

    private static func read<T>(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector, _ value: inout T) -> OSStatus {
        var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size = UInt32(MemoryLayout<T>.size)
        return withUnsafeMutablePointer(to: &value) { AudioObjectGetPropertyData(id, &address, 0, nil, &size, $0) }
    }

    /// Whether macOS lets Lima hear what's playing: "granted", "denied" or
    /// "unknown" (it hasn't asked yet). TCC's preflight, which never prompts.
    static func access() -> String {
        typealias Preflight = @convention(c) (CFString, CFDictionary?) -> Int
        guard let handle = dlopen("/System/Library/PrivateFrameworks/TCC.framework/Versions/A/TCC", RTLD_NOW),
              let symbol = dlsym(handle, "TCCAccessPreflight") else { return "unknown" }
        switch unsafeBitCast(symbol, to: Preflight.self)("kTCCServiceAudioCapture" as CFString, nil) {
        case 0: return "granted"
        case 1: return "denied"
        default: return "unknown"
        }
    }

    /// Shows macOS's prompt (once; after that only System Settings changes it).
    static func requestAccess() async -> Bool {
        typealias Request = @convention(c) (CFString, CFDictionary?, @escaping (Bool) -> Void) -> Void
        guard let handle = dlopen("/System/Library/PrivateFrameworks/TCC.framework/Versions/A/TCC", RTLD_NOW),
              let symbol = dlsym(handle, "TCCAccessRequest") else { return false }
        let request = unsafeBitCast(symbol, to: Request.self)
        return await withCheckedContinuation { continuation in
            request("kTCCServiceAudioCapture" as CFString, nil) { granted in continuation.resume(returning: granted) }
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

extension Runtime {
    func registerAudioPulse() {
        AudioPulse.shared.emit = { [weak self] reading in self?.broadcast("media.pulse", reading) }
        // Browser only: connected apps never hear what's playing.
        register("media.pulse.start") { _, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only Lima listens to its music.") }
            try AudioPulse.shared.start()
            return .object(["access": .string(AudioPulse.access()), "listening": .bool(true)])
        }
        register("media.pulse.stop") { _, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only Lima listens to its music.") }
            AudioPulse.shared.stop()
            return .null
        }
        register("media.pulse.access") { _, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only Lima listens to its music.") }
            return .object(["access": .string(AudioPulse.access())])
        }
        register("media.pulse.requestAccess") { _, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only Lima listens to its music.") }
            if AudioPulse.access() == "unknown" { _ = await AudioPulse.requestAccess() }
            return .object(["access": .string(AudioPulse.access())])
        }
    }
}
