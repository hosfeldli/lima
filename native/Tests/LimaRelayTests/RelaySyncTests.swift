import CryptoKit
import Foundation
import Testing
import LimaProtocol
import LimaRelay

// The logs' keys, frames and record merge every device shares (the Macs'
// NotebookSync and RecordSync, and Lima for iPhone). The fixed values are
// relay_crypto.py's, so the three agree.

@Test func aFixedCodeDerivesTheSameLogKeysOnEveryDevice() throws {
    let hex = { (key: SymmetricKey) in key.withUnsafeBytes { Data($0) }.map { String(format: "%02x", $0) }.joined() }
    #expect(hex(try RelaySyncKeys.notebook(fixedCode)) == "56ddbe5563e72206f5e13bbb32ed2fc509ee046e2cade2da1a858f431660ddf4")
    #expect(hex(try RelaySyncKeys.records(fixedCode)) == "05211c601b964a594ab8fbffc6e2bd39c6881195b82312c561969880195fc2f6")
    // Sealed by relay_crypto.py with the records key and nonce 00…0b.
    let sealed = Data(hexString: "000102030405060708090a0be14dcbc04351e35050f06bd814cc17514aa4750b084250949548494aee7dd944")
    #expect(try RelaySyncKeys.open(sealed, RelaySyncKeys.records(fixedCode)) == Data(#"{"k":"cookbook"}"#.utf8))
    #expect(throws: (any Error).self) { try RelaySyncKeys.open(sealed, RelaySyncKeys.notebook(fixedCode)) }
}

@Test func framesReadBackUpToTheLastWholeRecord() {
    let one = RelayFrames.frame(Data("first".utf8)), two = RelayFrames.frame(Data("second".utf8))
    let (records, next) = RelayFrames.unframe(one + two + two.prefix(5))
    #expect(records == [Data("first".utf8), Data("second".utf8)])
    #expect(next == one.count + two.count, "a record cut short waits for the rest")
}

@Test func aNoteRecordKeepsItsTrashTimeAndOlderOnesDecode() throws {
    let record = NoteSyncRecord(n: "note-1", u: NoteSyncRecord.emptyUpdate, t: "Soup", x: 1_700, a: 2, d: "iphone-1")
    let back = try JSONDecoder().decode(NoteSyncRecord.self, from: try JSONEncoder().encode(record))
    #expect(back == record)
    let old = try JSONDecoder().decode(NoteSyncRecord.self, from: Data(#"{"n":"a","u":"AAA=","a":1,"d":"mac"}"#.utf8))
    #expect(old.x == nil && old.s == nil && old.t == nil)
    let plain = String(decoding: try JSONEncoder().encode(NoteSyncRecord(n: "a", u: "AAA=", a: 1, d: "mac")), as: UTF8.self)
    #expect(!plain.contains("\"x\""), "a record that doesn't move a note says nothing of the trash")
}

@Test func changesSendOnlyWhatChangedAndTombstonesWithinScope() {
    let recipe = JSONValue.object(["id": .string("soup"), "title": .string("Soup")])
    let known = ["cookbook\u{1F}soup": RecordItem(k: "cookbook", i: "soup", v: recipe, t: 500, d: "mac"),
                 "cookbook\u{1F}stew": RecordItem(k: "cookbook", i: "stew", v: recipe, t: 500, d: "mac"),
                 "macs\u{1F}mac": RecordItem(k: "macs", i: "mac", v: .object([:]), t: 1, d: "mac")]
    let same = RecordMerge.changes(kind: "cookbook", given: [("soup", recipe, false), ("stew", recipe, false)], known: known, scope: nil, time: 100, device: "phone")
    #expect(same.isEmpty)
    let gone = RecordMerge.changes(kind: "cookbook", given: [("soup", recipe, false)], known: known, scope: nil, time: 100, device: "phone")
    #expect(gone.count == 1 && gone[0].i == "stew" && gone[0].v == nil && gone[0].t == 501, "a tombstone comes after the record it ends")
    let scoped = RecordMerge.changes(kind: "macs", given: [], known: known, scope: ["phone"], time: 100, device: "phone")
    #expect(scoped.isEmpty, "a device ends only its own records outside scope")
    let won = RecordMerge.merge(known["cookbook\u{1F}stew"], gone[0])
    #expect(won.v == nil && RecordMerge.merge(won, known["cookbook\u{1F}stew"]!).v == nil)
}

@Test func logsAppendAndReadThroughAnyTransport() async throws {
    let relay = MemoryRelay(), credentials = try RelayCredentials(code: fixedCode)
    _ = try await relay.putPairing(credentials, Data("pairing".utf8))
    let frames = (0..<3).map { RelayFrames.frame(Data("record \($0)".utf8)) }
    _ = try await relay.appendFrames(credentials, channel: "records", device: "mac", generation: "g1", frames: frames)
    let streams = try await relay.readAll(credentials, channel: "records", cursors: [:])
    #expect(streams.count == 1 && streams[0].device == credentials.handle("mac"))
    #expect(RelayFrames.unframe(streams[0].frames).records.count == 3)
    let after = try await relay.readAll(credentials, channel: "records", cursors: [streams[0].device: "g1:\(streams[0].next)"])
    #expect(after.isEmpty)
}

private extension Data {
    init(hexString hex: String) {
        var bytes: [UInt8] = []
        var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            bytes.append(UInt8(hex[index..<next], radix: 16)!)
            index = next
        }
        self.init(bytes)
    }
}
