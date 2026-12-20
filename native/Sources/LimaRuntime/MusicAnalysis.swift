import Accelerate
import AVFoundation
import CoreAudio
import Foundation
import SoundAnalysis

/// The music notes' ears, beyond loudness (docs/architecture/music-notes.md).
/// Every 25 ms the last 2,048 samples of what the Mac plays become a
/// spectrum (vDSP's FFT, Hann window), and from it:
/// - band energies in six bands (sub, bass, low mid, mid, high mid, air);
/// - spectral flux: how much the spectrum rose since the last reading
///   (half-wave rectified, in log magnitude), the classic onset detector,
///   which hears a strum or a syllable the loudness misses;
/// - the spectral centroid (how bright the sound is);
/// - the melody's pitch: a harmonic product spectrum over 80–1,100 Hz with
///   parabolic interpolation, as a MIDI note, and how clear it is.
/// Only these numbers leave the audio queue; the sound itself is dropped.
struct SpectralAnalyzer {
    struct Features: Equatable {
        var bands: [Double]
        var flux: Double
        var centroid: Double
        var pitch: Double?
        var clarity: Double
    }

    static let size = 2048
    static let bandEdges: [Double] = [20, 60, 250, 500, 2000, 6000, 16000]
    static let minPitch = 80.0, maxPitch = 1100.0

    let sampleRate: Double
    private var ring: [Float]
    private var write = 0
    private var filled = 0
    private var previous: [Float]
    private let window: [Float]
    private let dft = DFT(size: SpectralAnalyzer.size)

    init(sampleRate: Double) {
        self.sampleRate = sampleRate
        ring = [Float](repeating: 0, count: Self.size)
        previous = [Float](repeating: 0, count: Self.size / 2)
        window = vDSP.window(ofType: Float.self, usingSequence: .hanningDenormalized, count: Self.size, isHalfWindow: false)
    }

    mutating func push(_ sample: Float) {
        ring[write] = sample
        write = (write + 1) % Self.size
        if filled < Self.size { filled += 1 }
    }

    /// The features of the last 2,048 samples (nil until that many came).
    mutating func features() -> Features? {
        guard filled == Self.size else { return nil }
        let n = Self.size, half = n / 2
        var frame = [Float](repeating: 0, count: n)
        for index in 0..<n { frame[index] = ring[(write + index) % n] * window[index] }
        // Real FFT: even samples as real, odd as imaginary.
        var inReal = [Float](repeating: 0, count: half), inImag = [Float](repeating: 0, count: half)
        for index in 0..<half { inReal[index] = frame[2 * index]; inImag[index] = frame[2 * index + 1] }
        var outReal = [Float](repeating: 0, count: half), outImag = [Float](repeating: 0, count: half)
        vDSP_DFT_Execute(dft.setup, inReal, inImag, &outReal, &outImag)
        var magnitude = [Float](repeating: 0, count: half)
        for bin in 1..<half { magnitude[bin] = sqrt(outReal[bin] * outReal[bin] + outImag[bin] * outImag[bin]) / Float(n) }
        let binHz = sampleRate / Double(n)

        // Bands: RMS of the bins in each.
        var bands: [Double] = []
        for edge in 0..<(Self.bandEdges.count - 1) {
            let low = max(1, Int(Self.bandEdges[edge] / binHz)), high = min(half - 1, Int(Self.bandEdges[edge + 1] / binHz))
            guard high > low else { bands.append(0); continue }
            var sum: Float = 0
            for bin in low...high { sum += magnitude[bin] * magnitude[bin] }
            bands.append(Self.round(Double(sqrt(sum / Float(high - low + 1)))))
        }
        // Flux: the rise in log magnitude, summed, per bin.
        var flux: Float = 0
        var log = [Float](repeating: 0, count: half)
        for bin in 1..<half {
            log[bin] = log1p(magnitude[bin] * 1000)
            flux += max(0, log[bin] - previous[bin])
        }
        previous = log
        // Centroid.
        var weighted: Float = 0, total: Float = 0
        for bin in 1..<half { weighted += Float(Double(bin) * binHz) * magnitude[bin]; total += magnitude[bin] }
        let centroid = total > 0 ? Double(weighted / total) : 0
        let (pitch, clarity) = Self.pitch(magnitude, binHz: binHz)
        return Features(bands: bands, flux: Self.round(Double(flux) / Double(half)), centroid: centroid.rounded(),
                        pitch: pitch.map { ($0 * 100).rounded() / 100 }, clarity: Self.round(clarity))
    }

    /// The strongest fundamental by harmonic product spectrum, as a MIDI note.
    static func pitch(_ magnitude: [Float], binHz: Double) -> (Double?, Double) {
        let low = max(2, Int(minPitch / binHz)), high = min(magnitude.count / 3 - 1, Int(maxPitch / binHz))
        guard high > low else { return (nil, 0) }
        var best = low, bestValue: Float = 0, sum: Float = 0
        for bin in low...high {
            let product = magnitude[bin] * magnitude[2 * bin] * magnitude[3 * bin]
            let value = cbrt(product)
            sum += value
            if value > bestValue { bestValue = value; best = bin }
        }
        let mean = sum / Float(high - low + 1)
        guard bestValue > 1e-5, mean > 0 else { return (nil, 0) }
        // How far the winner stands out, 0…1.
        let clarity = Double(min(1, max(0, (bestValue / mean - 2) / 8)))
        guard clarity > 0.15 else { return (nil, clarity) }
        // Parabolic interpolation around the peak bin.
        let left = Double(magnitude[best - 1]), centre = Double(magnitude[best]), right = Double(magnitude[best + 1])
        let denominator = left - 2 * centre + right
        let shift = denominator != 0 ? max(-0.5, min(0.5, 0.5 * (left - right) / denominator)) : 0
        let hz = (Double(best) + shift) * binHz
        return (69 + 12 * log2(hz / 440), clarity)
    }

    private static func round(_ value: Double) -> Double { (value * 1_000_000).rounded() / 1_000_000 }
}

/// vDSP's DFT setup, destroyed with the analyzer.
final class DFT: @unchecked Sendable {
    let setup: vDSP_DFT_Setup
    init(size: Int) { setup = vDSP_DFT_zrop_CreateSetup(nil, vDSP_Length(size), .FORWARD)! }
    deinit { vDSP_DFT_DestroySetup(setup) }
}

/// What kind of sound it is, from Apple's on-device sound classifier
/// (SoundAnalysis, `SNClassifySoundRequest` version 1, 300+ sounds): someone
/// talking, singing, music, or a particular instrument. It listens in 3 s windows, overlapping by half: an answer every 1.5 s.
enum SoundKind {
    static let talking: Set<String> = ["speech", "conversation", "narration_monologue", "whispering", "shout", "yell", "babbling",
                                       "chatter", "crowd", "laughter", "giggling", "belly_laugh", "children_shouting"]
    static let singing: Set<String> = ["singing", "choir_singing", "rapping", "humming", "yodeling", "chant", "male_singing", "female_singing"]
    static let instruments: [String: String] = [
        "guitar": "guitar", "acoustic_guitar": "guitar", "electric_guitar": "guitar", "bass_guitar": "bass", "steel_guitar_slide_guitar": "guitar",
        "tapping_guitar_technique": "guitar", "ukulele": "guitar", "banjo": "guitar", "mandolin": "guitar", "sitar": "guitar",
        "piano": "piano", "electric_piano": "piano", "keyboard_musical": "piano", "organ": "organ", "electronic_organ": "organ", "hammond_organ": "organ",
        "synthesizer": "synth", "drum_kit": "drums", "drum": "drums", "snare_drum": "drums", "bass_drum": "drums", "drum_roll": "drums",
        "tabla": "drums", "timpani": "drums", "cymbal": "drums", "hi_hat": "drums", "tambourine": "drums", "rimshot": "drums",
        "violin_fiddle": "strings", "cello": "strings", "double_bass": "strings", "bowed_string_instrument": "strings", "harp": "strings",
        "orchestra": "strings", "trumpet": "brass", "trombone": "brass", "french_horn": "brass", "brass_instrument": "brass", "tuba": "brass",
        "saxophone": "woodwind", "flute": "woodwind", "clarinet": "woodwind", "oboe": "woodwind", "harmonica": "woodwind", "bagpipes": "woodwind",
        "accordion": "woodwind", "marimba_xylophone": "mallets", "vibraphone": "mallets", "glockenspiel": "mallets", "bell": "mallets",
    ]

    /// The kind ("talking", "singing", "instrument", "music" or "other"), a
    /// label (the instrument family) and how sure, from the classifier's
    /// top answers (identifier, confidence 0…1).
    static func from(_ results: [(String, Double)]) -> (kind: String, label: String?, confidence: Double) {
        func best(_ match: (String) -> Bool) -> (String, Double)? { results.filter { match($0.0) }.max { $0.1 < $1.1 } }
        let speech = best { talking.contains($0) }?.1 ?? 0
        let voice = best { singing.contains($0) }?.1 ?? 0
        let instrument = best { instruments[$0] != nil }
        let music = max(best { $0 == "music" || $0.hasSuffix("_music") }?.1 ?? 0, voice, instrument?.1 ?? 0)
        if speech >= 0.5, music < 0.35 { return ("talking", nil, speech) }
        if voice >= 0.35, voice >= (instrument?.1 ?? 0) { return ("singing", nil, voice) }
        if let instrument, instrument.1 >= 0.3 { return ("instrument", instruments[instrument.0], instrument.1) }
        if music >= 0.3 { return ("music", nil, music) }
        if speech >= 0.35 { return ("talking", nil, speech) }
        return ("other", nil, max(speech, music))
    }
}

/// Feeds Apple's classifier from the audio queue, on its own queue, and
/// reports the kind of sound. Only the classifier sees the samples; they
/// aren't kept.
final class SoundClassifier: NSObject, SNResultsObserving, @unchecked Sendable {
    private let analyzer: SNAudioStreamAnalyzer
    private let format: AVAudioFormat
    private let queue = DispatchQueue(label: "dev.lima.audio-pulse.classify", qos: .utility)
    private var pending: [Float] = []
    private var position: AVAudioFramePosition = 0
    private let lock = NSLock()
    private var latest: (kind: String, label: String?, confidence: Double)?
    /// Hand the classifier this many frames at a time (about 0.17 s at 48 kHz).
    private let chunk = 8192

    init?(sampleRate: Double) {
        guard let format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 1),
              let request = try? SNClassifySoundRequest(classifierIdentifier: .version1) else { return nil }
        request.overlapFactor = 0.5
        self.format = format
        analyzer = SNAudioStreamAnalyzer(format: format)
        super.init()
        guard (try? analyzer.add(request, withObserver: self)) != nil else { return nil }
    }

    /// On the audio queue: one mono sample.
    func push(_ sample: Float) {
        pending.append(sample)
        guard pending.count >= chunk else { return }
        let samples = pending
        pending.removeAll(keepingCapacity: true)
        queue.async { [self] in
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)) else { return }
            buffer.frameLength = AVAudioFrameCount(samples.count)
            samples.withUnsafeBufferPointer { source in buffer.floatChannelData![0].update(from: source.baseAddress!, count: samples.count) }
            analyzer.analyze(buffer, atAudioFramePosition: position)
            position += AVAudioFramePosition(samples.count)
        }
    }

    func request(_ request: SNRequest, didFailWithError error: Error) {
        FileHandle.standardError.write(Data("lima-host: the sound classifier stopped: \(error)\n".utf8))
    }

    func request(_ request: SNRequest, didProduce result: SNResult) {
        guard let result = result as? SNClassificationResult else { return }
        let top = result.classifications.prefix(12).map { ($0.identifier, $0.confidence) }
        let kind = SoundKind.from(top)
        lock.withLock { latest = kind }
    }

    /// The latest answer, once.
    func take() -> (kind: String, label: String?, confidence: Double)? {
        lock.withLock { defer { latest = nil }; return latest }
    }

    func stop() { queue.sync { analyzer.completeAnalysis() } }
}

enum OutputLatency {
    /// How long (ms) after the tap hears a sound it comes out of the
    /// speakers: the device's latency and safety offset, its buffer and the
    /// output stream's latency. AirPods add 150–250 ms; the notes add it
    /// back so they land on the beat you hear.
    static func milliseconds(device: AudioObjectID) -> Double {
        func value(_ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope, on object: AudioObjectID = device) -> UInt32 {
            var address = AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
            var result: UInt32 = 0
            var size = UInt32(MemoryLayout<UInt32>.size)
            return AudioObjectGetPropertyData(object, &address, 0, nil, &size, &result) == noErr ? result : 0
        }
        var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyNominalSampleRate, mScope: kAudioObjectPropertyScopeGlobal,
                                                 mElement: kAudioObjectPropertyElementMain)
        var rate: Float64 = 0
        var size = UInt32(MemoryLayout<Float64>.size)
        guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, &rate) == noErr, rate > 0 else { return 0 }
        var frames = value(kAudioDevicePropertyLatency, kAudioObjectPropertyScopeOutput)
            + value(kAudioDevicePropertySafetyOffset, kAudioObjectPropertyScopeOutput)
            + value(kAudioDevicePropertyBufferFrameSize, kAudioObjectPropertyScopeGlobal)
        // The first output stream's own latency.
        address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreams, mScope: kAudioObjectPropertyScopeOutput, mElement: kAudioObjectPropertyElementMain)
        var streamsSize: UInt32 = 0
        if AudioObjectGetPropertyDataSize(device, &address, 0, nil, &streamsSize) == noErr, streamsSize >= UInt32(MemoryLayout<AudioStreamID>.size) {
            var streams = [AudioStreamID](repeating: 0, count: Int(streamsSize) / MemoryLayout<AudioStreamID>.size)
            if AudioObjectGetPropertyData(device, &address, 0, nil, &streamsSize, &streams) == noErr, let first = streams.first {
                frames += value(kAudioStreamPropertyLatency, kAudioObjectPropertyScopeGlobal, on: first)
            }
        }
        return min(500, (Double(frames) / rate * 1000).rounded())
    }
}
