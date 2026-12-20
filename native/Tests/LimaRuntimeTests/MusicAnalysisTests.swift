import Foundation
import Testing
@testable import LimaRuntime

/// Features of `seconds` of a tone (fundamental `hz` with harmonics), one
/// set per 25 ms like AudioPulse.
private func features(_ make: (Double) -> Float, seconds: Double = 0.5, rate: Double = 48_000) -> [SpectralAnalyzer.Features] {
    var analyzer = SpectralAnalyzer(sampleRate: rate)
    var out: [SpectralAnalyzer.Features] = []
    let hop = Int(rate * 0.025)
    for index in 0..<Int(seconds * rate) {
        analyzer.push(make(Double(index) / rate))
        if index % hop == hop - 1, let set = analyzer.features() { out.append(set) }
    }
    return out
}

private func tone(_ hz: Double) -> (Double) -> Float {
    { t in Float(0.3 * sin(2 * .pi * hz * t) + 0.15 * sin(4 * .pi * hz * t) + 0.08 * sin(6 * .pi * hz * t)) }
}

@Test func theMelodysPitchIsHeardAsAMidiNote() {
    // A4 (440 Hz, MIDI 69) and C4 (261.6 Hz, MIDI 60).
    for (hz, midi) in [(440.0, 69.0), (261.63, 60.0)] {
        let last = features(tone(hz)).last!
        let pitch = try! #require(last.pitch)
        #expect(abs(pitch - midi) < 0.5, "\(hz) Hz read as MIDI \(pitch)")
        #expect(last.clarity > 0.15)
    }
    // Noise has no clear pitch.
    var seed: UInt64 = 7
    let noise = features { _ in
        seed = seed &* 6364136223846793005 &+ 1442695040888963407
        return Float(Int64(bitPattern: seed >> 11) % 1000) / 4000
    }.last!
    #expect(noise.pitch == nil || noise.clarity < 0.3)
}

@Test func bandsAndBrightnessFollowTheSound() {
    let bass = features { t in Float(0.4 * sin(2 * .pi * 100 * t)) }.last!
    let hats = features { t in Float(0.4 * sin(2 * .pi * 9000 * t)) }.last!
    #expect(bass.bands.count == 6)
    #expect(bass.bands[1] > bass.bands[5] * 10, "\(bass.bands)")
    #expect(hats.bands[5] > hats.bands[1] * 10, "\(hats.bands)")
    #expect(hats.centroid > bass.centroid * 10)
}

@Test func spectralFluxSpikesOnANewNoteNotOnASteadyOne() {
    // A steady tone, then a second note joins at 0.5 s.
    let sets = features({ t in tone(220)(t) + (t >= 0.5 ? tone(330)(t) : 0) }, seconds: 1)
    let steady = sets[10..<18].map(\.flux).max()!
    let onset = sets[18..<24].map(\.flux).max()!
    #expect(onset > steady * 4, "onset \(onset) against steady \(steady)")
}

@Test func theClassifiersAnswersBecomeTalkingSingingOrAnInstrument() {
    #expect(SoundKind.from([("speech", 0.9), ("music", 0.1)]).kind == "talking")
    #expect(SoundKind.from([("singing", 0.6), ("music", 0.7), ("guitar", 0.3)]).kind == "singing")
    let guitar = SoundKind.from([("music", 0.8), ("acoustic_guitar", 0.6), ("speech", 0.2)])
    #expect(guitar.kind == "instrument")
    #expect(guitar.label == "guitar")
    #expect(SoundKind.from([("music", 0.7), ("speech", 0.6)]).kind == "music")
    #expect(SoundKind.from([("dog", 0.8)]).kind == "other")
}

@Test func applesClassifierHearsMusicOnTheMac() async throws {
    let classifier = try #require(SoundClassifier(sampleRate: 48_000))
    // Six seconds of a chord with a beat.
    let chord: (Double) -> Float = { t in tone(220)(t) + tone(277.2)(t) * 0.7 + tone(329.6)(t) * 0.6 }
    for index in 0..<(48_000 * 6) {
        let t = Double(index) / 48_000
        classifier.push(chord(t) * (t.truncatingRemainder(dividingBy: 0.5) < 0.1 ? 1 : 0.5))
    }
    var answer: (kind: String, label: String?, confidence: Double)?
    for _ in 0..<100 where answer == nil {
        try await Task.sleep(for: .milliseconds(50))
        answer = classifier.take()
    }
    classifier.stop()
    let heard = try #require(answer)
    #expect(heard.kind != "talking", "\(heard)")
}
