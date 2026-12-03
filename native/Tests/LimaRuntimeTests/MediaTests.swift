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
