import Foundation
import Testing
@testable import LimaRuntime

private func readings(frequency: Double, amplitude: Float = 0.5, seconds: Double = 0.5, rate: Double = 48_000) -> [PulseAnalyzer.Reading] {
    var analyzer = PulseAnalyzer(sampleRate: rate)
    var out: [PulseAnalyzer.Reading] = []
    for index in 0..<Int(rate * seconds) {
        let sample = amplitude * Float(sin(2 * Double.pi * frequency * Double(index) / rate))
        if let reading = analyzer.feed(sample) { out.append(reading) }
    }
    return out
}

@Test func pulseReadingsComeEveryTwentyFiveMilliseconds() {
    #expect(readings(frequency: 440, seconds: 1).count == 40)
}

@Test func aKickDrumLandsInTheBassAndAHiHatInTheTreble() {
    let kick = readings(frequency: 60).dropFirst(4)
    let hat = readings(frequency: 8000).dropFirst(4)
    for reading in kick { #expect(reading.low > reading.rms * 0.8); #expect(reading.high < reading.rms * 0.1) }
    for reading in hat { #expect(reading.high > reading.rms * 0.8); #expect(reading.low < reading.rms * 0.1) }
    // A sine of amplitude 0.5 has an RMS of about 0.354.
    #expect(abs((kick.first?.rms ?? 0) - 0.354) < 0.01)
}

@Test func silenceReadsAsZero() {
    #expect(readings(frequency: 0, amplitude: 0).allSatisfy { $0.rms == 0 && $0.low == 0 && $0.high == 0 })
}
