import Foundation
import Testing
@testable import LimaRuntime

@Test func nowPlayingKeepsOnlyUsableTempos() {
    #expect(NowPlaying.tempo(NSNumber(value: 128)) == 128)
    #expect(NowPlaying.tempo("96") == 96)
    #expect(NowPlaying.tempo(" 120,5 ") == 120.5)
    // Music reports 0 for tracks without a tempo; nonsense stays out too.
    #expect(NowPlaying.tempo("0") == nil)
    #expect(NowPlaying.tempo(NSNumber(value: 900)) == nil)
    #expect(NowPlaying.tempo("fast") == nil)
    #expect(NowPlaying.tempo(nil) == nil)
}

@Test func nowPlayingEncodesTempoOnlyWhenKnown() throws {
    var item = NowPlaying(player: "Music", title: "Song", artist: "Artist", album: "", state: "Playing", updatedAt: 0)
    #expect(String(decoding: try JSONEncoder().encode(item), as: UTF8.self).contains("bpm") == false)
    item.bpm = 124
    let decoded = try JSONDecoder().decode(NowPlaying.self, from: try JSONEncoder().encode(item))
    #expect(decoded.bpm == 124)
}

@Test func automationPermissionNeverHoldsCallersOnAHungCheck() {
    let permission = AutomationPermission(wait: 0.1, keep: 60)
    let release = DispatchSemaphore(value: 0)
    let runs = Counter()
    let hung: @Sendable () -> Bool = { runs.add(); release.wait(); return true }
    // macOS doesn't answer: every caller gets "no" in about `wait`, and
    // only one check runs however many windows ask.
    let start = Date()
    for _ in 0..<8 { #expect(permission.allowed("com.spotify.client", check: hung) == false) }
    #expect(Date().timeIntervalSince(start) < 2)
    #expect(runs.value == 1)
    // Once it answers, the answer is kept and no new check runs.
    release.signal()
    let deadline = Date().addingTimeInterval(2)
    while Date() < deadline, permission.allowed("com.spotify.client", check: hung) == false { Thread.sleep(forTimeInterval: 0.02) }
    #expect(permission.allowed("com.spotify.client", check: hung))
    #expect(runs.value == 1)
    // A quick answer comes straight back.
    #expect(permission.allowed("com.apple.Music") { true })
}

private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    var value: Int { lock.withLock { count } }
    func add() { lock.withLock { count += 1 } }
}
