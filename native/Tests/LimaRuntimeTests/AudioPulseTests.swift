import Foundation
import Testing
import LimaProtocol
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

@Test func theRelayAnswersOnlyTheMusicNotesRequests() throws {
    let pulse = try JSONEncoder().encode(BridgeRequest(id: "1", method: "media.pulse.start"))
    let other = try JSONEncoder().encode(BridgeRequest(id: "2", method: "media.nowPlaying", params: .object(["player": .string("Spotify")])))
    // A note whose text mentions the method is still the runtime's.
    let mention = try JSONEncoder().encode(BridgeRequest(id: "3", method: "notes.create", params: .object(["text": .string("media.pulse.start")])))
    #expect(PulseRelay.pulseMethod(pulse)?.id == "1")
    #expect(PulseRelay.pulseMethod(other) == nil)
    #expect(PulseRelay.pulseMethod(mention) == nil)
}

@Test func theRelayWritesWholeFramesFromAnyThread() async throws {
    var fds: [Int32] = [0, 0]
    #expect(pipe(&fds) == 0)
    let (readFD, writeFD) = (fds[0], fds[1])
    let relay = PulseRelay(output: writeFD)
    let payload = Data(repeating: UInt8(ascii: "x"), count: 3000)
    // Read while the writers write, so the pipe never fills.
    let reader = Task.detached { () -> [Data] in
        var decoder = BridgeFrame.Decoder()
        var frames: [Data] = []
        var buffer = [UInt8](repeating: 0, count: 65536)
        while true {
            let count = read(readFD, &buffer, buffer.count)
            if count <= 0 { break }
            frames += (try? decoder.append(Data(buffer[0..<count]))) ?? []
        }
        return frames
    }
    await withTaskGroup(of: Void.self) { group in
        for _ in 0..<8 { group.addTask { for _ in 0..<4 { relay.write(payload: payload) } } }
    }
    close(writeFD)
    let frames = await reader.value
    close(readFD)
    #expect(frames.count == 32)
    #expect(frames.allSatisfy { $0 == payload })
}

@Test func macOSPreflightAnswersReadAsWords() {
    #expect(AudioPulse.describe(preflight: 0) == "granted")
    #expect(AudioPulse.describe(preflight: 1) == "denied")
    #expect(AudioPulse.describe(preflight: 2) == "unknown")
}
